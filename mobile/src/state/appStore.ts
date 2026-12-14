import { type PairingPayload, parsePairingPayload, type RemoteEvent } from 'workbench-remote-protocol'
import { create } from 'zustand'
import { formatSpend, type RunAnchor, statusLabel } from '../lib/format'
import { prepareNotifications, showLocalNotice } from '../lib/notifications'
import { applyQueueCountsToThreads } from '../lib/queueCounts'
import { orderThreadsByRecency } from '../lib/threadOrder'
import { createUuid } from '../lib/uuid'
import { createLocalStore } from '../services/local-store'
import type { CachedCliMessage, CachedMessage, CachedProject, CachedRun, CachedThread, LocalStore, RecentFileEntry, StoreStats } from '../services/local-store/types'
import { EMPTY_STATS } from '../services/local-store/types'
import { type ClientStatusInfo, RemoteCallError, RemoteClient, type SavedHostLink } from '../services/remote-client/client'
import { lastLink, loadLinks, markLastLink, removeLink, saveLink } from '../services/remote-client/links'

export type RemoteThread = {
  id: string
  projectId: string
  projectPath?: string
  title: string
  status: string
  createdAt?: number
  updatedAt: number
  lastRunId?: string
  /** 当前活跃 run 的开始时间（电脑时钟）；没有活跃 run 时为 null。 */
  activeRunStartedAt?: number | null
  runCount?: number
  changeCount?: number
  modelName?: string
  archivedAt?: number | null
  pendingApprovalCount?: number
  /** 该会话排队中的条数：会话卡片的「有排队消息」图标靠它，0/缺省不显示。 */
  queuedCount?: number
  /** 电脑窗口里待发送的条数（还没进主进程队列）：与 queuedCount 一起计入图标，但手机不能操作。 */
  pendingSendCount?: number
  /** 该会话累计估算花费（电脑端算好下发）：按币种分开，缺省 = 电脑上没配那个币种的价。 */
  spend?: { CNY?: number; USD?: number }
}

export type RemoteProject = {
  id: string
  name: string
  path: string
  color?: string
  lastOpened?: number
  pinned?: boolean
  folderId?: string | null
  tagIds?: string[]
  type?: string
  customType?: string
  packageManager?: string
}

export type RemoteProjectFolder = { id: string; name: string; color?: string }

export type RemoteProjectTag = { id: string; name: string; color?: string }

/** 电脑上的可下发模型：不含任何凭据，选中后只回传 id。 */
export type RemoteModel = {
  id: string
  name: string
  protocol?: string
  model?: string
  contextWindow?: number
  supportsVision?: boolean
  enabled?: boolean
}

/** 发送队列项（只读元信息）：`title` 是电脑端用这条 prompt 生成的一行标题，缺省时会话标题兼容。 */
export type QueueItem = {
  runId: string
  threadId?: string | null
  createdAt?: number | null
  title?: string | null
  queuePosition?: number | null
  /**
   * 原始 prompt：「立即发送」靠它走已有的 `agent.steer`（与桌面输入卡里的同一个动作）。
   * 电脑端因长度/帧预算裁掉时不给，这一条也就不会出现「立即发送」入口。
   */
  prompt?: string | null
}

export type ApprovalContextView = {
  projectId?: string
  runId?: string
  threadId?: string
  fileOperation?: 'write' | 'delete'
  permanent?: boolean
  /** 这条审批由子 Agent 发起时带上下发；手机只用来标注来源。 */
  subagent?: { callId: string; goal: string; depth: number }
}

export type ApprovalView = {
  id: string
  kind: string
  command: string
  cwd: string
  createdAt: number
  danger?: boolean
  context?: ApprovalContextView
  questions?: Array<{ question: string; options: string[]; multiple?: boolean }>
  timeoutSec?: number
  shell?: string
}

export type ToolView = {
  name: string
  status: string
  summary?: string
  target?: string
  detail?: string
  durationMs?: number
  errorCode?: string
  /** `update_plan` 的结构化计划快照：手机上据此渲染输入框上方的计划 chip 与清单。 */
  plan?: Array<{ content: string; status: 'pending' | 'in_progress' | 'done' }>
  /** 子 Agent 工具（run_subagent）的轨迹元信息：只用于展示，正文靠独立只读接口拉。 */
  subagent?: {
    callId: string
    goal: string
    depth: number
    steps: number
    currentTool?: string
    status: 'running' | 'success' | 'failed' | 'cancelled' | 'stalled' | 'timeout'
    transcriptPath?: string
  }
}

/** 子 Agent 轨迹（只读回看）：与电脑端同一个落盘文件，手机不缓存正文以外的数据。 */
export type SubagentTrace = {
  callId: string
  goal: string
  depth: number
  model: string
  status: string
  startedAt: number
  endedAt?: number
  messages: Array<{ id: string; role: string; content: string; toolName?: string }>
}

/** Git 只读视图：分支 + 变更文件，任何写操作都不在手机上提供。 */
export type GitStatusView = {
  projectId: string
  isRepository: boolean
  repoRoot?: string
  branch: string
  upstream?: string | null
  ahead: number
  behind: number
  detached: boolean
  hasConflicts: boolean
  changedFileCount: number
  changedFiles: Array<{ path: string; scope: string; kind: string }>
  truncated: boolean
  error?: string
}

/** 运行任务只读视图。 */
export type RunTaskView = {
  taskId: string
  name?: string
  state: string
  urls?: string[]
  error?: string
  warning?: string
  startedAt?: number
}

export type ChatMessage = {
  id: string
  runId: string
  role: string
  content: string
  reasoning: string | null
  tool: ToolView | null
  createdAt: number
}

/** CLI Agent（用户自己账号、直连官网）会话与消息：来自电脑端 transcript 只读接口。 */
export type CliSessionView = {
  sessionId: string
  agentKind: string
  projectId?: string
  cwd?: string
  title: string
  firstAt: number
  lastActivityAt: number
  messageCount: number
  isCurrent?: boolean
}
export type CliMessageView = {
  id: string
  role: string
  content: string
  at: number
  reasoning?: string
  tool?: { callId: string; name: string; status: string; detail?: string; result?: string }
  sessionId: string
  projectId?: string
  cwd?: string
}

/**
 * 一段流式增量（打字过程）。`runId` 是归属信息：手机上可能同时在跑多个会话，
 * 渲染侧必须据此只显示当前会话的增量，否则别的会话的打字内容会串进当前窗口。
 */
export type StreamDelta = {
  runId: string
  content: string
  reasoning?: string
}

export type PairingView = {
  requestId: string
  code: string
  deviceName: string
  expiresAt: number
}

type ResolvedApproval = { id: string; approved: boolean; at: number }

/** `system.getStatus` 的只读快照：手机上用来回答“电脑那边到底在跑什么”。 */
export type HostStatusView = {
  hostId: string
  hostName: string
  platform: string
  appVersion?: string
  uptimeSec: number
  activeSessions: number
  runningRuns: number
  serverTime: number
  /** 手机本地收到这条快照的时间，用来算与电脑的时钟差。 */
  receivedAt: number
}

