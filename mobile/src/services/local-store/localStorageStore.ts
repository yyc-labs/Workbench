import type { CachedCliMessage, CachedFilesProject, CachedMessage, CachedProject, CachedRun, CachedThread, FileCacheStats, LocalStore, ProjectCatalogs, RecentFileEntry, StoreStats, StreamState, SyncState } from './types'
import { mergeRecentFile, parseRecentFiles, summarizeFileCache } from './types'

const PREFIX = 'workbenchRemote.cache.'
const PROJECTS_KEY = `${PREFIX}projects`
const PROJECT_CATALOGS_KEY = `${PREFIX}project-catalogs`
const THREADS_KEY = `${PREFIX}threads`
const RUNS_KEY = `${PREFIX}runs`
const MESSAGES_KEY = `${PREFIX}messages`
const CLI_MESSAGES_KEY = `${PREFIX}cli-messages`
const SYNC_KEY = `${PREFIX}sync`
const STREAM_KEY = `${PREFIX}stream`
const FILES_PREFIX = `${PREFIX}files.`
const RECENT_FILES_KEY = `${PREFIX}recent-files`
const META_PREFIX = `${PREFIX}meta.`

type Snapshot = {
  threads: Record<string, CachedThread>
  runs: Record<string, CachedRun>
  messages: Record<string, CachedMessage>
  sync: Record<string, SyncState>
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value))
}

/** 浏览器调试回退：与 SQLite 层同接口，数据落在 localStorage，仅用于 npm run dev。 */
export class LocalStorageStore implements LocalStore {
  readonly backend = 'localStorage' as const

  async init(): Promise<void> {
    if (!localStorage.getItem(PROJECTS_KEY)) write(PROJECTS_KEY, {})
    if (!localStorage.getItem(THREADS_KEY)) write(THREADS_KEY, {})
    if (!localStorage.getItem(RUNS_KEY)) write(RUNS_KEY, {})
    if (!localStorage.getItem(MESSAGES_KEY)) write(MESSAGES_KEY, {})
    if (!localStorage.getItem(CLI_MESSAGES_KEY)) write(CLI_MESSAGES_KEY, {})
    if (!localStorage.getItem(SYNC_KEY)) write(SYNC_KEY, {})
  }

  async getMeta(key: string): Promise<string | null> {
    return localStorage.getItem(`${META_PREFIX}${key}`)
  }

  async setMeta(key: string, value: string): Promise<void> {
    localStorage.setItem(`${META_PREFIX}${key}`, value)
  }

  async deleteMeta(key: string): Promise<void> {
    localStorage.removeItem(`${META_PREFIX}${key}`)
  }

  async replaceProjects(projects: CachedProject[]): Promise<void> {
    const map: Record<string, CachedProject> = {}
    for (const project of projects) map[project.id] = project
    write(PROJECTS_KEY, map)
  }

