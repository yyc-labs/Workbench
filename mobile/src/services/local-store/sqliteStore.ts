import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite'
import { WorkbenchNetwork } from '../../native/workbenchNetwork'
import type { CachedMessage, CachedRun, CachedThread, LocalStore, StoreStats, SyncState } from './types'

const DB_NAME = 'workbench_remote'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS threads (
  project_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', status TEXT,
  archived_at INTEGER, updated_at INTEGER,
  PRIMARY KEY (project_id, thread_id)
);
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  status TEXT NOT NULL, started_at INTEGER, ended_at INTEGER,
  error TEXT, model_name TEXT, change_count INTEGER DEFAULT 0, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, thread_id TEXT NOT NULL, project_id TEXT NOT NULL,
  role TEXT NOT NULL, content TEXT, reasoning TEXT, tool_json TEXT,
  created_at INTEGER, updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_run ON messages(run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at);
CREATE TABLE IF NOT EXISTS sync_state (
  run_id TEXT PRIMARY KEY,
  stream_id TEXT NOT NULL,
  watermark_seq INTEGER NOT NULL,
  last_message_id TEXT,
  synced_at INTEGER
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

/**
 * 本地缓存：只为离线查看与重连加速，不是事实来源。
 * 删除消息的每条路径都必须同时失效对应 sync_state，否则会形成永久空洞（§4.4）。
 */
export class SqliteStore implements LocalStore {
  readonly backend = 'sqlite' as const
  private sqlite: SQLiteConnection | null = null
  private db: SQLiteDBConnection | null = null

  async init(): Promise<void> {
    const sqlite = new SQLiteConnection(CapacitorSQLite)
    const { passphrase } = await WorkbenchNetwork.getDatabasePassphrase()
    const stored = await CapacitorSQLite.isSecretStored()
    if (!stored.result) await CapacitorSQLite.setEncryptionSecret({ passphrase })
    const existing = await sqlite.isConnection(DB_NAME, false)
    const db = existing.result ? await sqlite.retrieveConnection(DB_NAME, false) : await sqlite.createConnection(DB_NAME, true, 'secret', 1, false)
    await db.open()
    // 返回结果集的 PRAGMA 在插件里只能走 query（run 用的是 execSQL，会直接报错）。
    await db.query('PRAGMA journal_mode = WAL;')
    await db.query('PRAGMA auto_vacuum = INCREMENTAL;')
    await db.execute(SCHEMA_SQL)
    this.sqlite = sqlite
    this.db = db
  }

  async upsertThreads(threads: CachedThread[]): Promise<void> {
    for (const thread of threads) {
      await this.conn().run('INSERT OR REPLACE INTO threads (project_id, thread_id, title, status, archived_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [thread.projectId, thread.threadId, thread.title, thread.status, thread.archivedAt ?? null, thread.updatedAt])
    }
  }

  async listThreads(): Promise<CachedThread[]> {
    const result = await this.conn().query('SELECT * FROM threads ORDER BY updated_at DESC')
    return (result.values ?? []).map((row: Record<string, unknown>) => ({
      projectId: String(row.project_id),
      threadId: String(row.thread_id),
      title: String(row.title ?? ''),
      status: String(row.status ?? ''),
      archivedAt: row.archived_at === null || row.archived_at === undefined ? null : Number(row.archived_at),
      updatedAt: Number(row.updated_at ?? 0),
    }))
  }

  async upsertRuns(runs: CachedRun[]): Promise<void> {
    for (const run of runs) {
      await this.conn().run('INSERT OR REPLACE INTO runs (run_id, project_id, thread_id, status, started_at, ended_at, error, model_name, change_count, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        run.runId,
        run.projectId,
        run.threadId,
        run.status,
        run.startedAt,
        run.endedAt,
        run.error,
        run.modelName,
        run.changeCount,
        run.updatedAt,
      ])
    }
  }

  async upsertMessages(messages: CachedMessage[]): Promise<void> {
    for (const message of messages) {
      await this.conn().run('INSERT OR REPLACE INTO messages (id, run_id, thread_id, project_id, role, content, reasoning, tool_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        message.id,
        message.runId,
        message.threadId,
        message.projectId,
        message.role,
        message.content,
        message.reasoning,
        message.toolJson,
        message.createdAt,
        message.updatedAt,
      ])
    }
  }

  async listMessages(threadId: string): Promise<CachedMessage[]> {
    const result = await this.conn().query('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC', [threadId])
    return (result.values ?? []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      runId: String(row.run_id),
      threadId: String(row.thread_id),
      projectId: String(row.project_id),
      role: String(row.role),
      content: String(row.content ?? ''),
      reasoning: row.reasoning === null || row.reasoning === undefined ? null : String(row.reasoning),
      toolJson: row.tool_json === null || row.tool_json === undefined ? null : String(row.tool_json),
      createdAt: Number(row.created_at ?? 0),
      updatedAt: Number(row.updated_at ?? 0),
    }))
  }

  async setSyncState(state: SyncState): Promise<void> {
    await this.conn().run('INSERT OR REPLACE INTO sync_state (run_id, stream_id, watermark_seq, last_message_id, synced_at) VALUES (?, ?, ?, ?, ?)', [state.runId, state.streamId, state.watermarkSeq, state.lastMessageId, state.syncedAt])
  }

  async getSyncState(runId: string): Promise<SyncState | null> {
    const result = await this.conn().query('SELECT * FROM sync_state WHERE run_id = ?', [runId])
    const row = result.values?.[0] as Record<string, unknown> | undefined
    if (!row) return null
    return {
      runId: String(row.run_id),
      streamId: String(row.stream_id),
      watermarkSeq: Number(row.watermark_seq ?? 0),
      lastMessageId: row.last_message_id === null || row.last_message_id === undefined ? null : String(row.last_message_id),
      syncedAt: Number(row.synced_at ?? 0),
    }
  }

  async clearThread(projectId: string, threadId: string): Promise<void> {
    const db = this.conn()
    await db.execute('BEGIN;')
    try {
      await db.run('DELETE FROM messages WHERE thread_id = ?', [threadId])
      await db.run('DELETE FROM sync_state WHERE run_id IN (SELECT run_id FROM runs WHERE project_id = ? AND thread_id = ?)', [projectId, threadId])
      await db.run('DELETE FROM runs WHERE project_id = ? AND thread_id = ?', [projectId, threadId])
      await db.run('DELETE FROM threads WHERE project_id = ? AND thread_id = ?', [projectId, threadId])
      await db.execute('COMMIT;')
    } catch (error) {
      await db.execute('ROLLBACK;')
      throw error
    }
  }

  async clearRun(projectId: string, threadId: string, runId: string): Promise<void> {
    const db = this.conn()
    await db.execute('BEGIN;')
    try {
      await db.run('DELETE FROM messages WHERE run_id = ?', [runId])
      await db.run('DELETE FROM sync_state WHERE run_id = ?', [runId])
      await db.run('DELETE FROM runs WHERE run_id = ?', [runId])
      const remaining = await db.query('SELECT COUNT(*) AS count FROM runs WHERE project_id = ? AND thread_id = ?', [projectId, threadId])
      if (Number((remaining.values?.[0] as { count?: unknown } | undefined)?.count ?? 0) === 0) {
        await db.run('DELETE FROM threads WHERE project_id = ? AND thread_id = ?', [projectId, threadId])
      }
      await db.execute('COMMIT;')
    } catch (error) {
      await db.execute('ROLLBACK;')
      throw error
    }
  }

  async clearAll(): Promise<void> {
    await this.close()
    await CapacitorSQLite.deleteDatabase({ database: DB_NAME, readonly: false })
    await this.init()
  }

  async stats(): Promise<StoreStats> {
    const db = this.conn()
    const read = async (pragma: string, key: string): Promise<number> => {
      const result = await db.query(`PRAGMA ${pragma}`)
      const row = result.values?.[0] as Record<string, unknown> | undefined
      return Number(row?.[key] ?? 0)
    }
    const pageCount = await read('page_count', 'page_count')
    const pageSize = await read('page_size', 'page_size')
    const freelistCount = await read('freelist_count', 'freelist_count')
    const sizes = await WorkbenchNetwork.getDatabaseFileSizes().catch(() => ({ db: 0, wal: 0, shm: 0 }))
    return {
      pageCount,
      pageSize,
      freelistCount,
      dbBytes: sizes.db,
      walBytes: sizes.wal,
      shmBytes: sizes.shm,
      reclaimableBytes: freelistCount * pageSize,
    }
  }

  async compact(): Promise<void> {
    const db = this.conn()
    await db.query('PRAGMA wal_checkpoint(TRUNCATE);')
    const stats = await this.stats()
    if (stats.reclaimableBytes > 0) await db.run('VACUUM;', [], false)
  }

  private async close(): Promise<void> {
    if (this.db) {
      await this.db.close().catch(() => undefined)
      this.db = null
    }
    if (this.sqlite) {
      await this.sqlite.closeConnection(DB_NAME, false).catch(() => undefined)
      this.sqlite = null
    }
  }

  private conn(): SQLiteDBConnection {
    if (!this.db) throw new Error('Local cache is not ready.')
    return this.db
  }
}
