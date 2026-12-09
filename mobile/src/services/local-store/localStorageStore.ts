import type { CachedMessage, CachedRun, CachedThread, LocalStore, StoreStats, SyncState } from './types'

const PREFIX = 'workbenchRemote.cache.'
const THREADS_KEY = `${PREFIX}threads`
const RUNS_KEY = `${PREFIX}runs`
const MESSAGES_KEY = `${PREFIX}messages`
const SYNC_KEY = `${PREFIX}sync`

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
    if (!localStorage.getItem(THREADS_KEY)) write(THREADS_KEY, {})
    if (!localStorage.getItem(RUNS_KEY)) write(RUNS_KEY, {})
    if (!localStorage.getItem(MESSAGES_KEY)) write(MESSAGES_KEY, {})
    if (!localStorage.getItem(SYNC_KEY)) write(SYNC_KEY, {})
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

  async setSyncState(state: SyncState): Promise<void> {
    const map = read<Record<string, SyncState>>(SYNC_KEY, {})
    map[state.runId] = state
    write(SYNC_KEY, map)
  }

  async getSyncState(runId: string): Promise<SyncState | null> {
    return read<Record<string, SyncState>>(SYNC_KEY, {})[runId] ?? null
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
    localStorage.removeItem(THREADS_KEY)
    localStorage.removeItem(RUNS_KEY)
    localStorage.removeItem(MESSAGES_KEY)
    localStorage.removeItem(SYNC_KEY)
    await this.init()
  }

  async stats(): Promise<StoreStats> {
    let bytes = 0
    for (const key of [THREADS_KEY, RUNS_KEY, MESSAGES_KEY, SYNC_KEY]) {
      bytes += (localStorage.getItem(key) ?? '').length * 2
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
