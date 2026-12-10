/**
 * SQLite persistence for agent history (plan 20 stage 2, D4).
 *
 * Layering rule (P0-2, v2.2 ⑯): cache.db only holds REBUILDABLE data —
 * session metadata and (stage 5) the full-text index. Handoff workflow state
 * (stage 7) lives in a separate handoff.db; clearing the cache must never
 * touch workflow records. On corruption we keep a .corrupt-<ts> copy and
 * rebuild — never silently overwrite.
 *
 * node:sqlite is synchronous on the main thread: writes go through short
 * batched transactions (stage 0: 1500-row txn ≈ 6ms) and every batch is timed;
 * the migration trigger (single txn > 50ms repeatedly) is monitored here.
 */

import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA_VERSION = 2
const BUSY_TIMEOUT_MS = 2_000
const SLOW_TXN_MS = 50

export interface CacheSlowTxnSample {
  durationMs: number
  rows: number
}

export interface AgentHistoryCache {
  readonly dbPath: string
  /** Batches of (projectId, sessions) upserted in one short transaction. */
  upsertBatch(projectId: string, rows: SessionCacheRow[]): void
  listByProject(projectId: string): SessionCacheRow[]
  get(projectId: string, providerId: string, sessionKey: string): SessionCacheRow | null
  /** Incremental resumption lookup: parse-time keys are file-based (sessionKey is only known after parsing). */
  getByPath(projectId: string, filePath: string): SessionCacheRow | null
  /** Delete rows whose (providerId, sessionKey) is NOT in presentKeys — only for fully-covered scans. */
  reconcile(projectId: string, presentKeys: { providerId: string; sessionKey: string }[]): number
  deleteByProject(projectId: string): void
  getMeta(key: string): string | null
  setMeta(key: string, value: string): void
  /** Stage 5: full-text index writes (session → message rows, trigram). */
  indexSessionText(projectId: string, providerId: string, sessionKey: string, messages: { role: string; text: string }[], truncated: boolean): void
  /** Sessions whose rows exist but whose FTS rows are missing (per project; '' = all projects). */
  listUnindexedSessions(projectId: string, limit: number): { projectId: string; providerId: string; sessionKey: string; dataJson: string; filePath: string }[]
  /** Row-level truncation flags for coverage reporting. */
  countTruncatedIndexRows(): number
  countUnindexedSessions(projectId: string | null): number
  /** Session-aggregated FTS query: one row per session, best bm25 first. */
  searchFtsSessions(params: (string | number)[], projectFilter: string, agentFilter: string, limit: number, offset: number): Record<string, unknown>[]
  /** Top snippets for one session's matching messages. */
  searchFtsSnippets(sessionKey: string, match: string): string[]
  /** Short-query fallback: exact metadata match on small fields. */
  searchSessionMeta(like: string, projectId: string | null, agent: string | null, limit: number, offset: number): Record<string, unknown>[]
  /** Clear rebuildable content only; handoff.db is a separate file and untouched. */
  clearAll(): void
  close(): void
  slowTxnSamples(): CacheSlowTxnSample[]
}

/** Layer A+B view plus the incremental resumability anchors (stage 3). */
export interface SessionCacheRow {
  providerId: string
  sessionKey: string
  updatedAt: string
  title: string | null
  dataJson: string
  filePath: string
  mtimeMs: number
  sizeBytes: number
  parserVersion: number
  byteOffset: number | null
  prefixHash: string | null
  scannedAt: string
}

const SLOW_SAMPLES_MAX = 20

export function defaultCacheDbPath(userDataDir: string): string {
  return join(userDataDir, 'agent-history', 'cache.db')
}

export function openAgentHistoryCacheDb(requestedPath: string): AgentHistoryCache {
  mkdirSync(dirname(requestedPath), { recursive: true })
  try {
    return finishOpen(requestedPath)
  } catch {
    // Header/schema-level corruption: keep the bytes, then rebuild on a
    // fallback path — the failed-open handle can make the original file
    // undeletable on Windows (stage 2 test), so we never block startup.
    keepCorruptCopy(requestedPath)
    removeDbFiles(requestedPath)
    const fallbackPath = requestedPath + '.rebuilt'
    removeDbFiles(fallbackPath)
    const cache = finishOpen(fallbackPath)
    return cache
  }
}