  async listProjects(): Promise<CachedProject[]> {
    return Object.values(read<Record<string, CachedProject>>(PROJECTS_KEY, {})).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getProjectCatalogs(): Promise<ProjectCatalogs> {
    const value = read<Partial<ProjectCatalogs>>(PROJECT_CATALOGS_KEY, {})
    return {
      folders: Array.isArray(value.folders) ? value.folders : [],
      tags: Array.isArray(value.tags) ? value.tags : [],
    }
  }

  async setProjectCatalogs(catalogs: ProjectCatalogs): Promise<void> {
    write(PROJECT_CATALOGS_KEY, catalogs)
  }

  async listCachedThreadIds(): Promise<string[]> {
    const ids = new Set<string>()
    for (const message of Object.values(read<Record<string, CachedMessage>>(MESSAGES_KEY, {}))) {
      if (message.threadId) ids.add(message.threadId)
    }
    return [...ids]
  }

  async upsertThreads(threads: CachedThread[]): Promise<void> {
    const map = read<Record<string, CachedThread>>(THREADS_KEY, {})
    for (const thread of threads) map[`${thread.projectId}\u0000${thread.threadId}`] = thread
    write(THREADS_KEY, map)
  }

  async listThreads(): Promise<CachedThread[]> {
    return Object.values(read<Record<string, CachedThread>>(THREADS_KEY, {})).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async upsertRuns(runs: CachedRun[]): Promise<void> {
    const map = read<Record<string, CachedRun>>(RUNS_KEY, {})
    for (const run of runs) map[run.runId] = run
    write(RUNS_KEY, map)
  }

  async upsertMessages(messages: CachedMessage[]): Promise<void> {
    const map = read<Record<string, CachedMessage>>(MESSAGES_KEY, {})
    for (const message of messages) map[message.id] = message
    write(MESSAGES_KEY, map)
  }

  async listMessages(threadId: string): Promise<CachedMessage[]> {
    return Object.values(read<Record<string, CachedMessage>>(MESSAGES_KEY, {}))
      .filter((message) => message.threadId === threadId)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  async upsertCliMessages(messages: CachedCliMessage[]): Promise<void> {
    const map = read<Record<string, CachedCliMessage>>(CLI_MESSAGES_KEY, {})
    for (const message of messages) map[message.id] = message
    write(CLI_MESSAGES_KEY, map)
  }

  async listCliMessages(sessionId: string): Promise<CachedCliMessage[]> {
    return Object.values(read<Record<string, CachedCliMessage>>(CLI_MESSAGES_KEY, {}))
      .filter((message) => message.sessionId === sessionId)
      .sort((a, b) => a.at - b.at)
  }

  async clearCliMessagesBefore(before: number): Promise<void> {
    const map = read<Record<string, CachedCliMessage>>(CLI_MESSAGES_KEY, {})
    let changed = false
    for (const [id, message] of Object.entries(map)) {
      if (message.at < before) {
        delete map[id]
        changed = true
      }
    }
    if (changed) write(CLI_MESSAGES_KEY, map)
  }

  async setSyncState(state: SyncState): Promise<void> {
    const map = read<Record<string, SyncState>>(SYNC_KEY, {})
    map[state.runId] = state
    write(SYNC_KEY, map)
  }

  async getSyncState(runId: string): Promise<SyncState | null> {
    return read<Record<string, SyncState>>(SYNC_KEY, {})[runId] ?? null
  }

  async getStreamState(): Promise<StreamState | null> {
    const value = read<StreamState | null>(STREAM_KEY, null)
    if (!value || typeof value.streamId !== 'string' || typeof value.watermarkSeq !== 'number') return null
    return value
  }

  async setStreamState(state: StreamState): Promise<void> {
    write(STREAM_KEY, state)
  }

  async clearStreamState(): Promise<void> {
    localStorage.removeItem(STREAM_KEY)
  }

  async clearThread(projectId: string, threadId: string): Promise<void> {
    const snapshot = this.readAll()
    const runIds = new Set(
      Object.values(snapshot.runs)
        .filter((run) => run.projectId === projectId && run.threadId === threadId)
        .map((run) => run.runId),
    )
    for (const [key, thread] of Object.entries(snapshot.threads)) {
      if (thread.projectId === projectId && thread.threadId === threadId) delete snapshot.threads[key]
    }
    for (const runId of runIds) delete snapshot.runs[runId]
    for (const [id, message] of Object.entries(snapshot.messages)) {
      if (message.threadId === threadId) delete snapshot.messages[id]
    }
    for (const runId of runIds) delete snapshot.sync[runId]
    this.writeAll(snapshot)
  }

  async clearRun(projectId: string, threadId: string, runId: string): Promise<void> {
    const snapshot = this.readAll()
    delete snapshot.runs[runId]
    delete snapshot.sync[runId]
    for (const [id, message] of Object.entries(snapshot.messages)) {
      if (message.runId === runId) delete snapshot.messages[id]
    }
    const remaining = Object.values(snapshot.runs).filter((run) => run.projectId === projectId && run.threadId === threadId)
    if (remaining.length === 0) delete snapshot.threads[`${projectId}\u0000${threadId}`]
    this.writeAll(snapshot)
  }

  async clearAll(): Promise<void> {
    this.clearMeta()
    localStorage.removeItem(PROJECTS_KEY)
    localStorage.removeItem(PROJECT_CATALOGS_KEY)
    localStorage.removeItem(THREADS_KEY)
    localStorage.removeItem(RUNS_KEY)
    localStorage.removeItem(MESSAGES_KEY)
    localStorage.removeItem(CLI_MESSAGES_KEY)
    localStorage.removeItem(SYNC_KEY)
    localStorage.removeItem(STREAM_KEY)
    localStorage.removeItem(RECENT_FILES_KEY)
    await this.init()
  }

  private clearMeta(): void {
    const keys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(META_PREFIX)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  }

  async stats(): Promise<StoreStats> {
    let bytes = 0
    for (const key of [PROJECTS_KEY, PROJECT_CATALOGS_KEY, THREADS_KEY, RUNS_KEY, MESSAGES_KEY, SYNC_KEY, STREAM_KEY]) {
      bytes += (localStorage.getItem(key) ?? '').length * 2
    }
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(META_PREFIX)) bytes += (localStorage.getItem(key) ?? '').length * 2
    }
    return {
      pageCount: 0,
      pageSize: 4096,
      freelistCount: 0,
      dbBytes: bytes,
      walBytes: 0,
      shmBytes: 0,
      reclaimableBytes: 0,
    }
  }

  async compact(): Promise<void> {
    // localStorage 没有 VACUUM 语义；重写一次即可去掉被替换的旧条目。
    this.writeAll(this.readAll())
  }

  async getFileCache(projectId: string): Promise<CachedFilesProject> {
    const value = read<Partial<CachedFilesProject>>(`${FILES_PREFIX}${projectId}`, {})
    return {
      dirs: value.dirs && typeof value.dirs === 'object' ? value.dirs : {},
      files: value.files && typeof value.files === 'object' ? value.files : {},
    }
  }

  async setFileCache(projectId: string, cache: CachedFilesProject): Promise<void> {
    write(`${FILES_PREFIX}${projectId}`, cache)
  }

  async listFileCacheProjectIds(): Promise<string[]> {
    const ids: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key?.startsWith(FILES_PREFIX)) ids.push(key.slice(FILES_PREFIX.length))
    }
    return ids
  }

  async fileCacheStats(): Promise<FileCacheStats> {
    const raw = (await this.listFileCacheProjectIds()).map((projectId) => localStorage.getItem(`${FILES_PREFIX}${projectId}`) ?? '')
    return summarizeFileCache(raw)
  }

  async clearFileCache(projectId?: string): Promise<void> {
    if (projectId) {
      localStorage.removeItem(`${FILES_PREFIX}${projectId}`)
      return
    }
    for (const id of await this.listFileCacheProjectIds()) localStorage.removeItem(`${FILES_PREFIX}${id}`)
  }

  async listRecentFiles(): Promise<RecentFileEntry[]> {
    return parseRecentFiles(localStorage.getItem(RECENT_FILES_KEY))
  }

  async recordRecentFile(entry: RecentFileEntry): Promise<RecentFileEntry[]> {
    const next = mergeRecentFile(await this.listRecentFiles(), entry)
    write(RECENT_FILES_KEY, next)
    return next
  }

  async removeRecentFile(projectId: string, path: string): Promise<RecentFileEntry[]> {
    const next = (await this.listRecentFiles()).filter((item) => !(item.projectId === projectId && item.path === path))
    write(RECENT_FILES_KEY, next)
    return next
  }

  private readAll(): Snapshot {
    return {
      threads: read(THREADS_KEY, {}),
      runs: read(RUNS_KEY, {}),
      messages: read(MESSAGES_KEY, {}),
      sync: read(SYNC_KEY, {}),
    }
  }

  private writeAll(snapshot: Snapshot): void {
    write(THREADS_KEY, snapshot.threads)
    write(RUNS_KEY, snapshot.runs)
    write(MESSAGES_KEY, snapshot.messages)
    write(SYNC_KEY, snapshot.sync)
  }
}
