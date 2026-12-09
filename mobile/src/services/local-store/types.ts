export type CachedThread = {
  projectId: string
  threadId: string
  title: string
  status: string
  archivedAt: number | null
  updatedAt: number
  projectPath?: string
  pendingApprovalCount?: number
}

export type CachedRun = {
  runId: string
  projectId: string
  threadId: string
  status: string
  startedAt: number
  endedAt: number | null
  error: string | null
  modelName: string
  changeCount: number
  updatedAt: number
}

export type CachedMessage = {
  id: string
  runId: string
  threadId: string
  projectId: string
  role: string
  content: string
  reasoning: string | null
  toolJson: string | null
  createdAt: number
  updatedAt: number
}

export type SyncState = {
  runId: string
  streamId: string
  watermarkSeq: number
  lastMessageId: string | null
  syncedAt: number
}

export type StoreStats = {
  pageCount: number
  pageSize: number
  freelistCount: number
  dbBytes: number
  walBytes: number
  shmBytes: number
  reclaimableBytes: number
}

export interface LocalStore {
  readonly backend: 'sqlite' | 'localStorage'
  init(): Promise<void>
  upsertThreads(threads: CachedThread[]): Promise<void>
  listThreads(): Promise<CachedThread[]>
  upsertRuns(runs: CachedRun[]): Promise<void>
  upsertMessages(messages: CachedMessage[]): Promise<void>
  listMessages(threadId: string): Promise<CachedMessage[]>
  setSyncState(state: SyncState): Promise<void>
  getSyncState(runId: string): Promise<SyncState | null>
  clearThread(projectId: string, threadId: string): Promise<void>
  clearRun(projectId: string, threadId: string, runId: string): Promise<void>
  clearAll(): Promise<void>
  stats(): Promise<StoreStats>
  compact(): Promise<void>
}

export const EMPTY_STATS: StoreStats = {
  pageCount: 0,
  pageSize: 0,
  freelistCount: 0,
  dbBytes: 0,
  walBytes: 0,
  shmBytes: 0,
  reclaimableBytes: 0,
}
