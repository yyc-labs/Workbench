import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite'
import { WorkbenchNetwork } from '../../native/workbenchNetwork'
import type { CachedCliMessage, CachedFilesProject, CachedMessage, CachedProject, CachedRun, CachedThread, FileCacheStats, LocalStore, ProjectCatalogs, RecentFileEntry, StoreStats, StreamState, SyncState, ThreadSpend } from './types'
import { emptyFilesProject, mergeRecentFile, parseRecentFiles, summarizeFileCache } from './types'

const DB_NAME = 'workbench_remote'
const STREAM_STATE_KEY = 'stream-state'
const PROJECT_CATALOGS_KEY = 'project-catalogs'
/** 文件缓存按项目分键存在 meta 里：目录列表 + 预览内容都是可丢弃数据，不值得为它建三张表。 */
const FILE_CACHE_PREFIX = 'files:'
/** 最近查看的文件是一张有序列表，不适合拆表：单独一个 meta 键，写入即整表覆盖。 */
const RECENT_FILES_KEY = 'recent-files'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL,
  color TEXT, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS threads (
  project_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', status TEXT,
  archived_at INTEGER, updated_at INTEGER, spend_json TEXT,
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
CREATE TABLE IF NOT EXISTS cli_messages (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL,
  content TEXT, reasoning TEXT, tool_json TEXT, at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cli_messages_session ON cli_messages(session_id, at);
CREATE INDEX IF NOT EXISTS idx_cli_messages_at ON cli_messages(at);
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
    // 老库补列：分类/技术栈字段是后加的，缺列直接查会报 no such column。
    await this.ensureColumn(db, 'projects', 'pinned', 'INTEGER')
    await this.ensureColumn(db, 'projects', 'folder_id', 'TEXT')
    await this.ensureColumn(db, 'projects', 'tag_ids', 'TEXT')
    await this.ensureColumn(db, 'projects', 'project_type', 'TEXT')
    await this.ensureColumn(db, 'projects', 'custom_type', 'TEXT')
    await this.ensureColumn(db, 'projects', 'package_manager', 'TEXT')
    await this.ensureColumn(db, 'projects', 'last_opened', 'INTEGER')
    // 会话花费是后加的：老库补列，离线时卡片才能直接显示上次同步到的金额。
    await this.ensureColumn(db, 'threads', 'spend_json', 'TEXT')
    this.db = db
  }

  private async ensureColumn(db: SQLiteDBConnection, table: string, column: string, declaration: string): Promise<void> {
    const info = await db.query(`PRAGMA table_info(${table})`)
    const columns = (info.values ?? []) as { name?: unknown }[]
    if (columns.some((item) => String(item.name) === column)) return
    await db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`)
  }

  async getMeta(key: string): Promise<string | null> {
    const result = await this.conn().query('SELECT value FROM meta WHERE key = ?', [key])
    const raw = (result.values?.[0] as { value?: unknown } | undefined)?.value
    return typeof raw === 'string' ? raw : null
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.conn().run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, value])
  }

  async deleteMeta(key: string): Promise<void> {
    await this.conn().run('DELETE FROM meta WHERE key = ?', [key])
  }

  async replaceProjects(projects: CachedProject[]): Promise<void> {
    const db = this.conn()
    await db.execute('BEGIN;')
    try {
      await db.run('DELETE FROM projects', [])
      for (const project of projects) {
        await db.run('INSERT OR REPLACE INTO projects (id, name, path, color, updated_at, pinned, folder_id, tag_ids, project_type, custom_type, package_manager, last_opened) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
          project.id,
          project.name,
          project.path,
          project.color ?? null,
          project.updatedAt,
          project.pinned ? 1 : 0,
          project.folderId ?? null,
          project.tagIds && project.tagIds.length > 0 ? JSON.stringify(project.tagIds) : null,
          project.projectType ?? null,
          project.customType ?? null,
          project.packageManager ?? null,
          project.lastOpened ?? null,
        ])
      }
      await db.execute('COMMIT;')
    } catch (error) {
      await db.execute('ROLLBACK;')
      throw error
    }
  }

  async listProjects(): Promise<CachedProject[]> {
    const result = await this.conn().query('SELECT * FROM projects ORDER BY updated_at DESC')
    return (result.values ?? []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      name: String(row.name ?? ''),
      path: String(row.path ?? ''),
      color: row.color === null || row.color === undefined ? null : String(row.color),
      updatedAt: Number(row.updated_at ?? 0),
      lastOpened: row.last_opened === null || row.last_opened === undefined ? null : Number(row.last_opened),
      pinned: Number(row.pinned ?? 0) === 1,
      folderId: row.folder_id === null || row.folder_id === undefined ? null : String(row.folder_id),
      tagIds: parseStringArray(row.tag_ids),
      projectType: row.project_type === null || row.project_type === undefined ? null : String(row.project_type),
      customType: row.custom_type === null || row.custom_type === undefined ? null : String(row.custom_type),
      packageManager: row.package_manager === null || row.package_manager === undefined ? null : String(row.package_manager),
    }))
  }

  async getProjectCatalogs(): Promise<ProjectCatalogs> {
    const result = await this.conn().query('SELECT value FROM meta WHERE key = ?', [PROJECT_CATALOGS_KEY])
    const raw = (result.values?.[0] as { value?: unknown } | undefined)?.value
    if (typeof raw !== 'string') return { folders: [], tags: [] }
    try {
      const parsed = JSON.parse(raw) as Partial<ProjectCatalogs>
      return {
        folders: Array.isArray(parsed.folders) ? parsed.folders : [],
        tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      }
    } catch {
      return { folders: [], tags: [] }
    }
  }

  async setProjectCatalogs(catalogs: ProjectCatalogs): Promise<void> {
    await this.conn().run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [PROJECT_CATALOGS_KEY, JSON.stringify(catalogs)])
  }

  async listCachedThreadIds(): Promise<string[]> {
    const result = await this.conn().query('SELECT DISTINCT thread_id FROM messages')
    return (result.values ?? []).map((row: Record<string, unknown>) => String(row.thread_id)).filter(Boolean)
  }

  async upsertThreads(threads: CachedThread[]): Promise<void> {
    for (const thread of threads) {
      await this.conn().run('INSERT OR REPLACE INTO threads (project_id, thread_id, title, status, archived_at, updated_at, spend_json) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        thread.projectId,
        thread.threadId,
        thread.title,
        thread.status,
        thread.archivedAt ?? null,
        thread.updatedAt,
        thread.spend ? JSON.stringify(thread.spend) : null,
      ])
    }
  }

  async listThreads(): Promise<CachedThread[]> {
    const result = await this.conn().query('SELECT * FROM threads ORDER BY updated_at DESC')
    return (result.values ?? []).map((row: Record<string, unknown>) => {
      const spend = parseThreadSpend(row.spend_json)
      return {
        projectId: String(row.project_id),
        threadId: String(row.thread_id),
        title: String(row.title ?? ''),
        status: String(row.status ?? ''),
        archivedAt: row.archived_at === null || row.archived_at === undefined ? null : Number(row.archived_at),
        updatedAt: Number(row.updated_at ?? 0),
        ...(spend ? { spend } : {}),
      }
    })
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

  async upsertCliMessages(messages: CachedCliMessage[]): Promise<void> {
    for (const message of messages) {
      await this.conn().run('INSERT OR REPLACE INTO cli_messages (id, session_id, role, content, reasoning, tool_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)', [message.id, message.sessionId, message.role, message.content, message.reasoning, message.toolJson, message.at])
    }
  }

  async listCliMessages(sessionId: string): Promise<CachedCliMessage[]> {
    const result = await this.conn().query('SELECT * FROM cli_messages WHERE session_id = ? ORDER BY at ASC', [sessionId])
    return (result.values ?? []).map((row: Record<string, unknown>) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      role: String(row.role),
      content: String(row.content ?? ''),
      reasoning: row.reasoning === null || row.reasoning === undefined ? null : String(row.reasoning),
      toolJson: row.tool_json === null || row.tool_json === undefined ? null : String(row.tool_json),
      at: Number(row.at ?? 0),
    }))
  }

  async clearCliMessagesBefore(before: number): Promise<void> {
    await this.conn().run('DELETE FROM cli_messages WHERE at < ?', [before])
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

  async getStreamState(): Promise<StreamState | null> {
    const result = await this.conn().query('SELECT value FROM meta WHERE key = ?', [STREAM_STATE_KEY])
    const raw = (result.values?.[0] as { value?: unknown } | undefined)?.value
    if (typeof raw !== 'string') return null
    try {
      const parsed = JSON.parse(raw) as Partial<StreamState>
      if (typeof parsed.streamId !== 'string' || typeof parsed.watermarkSeq !== 'number') return null
      return { streamId: parsed.streamId, watermarkSeq: parsed.watermarkSeq, updatedAt: Number(parsed.updatedAt ?? 0) }
    } catch {
      return null
    }
  }

  async setStreamState(state: StreamState): Promise<void> {
    await this.conn().run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [STREAM_STATE_KEY, JSON.stringify(state)])
  }

  async clearStreamState(): Promise<void> {
    await this.conn().run('DELETE FROM meta WHERE key = ?', [STREAM_STATE_KEY])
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
    // 不能先 close 再 deleteDatabase：closeConnection 会把连接从插件连接池移除，
    // deleteDatabase 随后找不到连接直接抛错，store 会停在 db = null 的坏状态。
    // 保留连接逐表清空，再 VACUUM 归还文件页。
    const db = this.conn()
    await db.execute('BEGIN;')
    try {
      for (const table of ['messages', 'runs', 'threads', 'projects', 'cli_messages', 'sync_state', 'meta']) {
        await db.run(`DELETE FROM ${table}`, [])
      }
      await db.execute('COMMIT;')
    } catch (error) {
      await db.execute('ROLLBACK;')
      throw error
    }
    await db.execute('VACUUM;')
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

  async getFileCache(projectId: string): Promise<CachedFilesProject> {
    const result = await this.conn().query('SELECT value FROM meta WHERE key = ?', [`${FILE_CACHE_PREFIX}${projectId}`])
    const raw = (result.values?.[0] as { value?: unknown } | undefined)?.value
    if (typeof raw !== 'string') return emptyFilesProject()
    try {
      const parsed = JSON.parse(raw) as Partial<CachedFilesProject>
      return {
        dirs: parsed.dirs && typeof parsed.dirs === 'object' ? parsed.dirs : {},
        files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
      }
    } catch {
      // 墏掉的 JSON 当空缓存：文件缓存可重建，不值得让整页报错。
      return emptyFilesProject()
    }
  }

  async setFileCache(projectId: string, cache: CachedFilesProject): Promise<void> {
    await this.conn().run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [`${FILE_CACHE_PREFIX}${projectId}`, JSON.stringify(cache)])
  }

  async listFileCacheProjectIds(): Promise<string[]> {
    const result = await this.conn().query('SELECT key FROM meta WHERE key LIKE ?', [`${FILE_CACHE_PREFIX}%`])
    return (result.values ?? []).map((row: Record<string, unknown>) => String(row.key).slice(FILE_CACHE_PREFIX.length)).filter(Boolean)
  }

  async fileCacheStats(): Promise<FileCacheStats> {
    const result = await this.conn().query('SELECT value FROM meta WHERE key LIKE ?', [`${FILE_CACHE_PREFIX}%`])
    return summarizeFileCache((result.values ?? []).map((row: Record<string, unknown>) => String(row.value ?? '')))
  }

  async clearFileCache(projectId?: string): Promise<void> {
    if (projectId) {
      await this.conn().run('DELETE FROM meta WHERE key = ?', [`${FILE_CACHE_PREFIX}${projectId}`])
      return
    }
    await this.conn().run('DELETE FROM meta WHERE key LIKE ?', [`${FILE_CACHE_PREFIX}%`])
  }

  async listRecentFiles(): Promise<RecentFileEntry[]> {
    const result = await this.conn().query('SELECT value FROM meta WHERE key = ?', [RECENT_FILES_KEY])
    return parseRecentFiles((result.values?.[0] as { value?: unknown } | undefined)?.value)
  }

  async recordRecentFile(entry: RecentFileEntry): Promise<RecentFileEntry[]> {
    const next = mergeRecentFile(await this.listRecentFiles(), entry)
    await this.conn().run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [RECENT_FILES_KEY, JSON.stringify(next)])
    return next
  }

  async removeRecentFile(projectId: string, path: string): Promise<RecentFileEntry[]> {
    const next = (await this.listRecentFiles()).filter((item) => !(item.projectId === projectId && item.path === path))
    await this.conn().run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [RECENT_FILES_KEY, JSON.stringify(next)])
    return next
  }

  private conn(): SQLiteDBConnection {
    if (!this.db) throw new Error('Local cache is not ready.')
    return this.db
  }
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

/** 会话花费：脏数据当「没金额」，不让一行坏 JSON 把整张会话列表查挂。 */
function parseThreadSpend(raw: unknown): ThreadSpend | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = JSON.parse(raw) as { CNY?: unknown; USD?: unknown }
    const spend: ThreadSpend = {}
    if (typeof parsed?.CNY === 'number' && Number.isFinite(parsed.CNY)) spend.CNY = parsed.CNY
    if (typeof parsed?.USD === 'number' && Number.isFinite(parsed.USD)) spend.USD = parsed.USD
    return spend.CNY === undefined && spend.USD === undefined ? null : spend
  } catch {
    return null
  }
}