type AppState = {
  initialized: boolean
  status: ClientStatusInfo
  link: SavedHostLink | null
  links: SavedHostLink[]
  hostName: string
  scopes: string[]
  pairing: PairingView | null
  threads: RemoteThread[]
  projects: RemoteProject[]
  /** 项目文件夹/标签目录：与桌面首页左侧分类导航同源，离线时回放缓存。 */
  projectFolders: RemoteProjectFolder[]
  projectTags: RemoteProjectTag[]
  /** project.list 至少完成过一次（成功或失败）；用来区分「还在拉取」和「真的没有项目」。 */
  projectsLoaded: boolean
  /** 电脑上的模型清单；`selectedModelId` 为空表示跟随电脑默认模型。 */
  models: RemoteModel[]
  modelsLoaded: boolean
  activeModelId: string
  selectedModelId: string
  /** 按项目缓存的发送队列（只读榜单，点开队列面板时刷新）。 */
  queueByProject: Record<string, QueueItem[]>
  /** 电脑侧系统状态快照：`system.getStatus`，离线时保留上一份。 */
  hostStatus: HostStatusView | null
  /** 正在压缩上下文的会话：threadId → 最新进度文本（事件流驱动，完成即清）。 */
  compressByThread: Record<string, string>
  /** 项目级只读视图：Git 状态与运行任务状态，按需拉取。 */
  gitByProject: Record<string, GitStatusView>
  tasksByProject: Record<string, { tasks: RunTaskView[]; running: boolean; loadedAt: number }>
  /** 任务日志尾部：key = `${projectId}\u0000${taskId}`。 */
  taskOutputByKey: Record<string, { content: string; truncated: boolean }>
  /** 子 Agent 轨迹缓存：按 transcriptPath，命中就不再拉。 */
  subagentTraces: Record<string, SubagentTrace | { unsupportedReason: string }>
  /** CLI Agent 会话列表与消息缓存（手机只读，权威在电脑）。 */
  cliSessions: CliSessionView[]
  cliMessagesBySession: Record<string, CliMessageView[]>
  /** CLI 正文分页游标与状态：cursorAt 是当前最早一条的 at，用作取更早一页的 before。 */
  cliHistoryState: Record<string, { cursorAt?: number; hasMore: boolean; loading: boolean }>
  cliLoaded: boolean
  /** 最近查看的文件（本机记录，跨项目合并）：项目页与项目弹窗都直接读它。 */
  recentFiles: RecentFileEntry[]
  approvals: ApprovalView[]
  resolvedApprovals: ResolvedApproval[]
  messagesByThread: Record<string, ChatMessage[]>
  deltas: Record<string, StreamDelta>
  runThread: Record<string, string>
  activeRunByThread: Record<string, string>
  /** 手机上亲眼看到的一轮 run 的计时基准（见 format.runElapsedMs）；终态即清掉。 */
  runAnchors: Record<string, RunAnchor>
  lastSeq: number
  syncBusy: boolean
  notice: string
  stats: StoreStats
  cacheBusy: boolean
  actions: {
    init: () => Promise<void>
    pairWithPayload: (raw: string) => Promise<SavedHostLink>
    scanPairingCode: () => Promise<string>
    connect: (link: SavedHostLink) => Promise<void>
    connectLast: () => Promise<void>
    disconnect: () => void
    forgetLink: (link: SavedHostLink) => void
    refreshAll: () => Promise<void>
    /** 下拉同步；返回 false 表示没连上电脑、什么都没拉。 */
    syncNow: () => Promise<boolean>
    openThread: (projectId: string, threadId: string) => Promise<void>
    /** 按需拉取会话正文；离线或失败时写 notice 并返回 false。 */
    pullThread: (projectId: string, threadId: string) => Promise<boolean>
    /** 恢复归档会话；成功后该会话回到可用/可拉取分组。 */
    restoreThread: (projectId: string, threadId: string) => Promise<boolean>
    /** 已缓存正文的会话 id；本地缓存不可用时返回 null（调用方退回按配对时间判断）。 */
    listCachedThreadIds: () => Promise<string[] | null>
    /** 记一条「最近查看」：文件页打开预览时写，项目页据此回看与删除。 */
    recordRecentFile: (projectId: string, path: string) => Promise<void>
    /** 删掉一条「最近查看」：只删浏览痕迹，不动文件内容缓存。 */
    removeRecentFile: (projectId: string, path: string) => Promise<void>
    /** 拉电脑上的模型清单（含默认模型），失败静默保留旧值。 */
    loadModels: () => Promise<void>
    /** 选模型：空字符串 = 跟随电脑默认。 */
    selectModel: (modelId: string) => void
    /** 重命名会话标题；成功返回 true。 */
    renameThread: (projectId: string, threadId: string, title: string) => Promise<boolean>
    /** 拉某个项目的发送队列。 */
    loadQueue: (projectId: string) => Promise<void>
    /** 撤回排队项 / 提前排队项；完成后重拉队列。 */
    removeQueueItem: (projectId: string, runId: string) => Promise<boolean>
    promoteQueueItem: (projectId: string, runId: string) => Promise<boolean>
    /** 立即发送排队项：插进同会话正在跑的那一轮（agent.steer）再撤回排队项，与桌面同一个动作。 */
    sendQueuedNow: (projectId: string, runId: string) => Promise<boolean>
    /** 拉电脑侧系统状态（主机名 / 版本 / 运行中 run 数 / 活跃连接）。 */
    loadHostStatus: () => Promise<void>
    /** 拉项目 Git 只读视图。 */
    loadGitStatus: (projectId: string) => Promise<void>
    /** 拉项目运行任务只读状态。 */
    loadTasksStatus: (projectId: string) => Promise<void>
    /** 拉单个任务的日志尾部（默认 8K）。 */
    loadTaskOutput: (projectId: string, taskId: string) => Promise<void>
    /** 拉子 Agent 轨迹（只读）；已拿过就复用缓存。 */
    loadSubagentTrace: (path: string) => Promise<void>
    /** 拉 CLI Agent 会话列表（可选按项目过滤）。 */
    loadCliSessions: (projectId?: string) => Promise<void>
    /** 首次打开 CLI 会话：回放本地缓存 + 拉最近一页。 */
    loadCliSessionHistory: (sessionId: string) => Promise<void>
    /** 上滑加载更早一页；返回是否真的有新增（用于保持滚动位置）。 */
    loadCliSessionHistoryPage: (sessionId: string) => Promise<boolean>
    /** 订阅会话正文增量；订阅成功后立刻拉一次历史。返回是否连上电脑。 */
    subscribeCliSession: (sessionId: string) => Promise<boolean>
    /** 离开会话页时退订；传空/undefined 清空该连接的全部 CLI 订阅。 */
    unsubscribeCliSession: (sessionId?: string) => Promise<void>
    sendPrompt: (projectId: string, threadId: string | null, prompt: string, options?: { queued?: boolean }) => Promise<string | null>
    steer: (projectId: string, runId: string, prompt: string) => Promise<boolean>
    cancelRun: (projectId: string, runId: string) => Promise<boolean>
    respondApproval: (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => Promise<boolean>
    acknowledgePairing: () => void
    clearNotice: () => void
    clearThreadCache: (projectId: string, threadId: string) => Promise<void>
    clearAllCache: () => Promise<void>
    refreshStats: () => Promise<void>
    compactCache: () => Promise<void>
  }
}

const client = new RemoteClient()
let store: LocalStore | null = null
let initPromise: Promise<void> | null = null
let eventUnsubscribe: (() => void) | null = null
let statusUnsubscribe: (() => void) | null = null
/** 定时清理本地 CLI 缓存：只启动一次，App 生命周期内常驻。 */
let cliCleanupTimer: ReturnType<typeof setInterval> | null = null
/** 当前订阅的 CLI 会话：断线重连后要重新订阅，服务端按连接记账不会跨连接保留。 */
let activeCliSessionId: string | null = null

function cleanupCliCache(): void {
  const cutoff = Date.now() - CLI_RETENTION_MS
  void store?.clearCliMessagesBefore(cutoff).catch(() => undefined)
}

/** 会话目录超过单帧上限，按 (updatedAt, id) 游标逐页取元信息；正文仍由 openThread 按需拉。 */
const THREADS_PAGE_SIZE = 100
const THREADS_MAX_PAGES = 20

/** CLI 会话正文分页：单页控制在帧预算内，只回看最近 7 天。 */
const CLI_PAGE_SIZE = 60
const CLI_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** 本地 CLI 缓存定时清理周期（6 小时）。 */
const CLI_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000

type ThreadsPage = {
  complete: boolean
  threads: RemoteThread[]
  nextCursor?: { updatedAt: number; id: string } | null
}

async function fetchAllThreadPages(): Promise<RemoteThread[]> {
  const threads: RemoteThread[] = []
  let cursor: { updatedAt: number; id: string } | null = null
  let limit = THREADS_PAGE_SIZE
  for (let page = 0; page < THREADS_MAX_PAGES; page += 1) {
    let result: ThreadsPage
    try {
      result = (await client.request('agent.threads.list', { limit, ...(cursor ? { cursor } : {}) })) as ThreadsPage
    } catch (error) {
      // 单页仍超出帧上限时缩小页大小重试同一游标，不能整轮刷新失败。
      if (error instanceof RemoteCallError && error.code === 'PAYLOAD_TOO_LARGE' && limit > 10) {
        limit = Math.max(10, Math.floor(limit / 2))
        page -= 1
        continue
      }
      throw error
    }
    threads.push(...(result.threads ?? []))
    if (result.complete || !result.nextCursor) return threads
    cursor = result.nextCursor
  }
  return threads
}

// ── CLI 会话消息：分页 + 本地缓存 ────────────────────────────
function cliToCached(message: CliMessageView): CachedCliMessage {
  return {
    id: message.id,
    sessionId: message.sessionId,
    role: message.role,
    content: message.content,
    at: message.at,
    reasoning: message.reasoning ?? null,
    toolJson: message.tool ? JSON.stringify(message.tool) : null,
  }
}

function cachedToCli(message: CachedCliMessage): CliMessageView {
  let tool: CliMessageView['tool']
  if (message.toolJson) {
    try {
      tool = JSON.parse(message.toolJson) as CliMessageView['tool']
    } catch {
      tool = undefined
    }
  }
  return {
    id: message.id,
    sessionId: message.sessionId,
    role: message.role,
    content: message.content,
    at: message.at,
    reasoning: message.reasoning ?? undefined,
    tool,
  }
}

/** 按 id 去重、按时间升序；分页追加时把更早的消息并到前面。 */
function mergeCliMessages(...groups: CliMessageView[][]): CliMessageView[] {
  const byId = new Map<string, CliMessageView>()
  for (const group of groups) {
    for (const message of group) byId.set(message.id, message)
  }
  return [...byId.values()].sort((a, b) => a.at - b.at)
}

/** 7 天兜底：服务端已过滤，这里再挡一道（含本地缓存回放）。 */
function withinCliRetention(message: CliMessageView, now: number): boolean {
  return message.at >= now - CLI_RETENTION_MS
}

/** 远端下发的 CLI 消息 → 视图模型（字段收口到一处）。 */
function normalizeCliMessage(m: CliMessageView, sessionId: string): CliMessageView {
  return {
    id: String(m.id ?? ''),
    role: String(m.role ?? ''),
    content: String(m.content ?? ''),
    at: Number(m.at ?? 0),
    reasoning: m.reasoning ? String(m.reasoning) : undefined,
    tool: m.tool
      ? {
          callId: String(m.tool.callId ?? ''),
          name: String(m.tool.name ?? ''),
          status: String(m.tool.status ?? ''),
          detail: m.tool.detail ? String(m.tool.detail) : undefined,
          result: m.tool.result ? String(m.tool.result) : undefined,
        }
      : undefined,
    sessionId: String(m.sessionId ?? sessionId),
    projectId: m.projectId ? String(m.projectId) : undefined,
    cwd: m.cwd ? String(m.cwd) : undefined,
  }
}

/**
 * 「需要连接电脑」类提示只在离线时才有意义：已经连上了还说这句话是自相矛盾的。
 * 每个断线周期内同一条只提醒一次，重新连上后清空，下次断线再提醒一次。
 */
const shownConnectHints = new Set<string>()

/** 手机选过的模型记在本机：换页面、重启 App 都保持同一个选择。 */
const MODEL_CHOICE_KEY = 'wb-model-choice'

function loadModelChoice(): string {
  try {
    return window.localStorage.getItem(MODEL_CHOICE_KEY) ?? ''
  } catch {
    return ''
  }
}

function saveModelChoice(modelId: string): void {
  try {
    if (modelId) window.localStorage.setItem(MODEL_CHOICE_KEY, modelId)
    else window.localStorage.removeItem(MODEL_CHOICE_KEY)
  } catch {
    // localStorage 不可用时只是不记忆选择，不影响发送。
  }
}

function notifyConnectHint(set: (partial: Partial<AppState>) => void, get: () => AppState, code: string): void {
  if (get().status.status === 'ready' || shownConnectHints.has(code)) return
  shownConnectHints.add(code)
  set({ notice: code })
}

export const useAppStore = create<AppState>()((set, get) => {
  const applyEvent = (event: RemoteEvent) => applyRemoteEvent(event, set, get)

  const ensureSubscriptions = () => {
    if (!eventUnsubscribe) eventUnsubscribe = client.onEvent(applyEvent)
    if (!statusUnsubscribe) {
      statusUnsubscribe = client.onStatus((info) => {
        // scopes 随每次认证响应下发；重启或重连不会再有 pairing.approved 事件。
        if (info.status === 'ready') {
          // 连上就重置离线提醒额度，并收掉可能还停在屏上的离线提示。
          shownConnectHints.clear()
          set({ status: info, scopes: client.scopes, ...(get().notice === 'OFFLINE_PULL' ? { notice: '' } : {}) })
        } else {
          set({ status: info })
        }
        if (info.status === 'ready') {
          void recoverAfterReady(set, get)
            .catch(() => undefined)
            .then(() => get().actions.refreshAll())
            .then(() => {
              // 重连是另一条连接：服务端按连接记账，正在看的 CLI 会话必须重新订阅。
              if (activeCliSessionId) void get().actions.subscribeCliSession(activeCliSessionId)
            })
        }
      })
    }
  }

  const connectInternal = async (link: SavedHostLink) => {
    ensureSubscriptions()
    const previous = get().link
    const switchingHost = previous !== null && (previous.hostId !== link.hostId || previous.deviceId !== link.deviceId)
    // 换电脑时清掉旧主机的项目，避免加载期间显示上一台电脑的胶囊。
    set({ link, notice: '', ...(switchingHost ? { projects: [], projectFolders: [], projectTags: [], projectsLoaded: false } : {}) })
    await client.connect(link)
    markLastLink(link)
    // 连上之后再准备通知渠道与权限（未配对时弹权限框没意义）。
    void prepareNotifications()
  }

  return {
    initialized: false,
    status: { status: 'disconnected' },
    link: null,
    links: [],
    hostName: '',
    scopes: [],
    pairing: null,
    threads: [],
    projects: [],
    projectFolders: [],
    projectTags: [],
    projectsLoaded: false,
    models: [],
    modelsLoaded: false,
    activeModelId: '',
    selectedModelId: loadModelChoice(),
    queueByProject: {},
    hostStatus: null,
    compressByThread: {},
    gitByProject: {},
    tasksByProject: {},
    taskOutputByKey: {},
    subagentTraces: {},
    cliSessions: [],
    cliMessagesBySession: {},
    cliHistoryState: {},
    cliLoaded: false,
    recentFiles: [],
    approvals: [],
    resolvedApprovals: [],
    messagesByThread: {},
    deltas: {},
    runThread: {},
    activeRunByThread: {},
    runAnchors: {},
    lastSeq: 0,
    syncBusy: false,
    notice: '',
    stats: EMPTY_STATS,
    cacheBusy: false,
    actions: {
      init: async () => {
        if (get().initialized) return
        if (initPromise) return initPromise
        // StrictMode 会双调 effect：共享同一个 Promise，避免重复建连接。
        initPromise = (async () => {
          try {
            store = await createLocalStore()
          } catch {
            // 本地缓存不可用时仍然允许在线使用；只是离线查看与同步游标失效。
            store = null
          }
          ensureSubscriptions()
          // 本地 CLI 缓存只留最近 7 天：启动时清一次，并每 6 小时清一次。
          cleanupCliCache()
          if (!cliCleanupTimer) cliCleanupTimer = setInterval(cleanupCliCache, CLI_CLEANUP_INTERVAL_MS)
          const links = loadLinks()
          const saved = lastLink(links)
          set({ initialized: true, links, link: saved, stats: store ? await store.stats() : EMPTY_STATS })
          const cachedThreads = store ? await store.listThreads() : []
          if (cachedThreads.length > 0) {
            set({ threads: cachedThreads.map(cachedThreadToRemote) })
          }
          // 项目同样先回放缓存，认证通过前就能看到上次的项目列表。
          const cachedProjects = store ? await store.listProjects().catch(() => []) : []
          const cachedCatalogs = store ? await store.getProjectCatalogs().catch(() => null) : null
          if (cachedCatalogs) {
            set({
              projectFolders: (cachedCatalogs.folders ?? []).map((folder) => ({ id: folder.id, name: folder.name, color: folder.color ?? undefined })),
              projectTags: (cachedCatalogs.tags ?? []).map((tag) => ({ id: tag.id, name: tag.name, color: tag.color ?? undefined })),
            })
          }
          if (cachedProjects.length > 0) {
            set({ projects: cachedProjects.map(cachedProjectToRemote), projectsLoaded: true })
          }
          // 最近查看同样是本机痕迹：连上电脑前就能先看到上次看过哪些文件。
          const cachedRecent = store ? await store.listRecentFiles().catch(() => []) : []
          if (cachedRecent.length > 0) set({ recentFiles: cachedRecent })
          if (saved) {
            void connectInternal(saved).catch((error) => {
              set({ status: { status: 'error', errorCode: (error as { code?: string }).code, message: error instanceof Error ? error.message : String(error) } })
            })
          }
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return
            client.wake()
          })
        })()
        return initPromise
      },

      pairWithPayload: async (raw: string) => {
        const payload: PairingPayload | null = parsePairingPayload(raw)
        if (!payload) throw new Error('invalid_pairing_payload')
        if (payload.exp <= Date.now()) throw new Error('pairing_payload_expired')
        ensureSubscriptions()
        try {
          const existingDeviceId = get().link?.deviceId
          const link = await client.pair(payload, existingDeviceId)
          const links = saveLink(link)
          markLastLink(link)
          set({ link, links, pairing: null, hostName: link.hostId.slice(0, 8), status: { status: 'ready' } })
          await get().actions.refreshAll()
          return link
        } catch (error) {
          set({
            status: {
              status: 'error',
              errorCode: (error as { code?: string }).code,
              message: error instanceof Error ? error.message : String(error),
            },
          })
          throw error
        }
      },

      scanPairingCode: async () => {
        return await client.scanPairingQr()
      },

      connect: async (link: SavedHostLink) => {
        try {
          await connectInternal(link)
        } catch (error) {
          set({ status: { status: 'error', errorCode: (error as { code?: string }).code, message: error instanceof Error ? error.message : String(error) } })
          throw error
        }
      },

      connectLast: async () => {
        const link = get().link ?? lastLink(loadLinks())
        if (!link) return
        await get().actions.connect(link)
      },

      disconnect: () => {
        client.disconnect()
        set({ status: { status: 'disconnected' } })
      },

      forgetLink: (link: SavedHostLink) => {
        const links = removeLink(link)
        const stillSame = link.hostId === get().link?.hostId && link.deviceId === get().link?.deviceId
        if (stillSame) client.disconnect()
        set({ links, link: stillSame ? null : get().link })
      },

      refreshAll: async () => {
        if (get().status.status !== 'ready') return
        set({ syncBusy: true })
        try {
          // 四个请求互相独立：其中一个慢或失败不能连累其它，否则列表会一直空着。
          const [projectsResult, threadsResult, approvalsResult, modelsResult] = await Promise.allSettled([
            client.request('project.list', {}) as Promise<{ projects: RemoteProject[]; folders?: RemoteProjectFolder[]; tags?: RemoteProjectTag[] }>,
            fetchAllThreadPages(),
            client.request('approval.list', {}) as Promise<{ requests: ApprovalView[] }>,
            client.request('agent.models.list', {}) as Promise<{ models: RemoteModel[]; activeModelId?: string | null }>,
          ])
          const patch: Partial<AppState> = { projectsLoaded: true }
          if (projectsResult.status === 'fulfilled') {
            patch.projects = projectsResult.value.projects ?? []
            patch.projectFolders = projectsResult.value.folders ?? []
            patch.projectTags = projectsResult.value.tags ?? []
          }
          if (threadsResult.status === 'fulfilled') patch.threads = sortThreads(threadsResult.value)
          if (approvalsResult.status === 'fulfilled') patch.approvals = sortApprovals(approvalsResult.value.requests ?? [])
          if (modelsResult.status === 'fulfilled') {
            patch.models = modelsResult.value.models ?? []
            patch.activeModelId = modelsResult.value.activeModelId ?? ''
            patch.modelsLoaded = true
          }
          set(patch)
          if (store && projectsResult.status === 'fulfilled') {
            const now = Date.now()
            // updatedAt 递减保存原顺序：listProjects 按它倒序取回，顺序与电脑上一致。
            await store.replaceProjects((projectsResult.value.projects ?? []).map((project, index) => remoteProjectToCached(project, now - index))).catch(() => undefined)
            await store.setProjectCatalogs({ folders: projectsResult.value.folders ?? [], tags: projectsResult.value.tags ?? [] }).catch(() => undefined)
          }
          if (store && threadsResult.status === 'fulfilled') await store.upsertThreads(threadsResult.value.map(remoteThreadToCached))
          for (const result of [projectsResult, threadsResult, approvalsResult]) {
            if (result.status === 'rejected' && result.reason instanceof RemoteCallError && result.reason.code === 'PERMISSION_DENIED') {
              set({ notice: 'PERMISSION_DENIED' })
              break
            }
          }
        } finally {
          set({ syncBusy: false })
        }
      },

      /**
       * 下拉同步：连着就把快照重拉一遍，没连着当面说清楚。
       * 直接调 refreshAll 时离线是静默返回的——用户拉了一把却什么都没发生，
       * 只会更怀疑「到底同步没同步」；所以这里补一条离线提示，并返回同步是否真的发生。
       */
      syncNow: async () => {
        if (get().status.status !== 'ready') {
          notifyConnectHint(set, get, 'OFFLINE_REFRESH')
          return false
        }
        await get().actions.refreshAll()
        return true
      },

      openThread: async (projectId: string, threadId: string) => {
        // 先回放本地缓存：离线冷启动也能看到已同步的正文；联网时后续请求再按 id 合并。
        if (store && (get().messagesByThread[threadId]?.length ?? 0) === 0) {
          const cached = await store.listMessages(threadId).catch(() => [])
          if (cached.length > 0) mergeMessages(set, get, threadId, cached.map(cachedMessageToChat))
        }
        if (get().status.status !== 'ready') return
        const history = (await client.request('agent.threads.history', { projectId, threadId, messageLimit: 200 })) as {
          truncated: boolean
          runs: Array<{ summary: { id: string; projectId: string }; messages: MessageWire[]; journal?: unknown[] }>
        }
        const messages: ChatMessage[] = []
        for (const run of history.runs) {
          for (const message of run.messages) messages.push(toChatMessage(message, run.summary.id))
        }
        mergeMessages(set, get, threadId, messages)
        // 队列是项目级事实：进入会话就顺手拉一次，手机上的「队列 N」入口才有内容可显示。
        void get().actions.loadQueue(projectId)
        if (store) {
          await store.upsertMessages(messages.map((message) => toCachedMessage(message, projectId, threadId)))
          const streamId = client.streamId
          for (const run of history.runs) {
            await store.setSyncState({
              runId: run.summary.id,
              streamId,
              watermarkSeq: get().lastSeq,
              lastMessageId: messages[messages.length - 1]?.id ?? null,
              syncedAt: Date.now(),
            })
          }
        }
        // 历史被截断只发生在已连接时，再弹「更早的消息需连接电脑查看」是自相矛盾的，这里不再提醒。
      },

      pullThread: async (projectId: string, threadId: string) => {
        if (get().status.status !== 'ready') {
          // 离线时每次点开都弹一次太吵；每个断线周期提醒一次就够。
          notifyConnectHint(set, get, 'OFFLINE_PULL')
          return false
        }
        try {
          await get().actions.openThread(projectId, threadId)
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'PULL_FAILED' })
          return false
        }
      },

      restoreThread: async (projectId: string, threadId: string) => {
        try {
          await client.request('agent.threads.archive', { projectId, threadId, archived: false })
          const threads = get().threads.map((thread) => (thread.projectId === projectId && thread.id === threadId ? { ...thread, archivedAt: null } : thread))
          set({ threads })
          if (store) {
            const restored = threads.find((thread) => thread.projectId === projectId && thread.id === threadId)
            if (restored) await store.upsertThreads([remoteThreadToCached(restored)]).catch(() => undefined)
          }
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'RESTORE_FAILED' })
          return false
        }
      },

      listCachedThreadIds: async () => {
        if (!store) return null
        return await store.listCachedThreadIds().catch(() => null)
      },

      recordRecentFile: async (projectId, path) => {
        if (!store) return
        const next = await store.recordRecentFile({ projectId, path, viewedAt: Date.now() }).catch(() => null)
        if (next) set({ recentFiles: next })
      },

      removeRecentFile: async (projectId, path) => {
        if (!store) return
        const next = await store.removeRecentFile(projectId, path).catch(() => null)
        if (next) set({ recentFiles: next })
      },

      loadModels: async () => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('agent.models.list', {})) as { models: RemoteModel[]; activeModelId?: string | null }
          set({ models: result.models ?? [], activeModelId: result.activeModelId ?? '', modelsLoaded: true })
        } catch {
          // 拉不到就继续用「电脑默认」发，不阻断发送。
        }
      },

      selectModel: (modelId: string) => {
        saveModelChoice(modelId)
        set({ selectedModelId: modelId })
      },

      renameThread: async (projectId: string, threadId: string, title: string) => {
        const nextTitle = title.trim()
        if (!nextTitle) return false
        if (get().status.status !== 'ready') {
          notifyConnectHint(set, get, 'OFFLINE_RENAME')
          return false
        }
        try {
          await client.request('agent.threads.rename', { projectId, threadId, title: nextTitle })
          // 电脑端的 thread-renamed 事件也会回来，这里先乐观更新，避免标题闪一下旧值。
          const threads = get().threads.map((thread) => (thread.projectId === projectId && thread.id === threadId ? { ...thread, title: nextTitle } : thread))
          set({ threads })
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'RENAME_FAILED' })
          return false
        }
      },

      loadQueue: async (projectId: string) => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('agent.queue.list', { projectId })) as { projectId: string; items: QueueItem[] }
          const items = result.items ?? []
          // 顺手把排队条数写回会话目录：会话卡片上的排队图标不必等下一次整表同步才出现。
          set((state) => ({
            queueByProject: { ...state.queueByProject, [projectId]: items },
            threads: applyQueueCountsToThreads(state.threads, projectId, items),
          }))
        } catch {
          // 队列只是辅助信息，拿不到不弹错。
        }
      },

      removeQueueItem: async (projectId: string, runId: string) => {
        try {
          await client.request('agent.queue.remove', { projectId, runId })
          await get().actions.loadQueue(projectId)
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'QUEUE_ACTION_FAILED' })
          await get().actions.loadQueue(projectId)
          return false
        }
      },

      promoteQueueItem: async (projectId: string, runId: string) => {
        try {
          await client.request('agent.queue.promote', { projectId, runId })
          await get().actions.loadQueue(projectId)
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'QUEUE_ACTION_FAILED' })
          await get().actions.loadQueue(projectId)
          return false
        }
      },

      sendQueuedNow: async (projectId: string, runId: string) => {
        const item = (get().queueByProject[projectId] ?? []).find((entry) => entry.runId === runId)
        const prompt = item?.prompt?.trim() ?? ''
        // 正文没下发（太长 / 帧预算）就拿不到能插话的内容：留在队列里按原顺序跑，不谎报成功。
        if (!prompt) {
          set({ notice: 'QUEUE_SEND_NOW_UNAVAILABLE' })
          return false
        }
        // 一步动作要跑两条通道（插话用 agent:send、撤回用 agent:cancel）。缺任何一个就先拒，
        // 否则会出现「插进去了但撤不回排队项」——本轮结束后同一条再跑一次。
        const scopes = get().scopes
        if (!scopes.includes('agent:send') || !scopes.includes('agent:cancel')) {
          set({ notice: 'PERMISSION_DENIED' })
          return false
        }
        const threadId = item?.threadId ?? get().runThread[runId]
        const activeRunId = threadId ? get().activeRunByThread[threadId] : undefined
        if (!activeRunId) {
          set({ notice: 'QUEUE_SEND_NOW_NO_RUN' })
          return false
        }
        try {
          // 与桌面「立即发送」同一个动作：先插进当前这一轮（agent.steer），受理后再把排队的这条撤回。
          // 顺序不能反：先撤回再插话，一旦插话被拒（本轮正在收尾）这条消息就丢了。
          const steered = (await client.request('agent.steer', { projectId, runId: activeRunId, prompt })) as { ok?: boolean }
          if (!steered?.ok) {
            set({ notice: 'QUEUE_SEND_NOW_REJECTED' })
            return false
          }
          await client.request('agent.queue.remove', { projectId, runId })
          await get().actions.loadQueue(projectId)
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'QUEUE_ACTION_FAILED' })
          await get().actions.loadQueue(projectId)
          return false
        }
      },

      loadHostStatus: async () => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('system.getStatus', {})) as Omit<HostStatusView, 'receivedAt'>
          set({ hostStatus: { ...result, receivedAt: Date.now() } })
        } catch {
          // 状态只是辅助信息，拿不到就保留上一份。
        }
      },

      loadGitStatus: async (projectId: string) => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('project.git.status', { projectId })) as GitStatusView
          set((state) => ({ gitByProject: { ...state.gitByProject, [projectId]: result } }))
        } catch {
          // Git 视图拉不到不影响其它入口，也不弹错。
        }
      },

      loadTasksStatus: async (projectId: string) => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('project.tasks.status', { projectId })) as { tasks: RunTaskView[]; running: boolean }
          set((state) => ({ tasksByProject: { ...state.tasksByProject, [projectId]: { tasks: result.tasks ?? [], running: result.running === true, loadedAt: Date.now() } } }))
        } catch {
          // 同上：只读辅助信息。
        }
      },

      loadTaskOutput: async (projectId: string, taskId: string) => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('project.tasks.output', { projectId, taskId, maxBytes: 8192 })) as { content: string; truncated: boolean }
          const key = `${projectId}\u0000${taskId}`
          set((state) => ({ taskOutputByKey: { ...state.taskOutputByKey, [key]: { content: result.content ?? '', truncated: result.truncated === true } } }))
        } catch {
          // 日志拿不到就保留上次内容。
        }
      },

      loadSubagentTrace: async (path: string) => {
        if (!path || get().subagentTraces[path]) return
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('agent.subagent.transcript', { path })) as {
            transcript?: {
              callId?: string
              goal?: string
              depth?: number
              model?: string
              status?: string
              startedAt?: number
              endedAt?: number
              messages?: Array<{ id?: string; role?: string; content?: string; tool?: { name?: string } }>
            }
            unsupportedReason?: string
          }
          if (!result.transcript) {
            set((state) => ({ subagentTraces: { ...state.subagentTraces, [path]: { unsupportedReason: result.unsupportedReason ?? 'not-found' } } }))
            return
          }
          const raw = result.transcript
          const trace: SubagentTrace = {
            callId: String(raw.callId ?? ''),
            goal: String(raw.goal ?? ''),
            depth: Number(raw.depth ?? 1),
            model: String(raw.model ?? ''),
            status: String(raw.status ?? ''),
            startedAt: Number(raw.startedAt ?? 0),
            ...(typeof raw.endedAt === 'number' ? { endedAt: raw.endedAt } : {}),
            messages: (raw.messages ?? []).map((message, index) => ({
              id: String(message.id ?? `step-${index}`),
              role: String(message.role ?? 'assistant'),
              content: String(message.content ?? ''),
              ...(message.tool?.name ? { toolName: String(message.tool.name) } : {}),
            })),
          }
          set((state) => ({ subagentTraces: { ...state.subagentTraces, [path]: trace } }))
        } catch {
          set((state) => ({ subagentTraces: { ...state.subagentTraces, [path]: { unsupportedReason: 'not-found' } } }))
        }
      },
      loadCliSessions: async (projectId) => {
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('cli.sessions.list', { ...(projectId ? { projectId } : {}), limit: 100 })) as {
            sessions?: CliSessionView[]
          }
          const sessions = (result.sessions ?? []).map((s) => ({
            sessionId: String(s.sessionId ?? ''),
            agentKind: String(s.agentKind ?? ''),
            projectId: s.projectId ? String(s.projectId) : undefined,
            cwd: s.cwd ? String(s.cwd) : undefined,
            title: String(s.title ?? ''),
            firstAt: Number(s.firstAt ?? 0),
            lastActivityAt: Number(s.lastActivityAt ?? 0),
            messageCount: Number(s.messageCount ?? 0),
            isCurrent: Boolean(s.isCurrent),
          }))
          set({ cliSessions: sessions, cliLoaded: true })
        } catch {
          set({ cliLoaded: true })
        }
      },
      loadCliSessionHistory: async (sessionId) => {
        if (!sessionId) return
        // 先回放本地缓存：连不上电脑时也能看到最近看过的正文。
        const cached = store ? await store.listCliMessages(sessionId).catch(() => []) : []
        const now = Date.now()
        const cachedViews = cached.map(cachedToCli).filter((m) => withinCliRetention(m, now))
        set((state) => ({
          // merge 而非覆盖：订阅先于拉取，竞态窗口里先到的 cli.message 不能被缓存回放冲掉。
          cliMessagesBySession: {
            ...state.cliMessagesBySession,
            [sessionId]: mergeCliMessages(cachedViews, state.cliMessagesBySession[sessionId] ?? []),
          },
          cliHistoryState: { ...state.cliHistoryState, [sessionId]: { hasMore: true, loading: false } },
        }))
        if (get().status.status !== 'ready') return
        try {
          const result = (await client.request('cli.session.history', { sessionId, limit: CLI_PAGE_SIZE })) as { messages?: CliMessageView[] }
          const fresh = (result.messages ?? []).map((m) => normalizeCliMessage(m, sessionId)).filter((m) => withinCliRetention(m, now))
          const merged = mergeCliMessages(fresh, cachedViews)
          set((state) => ({
            cliMessagesBySession: { ...state.cliMessagesBySession, [sessionId]: merged },
            cliHistoryState: {
              ...state.cliHistoryState,
              [sessionId]: { cursorAt: merged[0]?.at, hasMore: fresh.length >= CLI_PAGE_SIZE, loading: false },
            },
          }))
          if (store) await store.upsertCliMessages(merged.map(cliToCached)).catch(() => undefined)
        } catch {
          // 保留已回放的缓存，不把列表清空（离线可看）。
          set((state) => ({ cliHistoryState: { ...state.cliHistoryState, [sessionId]: { ...state.cliHistoryState[sessionId], loading: false } } }))
        }
      },

      loadCliSessionHistoryPage: async (sessionId) => {
        if (!sessionId || get().status.status !== 'ready') return false
        const current = get().cliHistoryState[sessionId]
        if (!current || current.loading || !current.hasMore) return false
        set((state) => ({
          cliHistoryState: { ...state.cliHistoryState, [sessionId]: { ...current, loading: true } },
        }))
        try {
          const params: { sessionId: string; limit: number; before?: number } = { sessionId, limit: CLI_PAGE_SIZE }
          if (current.cursorAt !== undefined) params.before = current.cursorAt
          const result = (await client.request('cli.session.history', params)) as { messages?: CliMessageView[] }
          const now = Date.now()
          const older = (result.messages ?? []).map((m) => normalizeCliMessage(m, sessionId)).filter((m) => withinCliRetention(m, now))
          const existing = get().cliMessagesBySession[sessionId] ?? []
          const merged = mergeCliMessages(existing, older)
          const added = merged.length - existing.length
          set((state) => ({
            cliMessagesBySession: { ...state.cliMessagesBySession, [sessionId]: merged },
            cliHistoryState: {
              ...state.cliHistoryState,
              [sessionId]: { cursorAt: merged[0]?.at, hasMore: older.length >= CLI_PAGE_SIZE, loading: false },
            },
          }))
          if (added > 0 && store) await store.upsertCliMessages(older.map(cliToCached)).catch(() => undefined)
          return added > 0
        } catch {
          set((state) => ({ cliHistoryState: { ...state.cliHistoryState, [sessionId]: { ...current, loading: false } } }))
          return false
        }
      },

      subscribeCliSession: async (sessionId) => {
        if (!sessionId || get().status.status !== 'ready') return false
        try {
          const result = (await client.request('cli.session.subscribe', { sessionId })) as { sessionId?: string } | undefined
          // 桌面按 sessionId 反查源文件失败会回 NOT_FOUND，这里不记锚点也不改正文。
          if (!result?.sessionId) return false
          activeCliSessionId = sessionId
          // 先订阅再拉历史：竞态窗口里先到的事件由 mergeCliMessages 按 id 去重，不丢也不重复。
          await get().actions.loadCliSessionHistory(sessionId)
          return true
        } catch {
          return false
        }
      },

      unsubscribeCliSession: async (sessionId) => {
        // 只有退订当前锚点（或显式 all）才清本地记录，避免页面切换时误清另一个会话。
        if (!sessionId || activeCliSessionId === sessionId) activeCliSessionId = null
        if (get().status.status !== 'ready') return
        try {
          await client.request('cli.session.unsubscribe', sessionId ? { sessionId } : { all: true })
        } catch {
          // 退订失败不阻塞切页：连接关闭/网关停止时服务端也会清理订阅。
        }
      },

      sendPrompt: async (projectId: string, threadId: string | null, prompt: string, options?: { queued?: boolean }) => {
        try {
          // 选了模型就带上；没选（或选的已被电脑删掉）就交给电脑端回退到默认模型。
          const modelId = get().selectedModelId
          const params = { projectId, prompt, ...(modelId ? { modelId } : {}) }
          const result = (threadId ? await client.request('agent.send', { ...params, threadId }) : await client.request('agent.create', params)) as { runId?: string; threadId?: string }
          if (!result?.runId || !result.threadId) return null
          // 排队发送不做乐观回显：这一轮还只在电脑端队列里等，先在正文里落一条用户气泡会看起来
          // 像已经发出去了（桌面的排队消息同样只排在输入框上方）。手机改由输入卡上方的排队面板
          // 显示排的是哪几句，等电脑端真正派发时再由 `agent.message` 把这条消息落进正文。
          const queued = options?.queued === true
          if (!queued) {
            const echo: ChatMessage = {
              id: `local-${createUuid()}`,
              runId: result.runId,
              role: 'user',
              content: prompt,
              reasoning: null,
              tool: null,
              createdAt: Date.now(),
            }
            mergeMessages(set, get, result.threadId, [echo])
          }
          const sentAt = Date.now()
          set((state) => ({
            runThread: { ...state.runThread, [result.runId as string]: result.threadId as string },
            // 排队发送时真正在跑的仍是上一轮：活跃 run 与计时基准不能被这条还没开始的 run 顶掉，
            // 否则手机上的「停止」会指向一个排队项，点下去什么也不会停。
            ...(queued
              ? {}
              : {
                  activeRunByThread: { ...state.activeRunByThread, [result.threadId as string]: result.runId as string },
                  // 这一轮是自己在手机上发起的：当场记下开始时间，运行卡片的计时从发送那一刻开始跑，
                  // 不必等主机的下一条状态事件。
                  runAnchors: { ...state.runAnchors, [result.threadId as string]: { runId: result.runId as string, startedAt: sentAt, seenAt: sentAt } },
                }),
          }))
          // 排队的这条已经进了电脑端队列：立刻重拉一次，队列入口当场出现。
          if (queued) void get().actions.loadQueue(projectId)
          return result.threadId
        } catch (error) {
          // 和其他失败分支一样只下发提示码：RemoteCallError 的 message 是电脑端原文（英文居多），
          // 直接上屏就会在中文界面里冒出一句 Not connected.，文案统一由 NoticeBanner 的码表负责。
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'send_failed' })
          return null
        }
      },

      steer: async (projectId: string, runId: string, prompt: string) => {
        try {
          const result = (await client.request('agent.steer', { projectId, runId, prompt })) as { ok: boolean }
          return result.ok
        } catch {
          return false
        }
      },

      cancelRun: async (projectId: string, runId: string) => {
        try {
          await client.request('agent.cancel', { projectId, runId })
          return true
        } catch {
          return false
        }
      },

      respondApproval: async (id, approved, remember, answers, supplement) => {
        try {
          await client.request('approval.respond', { approvalId: id, approved, remember, answers, supplement })
          set((state) => ({
            approvals: state.approvals.filter((item) => item.id !== id),
            resolvedApprovals: [{ id, approved, at: Date.now() }, ...state.resolvedApprovals].slice(0, 50),
          }))
          return true
        } catch (error) {
          // 同上：只下发提示码，不要把电脑端原文直接当文案。
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'approval_failed' })
          return false
        }
      },

      acknowledgePairing: () => set({ pairing: null }),
      clearNotice: () => set({ notice: '' }),

      clearThreadCache: async (projectId, threadId) => {
        if (!store) return
        await store.clearThread(projectId, threadId)
        set((state) => {
          const threads = state.threads.filter((thread) => !(thread.projectId === projectId && thread.id === threadId))
          const messagesByThread = { ...state.messagesByThread }
          delete messagesByThread[threadId]
          return { threads, messagesByThread, stats: state.stats }
        })
        set({ stats: await store.stats() })
      },

      clearAllCache: async () => {
        if (!store) return
        await store.clearAll()
        set({ messagesByThread: {}, threads: [], deltas: {}, runAnchors: {}, projects: [], projectFolders: [], projectTags: [], projectsLoaded: false, recentFiles: [], cliMessagesBySession: {}, cliHistoryState: {}, stats: await store.stats() })
        set({ stats: await store.stats() })
      },

      refreshStats: async () => {
        if (!store) return
        set({ stats: await store.stats() })
      },

      compactCache: async () => {
        if (!store) return
        set({ cacheBusy: true })
        try {
          await store.compact()
          set({ stats: await store.stats() })
        } finally {
          set({ cacheBusy: false })
        }
      },
    },
  }
})