function finishOpen(dbPath: string): AgentHistoryCache {
  let db: DatabaseSync
  try {
    db = new DatabaseSync(dbPath)
  } catch (error) {
    // Fresh open failed mid-write (e.g. truncated tail): a handle may still be
    // held, so retry once after removing — if removal fails we bubble up and
    // the caller's fallback path takes over.
    removeDbFiles(dbPath)
    db = new DatabaseSync(dbPath)
    void error
  }
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`)
  try {
    migrate(db)
  } catch (error) {
    db.close()
    keepCorruptCopy(dbPath)
    // Rebuild from scratch: cache is rebuildable by design (handle released by close()).
    removeDbFiles(dbPath)
    db = new DatabaseSync(dbPath)
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`)
    migrate(db)
    if (!(error instanceof Error)) throw error
    // Surface the recovery once via meta so the caller can raise an issue.
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('recoveredAt', ?)").run(new Date().toISOString())
  }

  const slowSamples: CacheSlowTxnSample[] = []
  const recordSlow = (durationMs: number, rows: number) => {
    if (durationMs < SLOW_TXN_MS) return
    slowSamples.push({ durationMs, rows })
    if (slowSamples.length > SLOW_SAMPLES_MAX) slowSamples.shift()
  }

  const upsert = db.prepare(`
    INSERT INTO sessions (project_id, provider_id, session_key, updated_at, title, data_json,
                          file_path, mtime_ms, size_bytes, parser_version, byte_offset, prefix_hash, scanned_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (project_id, provider_id, session_key) DO UPDATE SET
      updated_at = excluded.updated_at, title = excluded.title, data_json = excluded.data_json,
      file_path = excluded.file_path, mtime_ms = excluded.mtime_ms, size_bytes = excluded.size_bytes,
      parser_version = excluded.parser_version, byte_offset = excluded.byte_offset,
      prefix_hash = excluded.prefix_hash, scanned_at = excluded.scanned_at
  `)

  return {
    dbPath,
    upsertBatch(projectId, rows) {
      const t0 = performance.now()
      db.exec('BEGIN')
      try {
        for (const row of rows) {
          upsert.run(projectId, row.providerId, row.sessionKey, row.updatedAt, row.title, row.dataJson, row.filePath, row.mtimeMs, row.sizeBytes, row.parserVersion, row.byteOffset, row.prefixHash, row.scannedAt)
        }
        db.exec('COMMIT')
      } catch (error) {
        try {
          db.exec('ROLLBACK')
        } catch {
          /* already rolled back */
        }
        throw error
      }
      recordSlow(performance.now() - t0, rows.length)
    },
    listByProject(projectId) {
      return db.prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC').all(projectId).map(rowToSession)
    },
    get(projectId, providerId, sessionKey) {
      const row = db.prepare('SELECT * FROM sessions WHERE project_id = ? AND provider_id = ? AND session_key = ?').get(projectId, providerId, sessionKey)
      return row ? rowToSession(row) : null
    },
    getByPath(projectId, filePath) {
      const row = db.prepare('SELECT * FROM sessions WHERE project_id = ? AND file_path = ?').get(projectId, filePath)
      return row ? rowToSession(row) : null
    },
    reconcile(projectId, presentKeys) {
      if (presentKeys.length === 0) return 0
      const kept = new Set(presentKeys.map((k) => k.providerId + '::' + k.sessionKey))
      const all = db.prepare('SELECT provider_id, session_key FROM sessions WHERE project_id = ?').all(projectId)
      const stale = all.filter((row) => !kept.has(row.provider_id + '::' + row.session_key))
      if (stale.length === 0) return 0
      const del = db.prepare('DELETE FROM sessions WHERE project_id = ? AND provider_id = ? AND session_key = ?')
      const t0 = performance.now()
      db.exec('BEGIN')
      try {
        for (const row of stale) del.run(projectId, row.provider_id, row.session_key)
        db.exec('COMMIT')
      } catch (error) {
        try {
          db.exec('ROLLBACK')
        } catch {
          /* already rolled back */
        }
        throw error
      }
      recordSlow(performance.now() - t0, stale.length)
      return stale.length
    },
    deleteByProject(projectId) {
      db.prepare('DELETE FROM sessions WHERE project_id = ?').run(projectId)
    },
    getMeta: (key) => {
      const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
      return row ? String(row.value) : null
    },
    setMeta: (key, value) => {
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value)
    },
    indexSessionText(projectId, providerId, sessionKey, messages, truncated) {
      const t0 = performance.now()
      const del = db.prepare('DELETE FROM fts_messages WHERE session_key = ?')
      const ins = db.prepare('INSERT INTO fts_messages (text, session_key, project_id, provider_id, role) VALUES (?, ?, ?, ?, ?)')
      const mark = db.prepare('UPDATE sessions SET fts_ready = 1, fts_truncated = ? WHERE project_id = ? AND provider_id = ? AND session_key = ?')
      db.exec('BEGIN')
      try {
        del.run(sessionKey)
        for (const message of messages) ins.run(message.text, sessionKey, projectId, providerId, message.role)
        mark.run(truncated ? 1 : 0, projectId, providerId, sessionKey)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
        throw error
      }
      recordSlow(performance.now() - t0, messages.length)
    },
    listUnindexedSessions(projectId, limit) {
      const sql = projectId
        ? 'SELECT project_id, provider_id, session_key, data_json, file_path FROM sessions WHERE project_id = ? AND fts_ready = 0 LIMIT ?'
        : 'SELECT project_id, provider_id, session_key, data_json, file_path FROM sessions WHERE fts_ready = 0 LIMIT ?'
      const rows = projectId ? db.prepare(sql).all(projectId, limit) : db.prepare(sql).all(limit)
      return rows.map((row) => ({ projectId: String(row.project_id), providerId: String(row.provider_id), sessionKey: String(row.session_key), dataJson: String(row.data_json), filePath: String(row.file_path) }))
      // rows typing: node:sqlite returns possibly-undefined row values under noUncheckedIndexedAccess
    },
    countTruncatedIndexRows() {
      const row = db.prepare('SELECT count(*) c FROM sessions WHERE fts_ready = 1 AND fts_truncated = 1').get()
      return Number(row === undefined ? 0 : row.c)
    },
    countUnindexedSessions(projectId) {
      const row = projectId
        ? db.prepare('SELECT count(*) c FROM sessions WHERE project_id = ? AND fts_ready = 0').get(projectId)
        : db.prepare('SELECT count(*) c FROM sessions WHERE fts_ready = 0').get()
      return Number(row === undefined ? 0 : row.c)
    },
    searchFtsSessions(params, projectFilter, agentFilter, limit, offset) {
      return db
        .prepare(`
          SELECT m.session_key, m.project_id, m.provider_id, min(m.rank) AS rank,
                 s.updated_at, s.title
          FROM fts_messages m
          LEFT JOIN sessions s ON s.project_id = m.project_id AND s.provider_id = m.provider_id AND s.session_key = m.session_key
          WHERE fts_messages MATCH ? ${projectFilter} ${agentFilter}
          GROUP BY m.project_id, m.provider_id, m.session_key
          ORDER BY rank
          LIMIT ? OFFSET ?
        `)
        .all(...params, limit, offset)
    },
    searchFtsSnippets(sessionKey, match) {
      const rows = db
        .prepare(`
          SELECT snippet(fts_messages, 0, '[', ']', '…', 12) AS snip
          FROM fts_messages
          WHERE fts_messages MATCH ? AND session_key = ?
          ORDER BY rank
          LIMIT 3
        `)
        .all(match, sessionKey)
      return rows.map((row) => String(row.snip))
    },
    searchSessionMeta(like, projectId, agent, limit, offset) {
      const conditions = ['title LIKE ?']
      const params: (string | number)[] = [like]
      if (projectId !== null) {
        conditions.push('project_id = ?')
        params.push(projectId)
      }
      if (agent !== null) {
        conditions.push('provider_id = ?')
        params.push(agent)
      }
      return db
        .prepare(`SELECT session_key, provider_id, project_id, updated_at, title FROM sessions WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
        .all(...params, limit, offset)
    },
    clearAll() {
      db.exec('DELETE FROM sessions')
      db.exec('DELETE FROM fts_messages')
      // Handoff state lives in a separate db file and is never touched here.
    },
    close() {
      db.close()
    },
    slowTxnSamples: () => [...slowSamples],
  }
}

function rowToSession(row: Record<string, unknown>): SessionCacheRow {
  return {
    providerId: String(row.provider_id),
    sessionKey: String(row.session_key),
    updatedAt: String(row.updated_at),
    title: row.title === null ? null : String(row.title),
    dataJson: String(row.data_json),
    filePath: String(row.file_path),
    mtimeMs: Number(row.mtime_ms),
    sizeBytes: Number(row.size_bytes),
    parserVersion: Number(row.parser_version),
    byteOffset: row.byte_offset === null ? null : Number(row.byte_offset),
    prefixHash: row.prefix_hash === null ? null : String(row.prefix_hash),
    scannedAt: String(row.scanned_at),
  }
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      project_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      session_key TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      title TEXT,
      data_json TEXT NOT NULL,
      file_path TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      parser_version INTEGER NOT NULL,
      byte_offset INTEGER,
      prefix_hash TEXT,
      scanned_at TEXT NOT NULL,
      fts_ready INTEGER NOT NULL DEFAULT 0,
      fts_truncated INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, provider_id, session_key)
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_project_updated ON sessions (project_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_project_path ON sessions (project_id, file_path);
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_messages USING fts5(
      text,
      session_key UNINDEXED,
      project_id UNINDEXED,
      provider_id UNINDEXED,
      role UNINDEXED,
      tokenize = 'trigram'
    );
  `)
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schemaVersion')
  const current = row ? Number(row.value) : 0
  if (current > SCHEMA_VERSION) throw new Error('cache schema is newer than the app')
  if (current < 2 && current >= 1) {
    // v1 → v2: FTS columns on sessions (the virtual table is CREATE IF NOT EXISTS above).
    const cols = db.prepare("PRAGMA table_info('sessions')").all().map((row) => String(row.name))
    if (!cols.includes('fts_ready')) db.exec('ALTER TABLE sessions ADD COLUMN fts_ready INTEGER NOT NULL DEFAULT 0')
    if (!cols.includes('fts_truncated')) db.exec('ALTER TABLE sessions ADD COLUMN fts_truncated INTEGER NOT NULL DEFAULT 0')
  }
  if (current < SCHEMA_VERSION) {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('schemaVersion', String(SCHEMA_VERSION))
  }
}

function keepCorruptCopy(dbPath: string): void {
  if (!existsSync(dbPath)) return
  try {
    copyFileSync(dbPath, `${dbPath}.corrupt`)
  } catch {
    // best-effort; the rebuild below still proceeds
  }
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      /* best-effort */
    }
  }
}
