export type CachedProject = {
  id: string
  name: string
  path: string
  color?: string | null
  updatedAt: number
  lastOpened?: number | null
  pinned?: boolean
  folderId?: string | null
  tagIds?: string[]
  projectType?: string | null
  customType?: string | null
  packageManager?: string | null
}

export type CachedProjectFolder = { id: string; name: string; color?: string | null }

export type CachedProjectTag = { id: string; name: string; color?: string | null }

export type ProjectCatalogs = {
  folders: CachedProjectFolder[]
  tags: CachedProjectTag[]
}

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

/** 连接级游标：streamId 变化（桌面网关重启）后旧游标不可续用，只能转快照。 */
export type StreamState = {
  streamId: string
  watermarkSeq: number
  updatedAt: number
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
  replaceProjects(projects: CachedProject[]): Promise<void>
  listProjects(): Promise<CachedProject[]>
  getProjectCatalogs(): Promise<ProjectCatalogs>
  setProjectCatalogs(catalogs: ProjectCatalogs): Promise<void>
  upsertThreads(threads: CachedThread[]): Promise<void>
  listThreads(): Promise<CachedThread[]>
  /** 已有正文缓存的会话：项目弹窗据此区分「可用」与「可以拉取」。 */
  listCachedThreadIds(): Promise<string[]>
  upsertRuns(runs: CachedRun[]): Promise<void>
  upsertMessages(messages: CachedMessage[]): Promise<void>
  listMessages(threadId: string): Promise<CachedMessage[]>
  setSyncState(state: SyncState): Promise<void>
  getSyncState(runId: string): Promise<SyncState | null>
  getStreamState(): Promise<StreamState | null>
  setStreamState(state: StreamState): Promise<void>
  clearStreamState(): Promise<void>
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