/**
 * 文件浏览页需要直接用连接与本地库（它的缓存与消息缓存完全独立，没必要塞进全局 store）。
 * 两个访问器都只在 `init()` 之后可用；页面渲染总在 init 之后。
 */
export function getRemoteClientInstance(): RemoteClient {
  return client
}

export function getLocalStoreInstance(): LocalStore {
  if (!store) throw new Error('Local store is not ready.')
  return store
}
type MessageWire = {
  id: string
  role: string
  content?: string
  reasoning?: string
  tool?: { name: string; status: string; summary?: string; target?: string; detail?: string; durationMs?: number; errorCode?: string; plan?: ToolView['plan']; subagent?: ToolView['subagent'] }
  at?: number
}

function toChatMessage(message: MessageWire, runId: string): ChatMessage {
  return {
    id: message.id,
    runId,
    role: message.role,
    content: message.content ?? '',
    reasoning: message.reasoning ?? null,
    tool: message.tool
      ? {
          name: message.tool.name,
          status: message.tool.status,
          summary: message.tool.summary,
          target: message.tool.target,
          detail: message.tool.detail,
          durationMs: message.tool.durationMs,
          errorCode: message.tool.errorCode,
          ...(message.tool.plan ? { plan: message.tool.plan } : {}),
          ...(message.tool.subagent ? { subagent: message.tool.subagent } : {}),
        }
      : null,
    createdAt: message.at ?? Date.now(),
  }
}

