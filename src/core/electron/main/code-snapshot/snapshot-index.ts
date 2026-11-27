import { mkdirSync, renameSync, statSync, unlinkSync } from 'fs'
import path from 'path'
import { DatabaseSync } from 'node:sqlite'
import type { CodeFileSnapshotRecord, CodeSnapshotCaptureState, CodeSnapshotSkipReason } from '../../../shared/codeSnapshot/types'
import { snapshotDbPath } from './paths'

const SCHEMA_VERSION = 1
const BUSY_TIMEOUT_MS = 2000

const CREATE_TABLES = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshots (
  ref_key TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  line_anchor TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  source_commit TEXT,
  source_blob_oid TEXT,
  content_hash TEXT NOT NULL DEFAULT '',
  capture_state TEXT NOT NULL,
  skip_reason TEXT,
  error TEXT,
  storage_type TEXT NOT NULL,
  object_hash TEXT,
  base_hash TEXT,
  patch_hash TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  captured_at INTEGER NOT NULL DEFAULT 0,
  capture_trigger TEXT NOT NULL,
  baseline_kind TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_project ON snapshots(project_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_session ON snapshots(project_id, session_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_state ON snapshots(project_id, capture_state);
CREATE INDEX IF NOT EXISTS idx_snapshots_content ON snapshots(content_hash);
`

const CAPTURE_STATES: CodeSnapshotCaptureState[] = ['pending', 'ok', 'failed', 'skipped']
const SKIP_REASONS: CodeSnapshotSkipReason[] = ['self-referential', 'oversized', 'non-text', 'outside-root', 'missing', 'source-out-of-scope']

function toNullableText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function toState(value: unknown): CodeSnapshotCaptureState {
  return CAPTURE_STATES.includes(value as CodeSnapshotCaptureState) ? (value as CodeSnapshotCaptureState) : 'pending'
}

function toSkipReason(value: unknown): CodeSnapshotSkipReason | undefined {
  return SKIP_REASONS.includes(value as CodeSnapshotSkipReason) ? (value as CodeSnapshotSkipReason) : undefined
}

function rowToRecord(row: Record<string, unknown>): CodeFileSnapshotRecord {
  return {
    refKey: String(row.ref_key ?? ''),
    projectId: String(row.project_id ?? ''),
    sessionId: String(row.session_id ?? ''),
    sourcePath: String(row.source_path ?? ''),
    lineAnchor: String(row.line_anchor ?? ''),
    startLine: Number(row.start_line) || 1,
    endLine: Number(row.end_line) || Number(row.start_line) || 1,
    sourceCommit: toNullableText(row.source_commit),
    sourceBlobOid: toNullableText(row.source_blob_oid),
    contentHash: String(row.content_hash ?? ''),
    captureState: toState(row.capture_state),
    skipReason: toSkipReason(row.skip_reason),
    error: toNullableText(row.error),
    storageType: row.storage_type === 'blob' || row.storage_type === 'delta' ? row.storage_type : 'none',
    objectHash: toNullableText(row.object_hash),
    baseHash: toNullableText(row.base_hash),
    patchHash: toNullableText(row.patch_hash),
    byteSize: Number(row.byte_size) || 0,
    capturedAt: Number(row.captured_at) || 0,
    captureTrigger: row.capture_trigger === 'editor' || row.capture_trigger === 'scan' || row.capture_trigger === 'backfill' ? row.capture_trigger : 'scan',
    baselineKind: row.baseline_kind === 'git-head' ? 'git-head' : 'none',
  }
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      unlinkSync(`${dbPath}${suffix}`)
    } catch {
      // 文件本来就不存在（或被占用），重建流程继续尝试即可。
    }
  }
}

/** 损坏库留副本再重建，与 agent-history/cache/db.ts 同一姿态：快照索引丢了不影响正文可读。 */
function keepCorruptCopy(dbPath: string): void {
  try {
    if (!statSync(dbPath).isFile()) return
    renameSync(dbPath, `${dbPath}.corrupt-${Date.now()}`)
  } catch {
    // 保留副本失败不影响重建。
  }
}

function openDatabase(dbPath: string): DatabaseSync {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`)
  db.exec(CREATE_TABLES)
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schemaVersion', String(SCHEMA_VERSION))
  return db
}

export type SessionPendingSeed = {
  refKey: string
  projectId: string
  sessionId: string
  sourcePath: string
  lineAnchor: string
  startLine: number
  endLine: number
  captureTrigger: 'scan' | 'backfill'
}

export type SnapshotIndex = {
  get: (refKey: string) => CodeFileSnapshotRecord | null
  upsert: (record: CodeFileSnapshotRecord) => boolean
  /** 登记「已知但还没抓」的行，供回填队列跨进程重启续跑；已存在的行不动。 */
  seedPending: (seed: SessionPendingSeed) => boolean
  listPending: (projectId: string, limit: number) => CodeFileSnapshotRecord[]
  /** 回填队列跨项目续跑：返回仍有 pending 行的项目 id（'' 通配不需要，按项目取即可）。 */
  listPendingProjects: (limit: number) => string[]
  listBySession: (projectId: string, sessionId: string) => CodeFileSnapshotRecord[]
  /** 导出/清理用：某项目全部记录（含 pending/failed，导出时按状态过滤）。 */
  listRecords: (projectId: string) => CodeFileSnapshotRecord[]
  /** 对象库 GC 的可达集来源。 */
  listReferencedHashes: (projectId: string) => Set<string>
  counts: (projectId: string) => Record<CodeSnapshotCaptureState, number>
  /** 设置页占用统计：只列出确实有快照记录的项目。 */
  listProjectIds: () => string[]
  deleteBySession: (projectId: string, sessionId: string) => number
  deleteAll: (projectId: string) => number
  close: () => void
}

export function openSnapshotIndex(requestedPath?: string): SnapshotIndex {
  const target = requestedPath || snapshotDbPath()
  let db: DatabaseSync
  try {
    db = openDatabase(target)
  } catch {
    keepCorruptCopy(target)
    removeDbFiles(target)
    db = openDatabase(target)
  }

  const statements = {
    get: db.prepare('SELECT * FROM snapshots WHERE ref_key = ?'),
    upsert: db.prepare(`
      INSERT INTO snapshots (
        ref_key, project_id, session_id, source_path, line_anchor, start_line, end_line,
        source_commit, source_blob_oid, content_hash, capture_state, skip_reason, error, storage_type,
        object_hash, base_hash, patch_hash, byte_size, captured_at, capture_trigger, baseline_kind
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ref_key) DO UPDATE SET
        source_path = excluded.source_path,
        source_commit = excluded.source_commit,
        source_blob_oid = excluded.source_blob_oid,
        content_hash = excluded.content_hash,
        capture_state = excluded.capture_state,
        skip_reason = excluded.skip_reason,
        error = excluded.error,
        storage_type = excluded.storage_type,
        object_hash = excluded.object_hash,
        base_hash = excluded.base_hash,
        patch_hash = excluded.patch_hash,
        byte_size = excluded.byte_size,
        captured_at = excluded.captured_at,
        capture_trigger = excluded.capture_trigger,
        baseline_kind = excluded.baseline_kind
    `),
    seedPending: db.prepare(`
      INSERT INTO snapshots (
        ref_key, project_id, session_id, source_path, line_anchor, start_line, end_line,
        content_hash, capture_state, storage_type, byte_size, captured_at, capture_trigger, baseline_kind
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'pending', 'none', 0, ?, ?, 'none')
      ON CONFLICT(ref_key) DO NOTHING
    `),
    listPending: db.prepare("SELECT * FROM snapshots WHERE project_id = ? AND capture_state = 'pending' ORDER BY captured_at ASC, ref_key ASC LIMIT ?"),
    listPendingProjects: db.prepare("SELECT DISTINCT project_id FROM snapshots WHERE capture_state = 'pending' ORDER BY project_id ASC LIMIT ?"),
    listBySession: db.prepare('SELECT * FROM snapshots WHERE project_id = ? AND session_id = ? ORDER BY start_line ASC'),
    listRecords: db.prepare('SELECT * FROM snapshots WHERE project_id = ? ORDER BY session_id ASC, start_line ASC, ref_key ASC'),
    listHashes: db.prepare('SELECT object_hash, base_hash, patch_hash FROM snapshots WHERE project_id = ?'),
    listProjectIds: db.prepare('SELECT DISTINCT project_id FROM snapshots ORDER BY project_id ASC'),
    counts: db.prepare('SELECT capture_state, COUNT(*) AS total FROM snapshots WHERE project_id = ? GROUP BY capture_state'),
    deleteBySession: db.prepare('DELETE FROM snapshots WHERE project_id = ? AND session_id = ?'),
    deleteAll: db.prepare('DELETE FROM snapshots WHERE project_id = ?'),
  }

  return {
    get: (refKey) => {
      const row = statements.get.get(refKey) as Record<string, unknown> | undefined
      return row ? rowToRecord(row) : null
    },

    upsert: (record) => {
      statements.upsert.run(
        record.refKey,
        record.projectId,
        record.sessionId,
        record.sourcePath,
        record.lineAnchor,
        record.startLine,
        record.endLine,
        record.sourceCommit ?? null,
        record.sourceBlobOid ?? null,
        record.contentHash,
        record.captureState,
        record.skipReason ?? null,
        record.error ?? null,
        record.storageType,
        record.objectHash ?? null,
        record.baseHash ?? null,
        record.patchHash ?? null,
        record.byteSize,
        record.capturedAt,
        record.captureTrigger,
        record.baselineKind,
      )
      return true
    },

    seedPending: (seed) => {
      const result = statements.seedPending.run(seed.refKey, seed.projectId, seed.sessionId, seed.sourcePath, seed.lineAnchor, seed.startLine, seed.endLine, Date.now(), seed.captureTrigger)
      return Number(result?.changes ?? 0) > 0
    },

    listPending: (projectId, limit) => (statements.listPending.all(projectId, Math.max(1, Math.floor(limit) || 1)) as Record<string, unknown>[]).map(rowToRecord),

    listPendingProjects: (limit) => (statements.listPendingProjects.all(Math.max(1, Math.floor(limit) || 1)) as Array<Record<string, unknown>>).map((row) => String(row.project_id ?? '')).filter(Boolean),

    listBySession: (projectId, sessionId) => (statements.listBySession.all(projectId, sessionId) as Record<string, unknown>[]).map(rowToRecord),

    listRecords: (projectId) => (statements.listRecords.all(projectId) as Record<string, unknown>[]).map(rowToRecord),

    listReferencedHashes: (projectId) => {
      const hashes = new Set<string>()
      for (const row of statements.listHashes.all(projectId) as Record<string, unknown>[]) {
        for (const key of ['object_hash', 'base_hash', 'patch_hash']) {
          const value = row[key]
          if (typeof value === 'string' && value.trim()) hashes.add(value.trim().toLowerCase())
        }
      }
      return hashes
    },

    counts: (projectId) => {
      const counts: Record<CodeSnapshotCaptureState, number> = { pending: 0, ok: 0, failed: 0, skipped: 0 }
      for (const row of statements.counts.all(projectId) as Array<Record<string, unknown>>) {
        const state = toState(row.capture_state)
        counts[state] += Number(row.total) || 0
      }
      return counts
    },

    listProjectIds: () => (statements.listProjectIds.all() as Array<Record<string, unknown>>).map((row) => String(row.project_id ?? '')).filter(Boolean),

    deleteBySession: (projectId, sessionId) => Number(statements.deleteBySession.run(projectId, sessionId)?.changes ?? 0),

    deleteAll: (projectId) => Number(statements.deleteAll.run(projectId)?.changes ?? 0),

    close: () => {
      try {
        db.close()
      } catch {
        // 已关闭或句柄失效，忽略。
      }
    },
  }
}
