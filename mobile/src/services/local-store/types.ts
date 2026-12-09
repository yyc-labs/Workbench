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

/** 会话估算花费：两种币种各一份，缺省表示电脑上没配那个币种的价。 */
export type ThreadSpend = { CNY?: number; USD?: number }

export type CachedThread = {
  projectId: string
  threadId: string
  title: string
  status: string
  archivedAt: number | null
  updatedAt: number
  projectPath?: string
  pendingApprovalCount?: number
  /** 估算花费（电脑端算好下发）：离线时卡片也要能看到金额，所以随会话一起缓存。 */
  spend?: ThreadSpend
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

/** 文件浏览缓存（docs/todo/27）：与消息缓存完全独立，清空它不影响会话。 */
export type CachedFileEntry = {
  name: string
  relativePath: string
  kind: 'file' | 'directory'
  isExcluded?: boolean
}

export type CachedFileDir = {
  rev: string
  entries: CachedFileEntry[]
  updatedAt: number
  /** 收到脏事件但用户还没回来看：下次进入必须重拉。 */
  dirty?: boolean
}

export type CachedFileContent = {
  rev: string
  content: string
  language: string
  kind: string
  size: number
  mtimeMs: number
  truncated: boolean
  nextOffset: number | null
  updatedAt: number
}

/** 一个项目的文件缓存：dirs 以 '' 表示项目根，files 以 posix 相对路径为键。 */
export type CachedFilesProject = {
  dirs: Record<string, CachedFileDir>
  files: Record<string, CachedFileContent>
}

export type FileCacheStats = {
  projects: number
  dirs: number
  dirtyDirs: number
  files: number
  bytes: number
}

export function emptyFilesProject(): CachedFilesProject {
  return { dirs: {}, files: {} }
}

/** 统计入口：两个后端都把项目缓存存成一段 JSON，统计只靠字串长度与键数。 */
export function summarizeFileCache(rawValues: Iterable<string>): FileCacheStats {
  let projects = 0
  let dirs = 0
  let dirtyDirs = 0
  let files = 0
  let bytes = 0
  for (const raw of rawValues) {
    projects += 1
    bytes += raw.length * 2
    try {
      const parsed = JSON.parse(raw) as Partial<CachedFilesProject>
      const dirMap = parsed.dirs ?? {}
      dirs += Object.keys(dirMap).length
      dirtyDirs += Object.values(dirMap).filter((entry) => Boolean(entry?.dirty)).length
      files += Object.keys(parsed.files ?? {}).length
    } catch {
      // 坏数据只计入字节：缓存可重建，不为它影响清理页。
    }
  }
  return { projects, dirs, dirtyDirs, files, bytes }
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
  /** 文件浏览缓存：读 / 写 / 枚举 / 统计 / 清理（不碰会话数据）。 */
  getFileCache(projectId: string): Promise<CachedFilesProject>
  setFileCache(projectId: string, cache: CachedFilesProject): Promise<void>
  listFileCacheProjectIds(): Promise<string[]>
  fileCacheStats(): Promise<FileCacheStats>
  clearFileCache(projectId?: string): Promise<void>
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