function cachedMessageToChat(message: CachedMessage): ChatMessage {
  let tool: ToolView | null = null
  if (message.toolJson) {
    try {
      tool = JSON.parse(message.toolJson) as ToolView
    } catch {
      tool = null
    }
  }
  return {
    id: message.id,
    runId: message.runId,
    role: message.role,
    content: message.content,
    reasoning: message.reasoning,
    tool,
    createdAt: message.createdAt,
  }
}

function toCachedMessage(message: ChatMessage, projectId: string, threadId: string): CachedMessage {
  return {
    id: message.id,
    runId: message.runId,
    threadId,
    projectId,
    role: message.role,
    content: message.content,
    reasoning: message.reasoning,
    toolJson: message.tool ? JSON.stringify(message.tool) : null,
    createdAt: message.createdAt,
    updatedAt: Date.now(),
  }
}

function findThreadIdForRun(runId: string): string | null {
  return useAppStore.getState().runThread[runId] ?? null
}

function mergeMessages(set: (partial: Partial<AppState>) => void, get: () => AppState, threadId: string, incoming: ChatMessage[]): void {
  const existing = get().messagesByThread[threadId] ?? []
  const byId = new Map(existing.map((message) => [message.id, message]))
  for (const message of incoming) {
    const resolvedThreadId = threadId || findThreadIdForRun(message.runId) || ''
    byId.set(message.id, { ...message })
    if (resolvedThreadId) {
      setThreadMapping(message.runId, resolvedThreadId)
    }
  }
  const merged = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt)
  set({ messagesByThread: { ...get().messagesByThread, [threadId]: merged } })
}

function setThreadMapping(runId: string, threadId: string): void {
  const state = useAppStore.getState()
  if (state.runThread[runId] === threadId) return
  useAppStore.setState({ runThread: { ...state.runThread, [runId]: threadId } })
}

function cachedProjectToRemote(project: CachedProject): RemoteProject {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    color: project.color ?? undefined,
    lastOpened: project.lastOpened ?? undefined,
    pinned: project.pinned === true,
    folderId: project.folderId ?? null,
    tagIds: project.tagIds ?? [],
    type: project.projectType ?? undefined,
    customType: project.customType ?? undefined,
    packageManager: project.packageManager ?? undefined,
  }
}

function remoteProjectToCached(project: RemoteProject, updatedAt: number): CachedProject {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    color: project.color ?? null,
    updatedAt,
    lastOpened: project.lastOpened ?? null,
    pinned: project.pinned === true,
    folderId: project.folderId ?? null,
    tagIds: project.tagIds ?? [],
    projectType: project.type ?? null,
    customType: project.customType ?? null,
    packageManager: project.packageManager ?? null,
  }
}

function cachedThreadToRemote(thread: CachedThread): RemoteThread {
  return {
    id: thread.threadId,
    projectId: thread.projectId,
    title: thread.title,
    status: thread.status,
    updatedAt: thread.updatedAt,
    archivedAt: thread.archivedAt,
    ...(thread.spend ? { spend: thread.spend } : {}),
  }
}

function remoteThreadToCached(thread: RemoteThread): CachedThread {
  return {
    projectId: thread.projectId,
    threadId: thread.id,
    title: thread.title,
    status: thread.status,
    archivedAt: thread.archivedAt ?? null,
    updatedAt: thread.updatedAt,
    ...(thread.spend ? { spend: thread.spend } : {}),
  }
}

/**
 * 会话目录顺序：最近活跃在前，运行中的会话停在开跑那一刻的位置（基准见 lib/threadOrder）。
 * 状态事件会不停刷新 updatedAt，直接按它排的话并行的会话会一直互相顶位、列表来回切换；
 * 等这一轮结束、状态回到终态，才重新按真实更新时间落位。
 */
function sortThreads(threads: RemoteThread[]): RemoteThread[] {
  return orderThreadsByRecency(threads)
}

function sortApprovals(approvals: ApprovalView[]): ApprovalView[] {
  return [...approvals].sort((a, b) => b.createdAt - a.createdAt)
}

type SnapshotRunEntry = {
  summary: Record<string, unknown>
  messages: MessageWire[]
  watermarkSeq: number
}

type SnapshotPage = {
  streamId: string
  watermarkSeq: number
  complete: boolean
  nextCursor: { projectId: string; threadId: string } | null
  runs: SnapshotRunEntry[]
}

/** 翻页上限：防止服务端游标异常时无限请求；超过即按「部分同步」处理。 */
const MAX_SNAPSHOT_PAGES = 20
const SNAPSHOT_MAX_THREADS = 8
const SNAPSHOT_PER_THREAD = 40

let persistTimer: number | null = null

/** 游标落盘不用每条事件都写：合并 1.5s 内的高频 delta，重启最多多补一小段重放。 */
function scheduleStreamPersist(get: () => AppState): void {
  if (!store || persistTimer !== null) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    const state = get()
    if (!store || state.lastSeq <= 0) return
    void store.setStreamState({ streamId: client.streamId, watermarkSeq: state.lastSeq, updatedAt: Date.now() }).catch(() => undefined)
  }, 1500)
}

/**
 * 连接就绪后的恢复：
 * - 同一 stream 且本地有游标 → 先重放缓冲；missed 才转快照。
 * - 首次连接 / stream 变化（桌面重启）→ 分页快照重建，水位之后的事件再按游标续上。
 */
async function recoverAfterReady(set: (partial: Partial<AppState>) => void, get: () => AppState): Promise<void> {
  const cached = store ? await store.getStreamState().catch(() => null) : null
  if (cached && cached.streamId === client.streamId && cached.watermarkSeq > 0) {
    set({ lastSeq: Math.max(get().lastSeq, cached.watermarkSeq) })
    await replayIfNeeded(set, get)
    return
  }
  try {
    await snapshotRecovery(set, get)
  } catch {
    // 快照失败（缺 transcript 权限、网络抖动）不阻塞刷新：线程与审批仍可正常拉取。
  }
}

async function replayIfNeeded(set: (partial: Partial<AppState>) => void, get: () => AppState): Promise<void> {
  const cursor = get().lastSeq
  if (cursor <= 0) return
  try {
    const result = await client.replayAfter(cursor)
    if (result.missed) {
      set({ notice: 'EVENT_BUFFER_MISSED' })
      await snapshotRecovery(set, get)
      return
    }
    for (const event of result.events) applyRemoteEvent(event, set, get)
    scheduleStreamPersist(get)
  } catch {
    // 重放失败时下一次快照会补齐；不打断连接。
  }
}

/** 分页快照：只 upsert，不删除；水位取第一页，后续页里的新消息按 id 合并。 */
async function snapshotRecovery(set: (partial: Partial<AppState>) => void, get: () => AppState): Promise<void> {
  // 自动同步只覆盖本机配对之后活跃过的会话；更早的会话保留目录，点开时再拉正文。
  const since = get().link?.pairedAt ?? 0
  let cursor: { projectId: string; threadId: string } | null = null
  let watermark: number | null = null
  let pages = 0
  do {
    const page = (await client.request('agent.snapshot', {
      maxThreads: SNAPSHOT_MAX_THREADS,
      perThreadLimit: SNAPSHOT_PER_THREAD,
      ...(since > 0 ? { since } : {}),
      ...(cursor ? { cursor } : {}),
    })) as SnapshotPage
    watermark ??= page.watermarkSeq
    const chatByThread = new Map<string, ChatMessage[]>()
    const cachedRuns: CachedRun[] = []
    const cachedMessages: CachedMessage[] = []
    for (const entry of page.runs) {
      const summary = entry.summary as { id?: unknown; projectId?: unknown; threadId?: unknown; status?: unknown; startedAt?: unknown; endedAt?: unknown; error?: unknown; modelName?: unknown; changeCount?: unknown }
      const runId = String(summary.id ?? '')
      const projectId = String(summary.projectId ?? '')
      if (!runId || !projectId) continue
      const threadId = String(summary.threadId ?? runId)
      const messages = entry.messages.map((message) => toChatMessage(message, runId))
      chatByThread.set(threadId, [...(chatByThread.get(threadId) ?? []), ...messages])
      cachedRuns.push({
        runId,
        projectId,
        threadId,
        status: String(summary.status ?? ''),
        startedAt: Number(summary.startedAt ?? 0),
        endedAt: summary.endedAt === null || summary.endedAt === undefined ? null : Number(summary.endedAt),
        error: summary.error === null || summary.error === undefined ? null : String(summary.error),
        modelName: String(summary.modelName ?? ''),
        changeCount: Number(summary.changeCount ?? 0),
        updatedAt: Number(summary.endedAt ?? summary.startedAt ?? 0),
      })
      cachedMessages.push(...messages.map((message) => toCachedMessage(message, projectId, threadId)))
    }
    for (const [threadId, messages] of chatByThread) mergeMessages(set, get, threadId, messages)
    if (store && (cachedRuns.length > 0 || cachedMessages.length > 0)) {
      await Promise.all([store.upsertRuns(cachedRuns), store.upsertMessages(cachedMessages)]).catch(() => undefined)
    }
    cursor = page.nextCursor
    pages += 1
  } while (cursor && pages < MAX_SNAPSHOT_PAGES)

  if (watermark !== null) {
    set({ lastSeq: Math.max(get().lastSeq, watermark) })
    if (store) await store.setStreamState({ streamId: client.streamId, watermarkSeq: get().lastSeq, updatedAt: Date.now() }).catch(() => undefined)
    // 快照翻页期间产生的实时事件：水位之后的部分补进来；缓冲已过期也无妨，快照已经给出最新落盘内容。
    const replay = await client.replayAfter(get().lastSeq).catch(() => null)
    if (replay && !replay.missed) for (const event of replay.events) applyRemoteEvent(event, set, get)
  }
}

function applyRemoteEvent(event: RemoteEvent, set: (partial: Partial<AppState>) => void, get: () => AppState): void {
  const state = get()
  if (event.seq > state.lastSeq) {
    set({ lastSeq: event.seq })
    scheduleStreamPersist(get)
  }
  const data = (event.data ?? {}) as Record<string, unknown>

  switch (event.event) {
    case 'connection.ready': {
      const serverTime = Number(data.serverTime ?? 0)
      const deviceId = typeof data.deviceId === 'string' ? data.deviceId : undefined
      // 连上了就重置离线提醒额度：下次真的断线时重新提醒一次。
      shownConnectHints.clear()
      set({ status: { ...state.status, status: 'ready', latencyMs: client.latencyMs } })
      void serverTime
      void deviceId
      return
    }
    case 'pairing.pending':
      set({
        pairing: {
          requestId: String(data.requestId ?? ''),
          code: String(data.verificationCode ?? ''),
          deviceName: String(data.deviceName ?? ''),
          expiresAt: Number(data.expiresAt ?? 0),
        },
      })
      return
    case 'pairing.approved':
      set({ pairing: null, scopes: Array.isArray(data.scopes) ? (data.scopes as string[]) : state.scopes })
      return
    case 'pairing.rejected':
      set({ pairing: null, status: { status: 'error', errorCode: 'AUTH_FAILED', message: 'Pairing was rejected on the desktop.' } })
      client.disconnect()
      return
    case 'agent.pending-send': {
      // 电脑窗口里「待发送」的排队条数：只读展示，不给手机上任何操作入口。
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      if (!projectId || !threadId) return
      const raw = Number(data.count ?? 0)
      const count = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0
      set({ threads: updateThread(state.threads, projectId, threadId, (thread) => (thread.pendingSendCount === count ? thread : { ...thread, pendingSendCount: count })) })
      return
    }
    case 'agent.status': {
      const projectId = String(data.projectId ?? '')
      const runId = String(data.runId ?? '')
      const threadId = typeof data.threadId === 'string' ? data.threadId : state.runThread[runId]
      if (!threadId) return
      const status = String(data.status ?? '')
      const active = isActiveStatus(status)
      const rawStartedAt = Number(data.startedAt ?? 0)
      const startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0 ? rawStartedAt : 0
      const now = Date.now()
      // 同一轮的多次状态更新沿用同一个基准，换了一轮才重记：手机上的耗时只增不减，不会跳回 0。
      const previousAnchor = state.runAnchors[threadId]
      const anchor: RunAnchor = previousAnchor && previousAnchor.runId === runId ? previousAnchor : { runId, startedAt: startedAt || now, seenAt: now }
      // 同一会话可能同时有「正在跑」和「排队中」两条 run：排队的这一条不管收到什么状态（排队、被撤回、
      // 被「立即发送」插走），都只关它自己的事，不能顶掉或清空正在跑的那一轮——否则停止按钮会指向
      // 没开始的那条，手机还会以为这一轮已经结束（撤回 / 立即发送都会把排队项送到终态）。
      const currentActiveRunId = state.activeRunByThread[threadId]
      const sideRunOfThread = Boolean(currentActiveRunId) && currentActiveRunId !== runId
      setThreadMapping(runId, threadId)
      set({
        threads: updateThread(state.threads, projectId, threadId, (thread) => ({
          ...thread,
          status: sideRunOfThread ? thread.status : status,
          updatedAt: now,
          // 侧路 run 不动「当前这一轮」的指针：会话页的计时与停止目标都按它走。
          lastRunId: sideRunOfThread ? thread.lastRunId : runId,
          // 终态清掉：运行卡片消失后不该再残留上一轮的开始时间。
          activeRunStartedAt: sideRunOfThread ? thread.activeRunStartedAt : active ? startedAt || (thread.activeRunStartedAt ?? null) : null,
        })),
        activeRunByThread: sideRunOfThread ? state.activeRunByThread : active ? { ...state.activeRunByThread, [threadId]: runId } : omitKey(state.activeRunByThread, threadId),
        runAnchors: sideRunOfThread ? state.runAnchors : active ? { ...state.runAnchors, [threadId]: anchor } : omitKey(state.runAnchors, threadId),
        // 终态后这一轮的正文已经由 message 事件落库；残留的流式碎片留在内存里只会变成关不掉的「幽灵打字」。
        ...(TERMINAL_RUN_STATUSES.has(status) ? { deltas: withoutRunDeltas(state.deltas, runId) } : {}),
        // 这一轮已经收尾：压缩提示不该继续挂在顶部。
        ...(TERMINAL_RUN_STATUSES.has(status) ? { compressByThread: omitKey(state.compressByThread, threadId) } : {}),
      })
      // 队列有变动（这一条刚进排队 / 上一轮结束后队列推进）时才重拉：手机上队列入口的内容就靠它。
      if (status === 'queued' || TERMINAL_RUN_STATUSES.has(status)) void get().actions.loadQueue(projectId)
      if (!TERMINAL_RUN_STATUSES.has(status)) return
      // 侧路 run（排队项被撤回 / 被「立即发送」插走）从来没真正跑过：不报「本轮结束」，也不弹系统通知，
      // 否则用户点完「立即发送」会立刻收到一条「已取消」。
      if (sideRunOfThread) return
      // 收尾「推送」：这一轮结束后把花费一起报出来（手机不连桌面时也算不了钱，所以金额由桌面算好）。
      // 先拉一次摘要拿到最新花费，再弹提示；拉不到就只报状态，不让提示卡掉。
      const title = state.threads.find((thread) => thread.projectId === projectId && thread.id === threadId)?.title ?? ''
      void (async () => {
        await refreshThreadSpends(projectId, set, get)
        const latest = get().threads.find((thread) => thread.projectId === projectId && thread.id === threadId)
        const amount = formatSpend(latest?.spend)
        set({ notice: `「${title || '会话'}」${statusLabel(status)}${amount ? ` · ${amount}` : ''}` })
        // 后台补一条系统通知：前台已有页内横幅，不重复提醒。
        void showLocalNotice({
          key: `run:${runId}:${status}`,
          title: `「${title || '会话'}」${statusLabel(status)}`,
          body: amount ? `本轮花费 ${amount}` : '这一轮已经结束，点开查看结果。',
        })
      })()
      return
    }
    case 'agent.message': {
      const runId = String(data.runId ?? '')
      const threadId = state.runThread[runId] ?? findThreadByRun(state.threads, runId)
      if (!threadId) return
      const wire = data.message as MessageWire | undefined
      if (!wire) return
      const message = toChatMessage(wire, runId)
      if (message.role === 'user') {
        const existing = get().messagesByThread[threadId] ?? []
        const withoutEcho = existing.filter((item) => !(item.id.startsWith('local-') && item.runId === runId && item.content.trim() === message.content.trim()))
        if (withoutEcho.length !== existing.length) {
          set({ messagesByThread: { ...get().messagesByThread, [threadId]: withoutEcho } })
        }
      }
      mergeMessages(set, get, threadId, [message])
      const deltas = { ...get().deltas }
      delete deltas[message.id]
      set({ deltas })
      if (store) {
        const projectId = String(data.projectId ?? '')
        void store.upsertMessages([toCachedMessage(message, projectId, threadId)])
      }
      return
    }
    case 'agent.message-delta': {
      const messageId = String(data.messageId ?? '')
      const runId = String(data.runId ?? '')
      // 拿不到 runId 就分不清这段流式属于哪个会话：宁可丢一段增量，也不让它串到当前打开的会话里。
      if (!messageId || !runId) return
      set({
        deltas: {
          ...state.deltas,
          [messageId]: {
            runId,
            content: String(data.content ?? ''),
            reasoning: typeof data.reasoning === 'string' ? data.reasoning : undefined,
          },
        },
      })
      return
    }
    case 'agent.thread-renamed': {
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      const title = String(data.title ?? '')
      set({ threads: updateThread(state.threads, projectId, threadId, (thread) => ({ ...thread, title })) })
      return
    }
    case 'agent.compress-progress': {
      // 上下文压缩进度：只存最新一行文本，不落库；压缩完成后由 agent.status 清掉。
      const threadId = String(data.threadId ?? '')
      if (!threadId) return
      const text = String(data.content ?? '').trim()
      set({ compressByThread: { ...state.compressByThread, [threadId]: text } })
      return
    }
    case 'agent.approval-resolved': {
      const approvalId = String(data.approvalId ?? '')
      if (!approvalId) return
      set({ approvals: state.approvals.filter((item) => item.id !== approvalId) })
      return
    }
    case 'approval.requested': {
      const request = data.request as ApprovalView | undefined
      if (!request?.id) return
      set({ approvals: sortApprovals([request, ...state.approvals.filter((item) => item.id !== request.id)]) })
      // 锁屏可见的文案：只给类型与命令首行，不带其它正文。
      void showLocalNotice({
        key: `approval:${request.id}`,
        title: '需要你审批',
        body: `${request.kind}${request.danger ? ' · 高危' : ''}${request.command ? ` · ${request.command}` : ''}`,
      })
      return
    }
    case 'approval.resolved': {
      const id = String(data.id ?? '')
      if (!id) return
      const approved = data.approved === true
      set({
        approvals: state.approvals.filter((item) => item.id !== id),
        resolvedApprovals: [{ id, approved, at: Date.now() }, ...state.resolvedApprovals].slice(0, 50),
      })
      return
    }
    case 'thread.deleted': {
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      set({
        threads: state.threads.filter((thread) => !(thread.projectId === projectId && thread.id === threadId)),
      })
      if (store) void store.clearThread(projectId, threadId)
      return
    }
    case 'run.deleted': {
      const projectId = String(data.projectId ?? '')
      const threadId = String(data.threadId ?? '')
      const runId = String(data.runId ?? '')
      if (store) void store.clearRun(projectId, threadId, runId)
      return
    }
    case 'cli.message': {
      const sessionId = String(data.sessionId ?? '')
      if (!sessionId || !Array.isArray(data.messages)) return
      const now = Date.now()
      const incoming = (data.messages as CliMessageView[]).map((message) => normalizeCliMessage(message, sessionId)).filter((message) => withinCliRetention(message, now))
      if (incoming.length === 0) return
      const merged = mergeCliMessages(get().cliMessagesBySession[sessionId] ?? [], incoming)
      const history = state.cliHistoryState[sessionId] ?? { hasMore: true, loading: false }
      set({
        cliMessagesBySession: { ...state.cliMessagesBySession, [sessionId]: merged },
        // cursorAt 是向上翻页的最早游标：实时增量都是新消息，不能把游标顶到最新。
        cliHistoryState: { ...state.cliHistoryState, [sessionId]: { ...history, cursorAt: history.cursorAt ?? merged[0]?.at } },
        // 会话列表还没刷新时也让消息数跟着变，避免「正文在涨、卡片数字不动」。
        cliSessions: state.cliSessions.some((item) => item.sessionId === sessionId) ? state.cliSessions.map((item) => (item.sessionId === sessionId ? { ...item, messageCount: merged.length } : item)) : state.cliSessions,
      })
      if (store) void store.upsertCliMessages(incoming.map(cliToCached)).catch(() => undefined)
      return
    }
    case 'hostKey.announced':
      set({ notice: 'HOST_KEY_ROTATION_ANNOUNCED' })
      return
    default:
      return
  }
}

function isActiveStatus(status: string): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying' || status === 'queued'
}

const TERMINAL_RUN_STATUSES = new Set(['success', 'failed', 'cancelled', 'undone', 'stalled'])

/** 丢掉某一轮留下的流式碎片；没有命中时返回原对象，避免无意义的状态更新。 */
function withoutRunDeltas(deltas: Record<string, StreamDelta>, runId: string): Record<string, StreamDelta> {
  const entries = Object.entries(deltas).filter(([, delta]) => delta.runId !== runId)
  if (entries.length === Object.keys(deltas).length) return deltas
  return Object.fromEntries(entries)
}

/**
 * 运行结束后轻量重拉该项目的会话摘要：只为了拿到最新的估算花费（¥/$）与计数。
 * 只合并花费与计数，状态和时间线仍以本地事件流为准，避免旧摘要把状态倒回去。
 * 合并结果同时回写本地缓存：离线时卡片上的金额就是上次同步到的那一份。
 */
async function refreshThreadSpends(projectId: string, set: (partial: Partial<AppState>) => void, get: () => AppState): Promise<void> {
  if (get().status.status !== 'ready') return
  try {
    const page = (await client.request('agent.threads.list', { projectIds: [projectId], limit: THREADS_PAGE_SIZE })) as ThreadsPage
    const fresh = page.threads ?? []
    if (fresh.length === 0) return
    const byKey = new Map(fresh.map((thread) => [`${thread.projectId}\u0000${thread.id}`, thread]))
    const touched: RemoteThread[] = []
    const merged = get().threads.map((thread) => {
      const key = `${thread.projectId}\u0000${thread.id}`
      const next = byKey.get(key)
      if (!next) return thread
      byKey.delete(key)
      const patched = {
        ...thread,
        ...(next.spend ? { spend: next.spend } : {}),
        ...(next.pendingApprovalCount === undefined ? {} : { pendingApprovalCount: next.pendingApprovalCount }),
        ...(next.runCount === undefined ? {} : { runCount: next.runCount }),
        ...(next.changeCount === undefined ? {} : { changeCount: next.changeCount }),
      }
      touched.push(patched)
      return patched
    })
    // 本地目录里还没有的会话（刚在电脑上新建的第一轮）直接补进来。
    for (const thread of byKey.values()) {
      merged.push(thread)
      touched.push(thread)
    }
    set({ threads: sortThreads(merged) })
    if (store && touched.length > 0) await store.upsertThreads(touched.map(remoteThreadToCached)).catch(() => undefined)
  } catch {
    // 拿不到花费不影响完成提示；下一次 refreshAll 会把金额补上。
  }
}

function updateThread(threads: RemoteThread[], projectId: string, threadId: string, update: (thread: RemoteThread) => RemoteThread): RemoteThread[] {
  let found = false
  const next = threads.map((thread) => {
    if (thread.projectId !== projectId || thread.id !== threadId) return thread
    found = true
    return update(thread)
  })
  if (!found) {
    // 目录还没刷新就先来了状态事件：这里补的 createdAt 是这条会话第一次被看到的时间，
    // 之后只被更新 status/updatedAt，所以界面上的「正在运行」排序与计时不会来回跳。
    const now = Date.now()
    next.unshift(
      update({
        id: threadId,
        projectId,
        title: '',
        status: 'running',
        createdAt: now,
        updatedAt: now,
      }),
    )
  }
  return sortThreads(next)
}

function findThreadByRun(threads: RemoteThread[], runId: string): string | null {
  return threads.find((thread) => thread.lastRunId === runId)?.id ?? null
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}
