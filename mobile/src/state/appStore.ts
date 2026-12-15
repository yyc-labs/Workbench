import type { AgentRuntimeAgentInfo, AgentRuntimeEvent, AgentSessionMeta, AgentSessionRef, AgentStoredEvent, AgentThreadSnapshot } from 'workbench-agent-runtime'
import { createEmptyThread, reduceThread, sessionRefKey } from 'workbench-agent-runtime'
import { type PairingPayload, parsePairingPayload, type RemoteEvent } from 'workbench-remote-protocol'
import { create } from 'zustand'
import { prepareNotifications, showLocalNotice } from '../lib/notifications'
import { cacheRuntimeSnapshot, clearRuntimeCache, loadCachedRuntimeSnapshot, loadCachedSessionSnapshot, loadRuntimeSessionMarks, loadRuntimeSessionsIndex, type RuntimeSessionMark, saveCachedSessionSnapshot, saveRuntimeSessionMarks, saveRuntimeSessionsIndex } from '../lib/runtimeCache'
import { orderRuntimeSessions } from '../lib/runtimeSession'
import { createUuid } from '../lib/uuid'
import { createLocalStore } from '../services/local-store'
import type { CachedProject, LocalStore, RecentFileEntry, StoreStats } from '../services/local-store/types'
import { EMPTY_STATS } from '../services/local-store/types'
import { type ClientStatusInfo, RemoteCallError, RemoteClient, type SavedHostLink } from '../services/remote-client/client'
import { lastLink, loadLinks, markLastLink, removeLink, saveLink } from '../services/remote-client/links'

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
export type ApprovalContextView = {
  projectId?: string
  runId?: string
  threadId?: string
  /** 统一会话归属：ACP Agent 的审批带完整会话引用，手机据此跳回对应会话。 */
  sessionRef?: { agentId: string; connectionId: string; projectId?: string | null; sessionId: string }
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

/**
 * 一段流式增量（打字过程）。`runId` 是归属信息：手机上可能同时在跑多个会话，
 * 渲染侧必须据此只显示当前会话的增量，否则别的会话的打字内容会串进当前窗口。
 */
export type RuntimeStream = {
  snapshot?: AgentThreadSnapshot
  status: 'loading' | 'ready' | 'error'
  /** 已应用的最大事件 seq；续传与 ack 都按它走。 */
  lastSeq: number
  /** 首屏装载期间先缓存实时事件，避免在历史/快照落地前把增量拼错位置。 */
  buffered: Array<{ seq: number; event: AgentRuntimeEvent }>
  bootstrapping: boolean
  /** 远端不可用时用本地库兜底展示：正文来自手机缓存，可能不是最新。 */
  cached?: boolean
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
  /** 电脑上的可选 Agent（native / ACP / transcript）：新建会话时切换目标。 */
  runtimeAgents: AgentRuntimeAgentInfo[]
  runtimeAgentsLoaded: boolean
  runtimeAgentsLoading: boolean
  /** 上次显式选择的 Agent：本机记住，新建会话默认沿用。 */
  selectedRuntimeAgentId: string
  /** 电脑侧系统状态快照：`system.getStatus`，离线时保留上一份。 */
  hostStatus: HostStatusView | null
  /** 项目级只读视图：Git 状态与运行任务状态，按需拉取。 */
  gitByProject: Record<string, GitStatusView>
  tasksByProject: Record<string, { tasks: RunTaskView[]; running: boolean; loadedAt: number }>
  /** 任务日志尾部：key = `${projectId}\u0000${taskId}`。 */
  taskOutputByKey: Record<string, { content: string; truncated: boolean }>
  /** 统一会话：native / ACP / transcript 三源同一份列表与快照。 */
  runtimeSessions: AgentSessionMeta[]
  runtimeSessionsLoaded: boolean
  runtimeSessionsCursor: string | null
  runtimeSessionsLoading: boolean
  /** 是否显式拉取 ACP Agent 侧历史（可能数百条）：默认关闭，由列表页开关触发。 */
  runtimeIncludeRemote: boolean
  runtimeStreams: Record<string, RuntimeStream>
  runtimeActiveKey: string | null
  runtimeError: string
  /** 最近查看的文件（本机记录，跨项目合并）：项目页与项目弹窗都直接读它。 */
  recentFiles: RecentFileEntry[]
  approvals: ApprovalView[]
  resolvedApprovals: ResolvedApproval[]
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
    /** 记一条「最近查看」：文件页打开预览时写，项目页据此回看与删除。 */
    recordRecentFile: (projectId: string, path: string) => Promise<void>
    /** 删掉一条「最近查看」：只删浏览痕迹，不动文件内容缓存。 */
    removeRecentFile: (projectId: string, path: string) => Promise<void>
    /** 拉电脑上的模型清单（含默认模型），失败静默保留旧值。 */
    loadModels: () => Promise<void>
    /** 选模型：空字符串 = 跟随电脑默认。 */
    selectModel: (modelId: string) => void
    /** 拉电脑侧系统状态（主机名 / 版本 / 运行中 run 数 / 活跃连接）。 */
    loadHostStatus: () => Promise<void>
    /** 拉项目 Git 只读视图。 */
    loadGitStatus: (projectId: string) => Promise<void>
    /** 拉项目运行任务只读状态。 */
    loadTasksStatus: (projectId: string) => Promise<void>
    /** 拉单个任务的日志尾部（默认 8K）。 */
    loadTaskOutput: (projectId: string, taskId: string) => Promise<void>
    /** 新建统一会话：可选目标 Agent（本机 / ACP），本机可带模型；返回会话引用与电脑端声明的基础信息。 */
    createRuntimeSession: (projectId: string, options?: { title?: string; modelId?: string; agentId?: string }) => Promise<{ ref: AgentSessionRef; session: AgentSessionMeta } | null>
    /** 拉取电脑上的可选 Agent 清单（含 ACP 可用性）。 */
    loadRuntimeAgents: () => Promise<void>
    /** 记住新建会话选择的 Agent。 */
    selectRuntimeAgent: (agentId: string) => void
    /** 拉统一会话列表（native / ACP / transcript 三源合并）；目录已由实时 meta 事件维护，默认不重复拉。 */
    loadRuntimeSessions: (options?: { append?: boolean; all?: boolean; includeRemote?: boolean; agentId?: string; projectId?: string | null; force?: boolean }) => Promise<void>
    /** 确保当前电脑的会话目录已在本地：没有缓存或电脑重启过才整份拉取。 */
    ensureRuntimeSessions: () => Promise<void>
    /** 下拉同步：对账第一页目录并刷新当前打开的会话。 */
    refreshRuntimeSessions: () => Promise<void>
    /** 打开统一会话：订阅 + 首屏（事件回放或快照），返回是否成功。 */
    openRuntimeSession: (ref: AgentSessionRef) => Promise<boolean>
    /** 离开会话页退订；传空清空全部统一会话订阅。 */
    closeRuntimeSession: (ref?: AgentSessionRef) => Promise<void>
    /** 重新拉权威快照（下拉刷新/断线补齐）。 */
    refreshRuntimeSession: (ref: AgentSessionRef) => Promise<void>
    /** 发送：running 时由电脑端决定插话或排队；成功返回 true。 */
    sendRuntimePrompt: (ref: AgentSessionRef, text: string) => Promise<boolean>
    cancelRuntimeTurn: (ref: AgentSessionRef) => Promise<boolean>
    removeRuntimeQueued: (ref: AgentSessionRef, operationId: string) => Promise<boolean>
    resolveRuntimeDelivery: (ref: AgentSessionRef, operationId: string) => Promise<boolean>
    setRuntimeMode: (ref: AgentSessionRef, modeId: string) => Promise<boolean>
    setRuntimeModel: (ref: AgentSessionRef, modelId: string) => Promise<boolean>
    setRuntimeConfigOption: (ref: AgentSessionRef, optionId: string, value: unknown) => Promise<boolean>
    archiveRuntimeSession: (ref: AgentSessionRef, archived: boolean) => Promise<boolean>
    renameRuntimeSession: (ref: AgentSessionRef, title: string) => Promise<boolean>
    /** 网关提示事件断层：按 afterSeq 补拉历史，补不齐则换快照。 */
    resyncRuntimeSession: (ref: AgentSessionRef, afterSeq: number) => Promise<void>
    /** 重连后恢复当前会话的订阅与缺失事件。 */
    resumeRuntimeSession: () => Promise<void>
    respondApproval: (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => Promise<boolean>
    acknowledgePairing: () => void
    clearNotice: () => void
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

function cleanupCliCache(): void {
  const cutoff = Date.now() - CLI_RETENTION_MS
  void store?.clearCliMessagesBefore(cutoff).catch(() => undefined)
}

/** 旧版本落下的 CLI 本地缓存保留 7 天，定时清一次，避免升级后留在设备上。 */
const CLI_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** 本地旧缓存清理周期（6 小时）。 */
const CLI_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000

/** 会话目录对应的桌面事件流：电脑端重启后 streamId 变化，旧目录必须整份重拉一次。 */
let runtimeSessionsStreamId = ''
let runtimeSessionsPersistTimer: number | null = null
let runtimeSessionMarksPersistTimer: number | null = null
/** 会话正文水位：与本地正文快照一起写入，重启后据此只补 afterSeq 之后的事件。 */
let runtimeSessionMarks = new Map<string, RuntimeSessionMark>()

/** 目录变动是低频的（meta 事件、新建、改名、归档），合批落盘即可。 */
function scheduleRuntimeSessionsPersist(get: () => AppState): void {
  if (!store || runtimeSessionsPersistTimer !== null) return
  runtimeSessionsPersistTimer = window.setTimeout(() => {
    runtimeSessionsPersistTimer = null
    if (!store) return
    const state = get()
    if (!state.runtimeSessions.length) return
    void saveRuntimeSessionsIndex(store, {
      streamId: runtimeSessionsStreamId || client.streamId,
      syncedAt: Date.now(),
      includeRemote: state.runtimeIncludeRemote,
      nextCursor: state.runtimeSessionsCursor,
      sessions: state.runtimeSessions,
    }).catch(() => undefined)
  }, 1500)
}

function scheduleRuntimeSessionMarksPersist(): void {
  if (!store || runtimeSessionMarksPersistTimer !== null) return
  runtimeSessionMarksPersistTimer = window.setTimeout(() => {
    runtimeSessionMarksPersistTimer = null
    if (!store) return
    void saveRuntimeSessionMarks(store, runtimeSessionMarks).catch(() => undefined)
  }, 2000)
}

/** 只在与本地快照一起推进时更新水位：实时事件不单独推进，避免重启后跳过未落盘的正文。 */
function setRuntimeSessionMark(key: string, lastSeq: number): void {
  if (lastSeq <= 0) return
  const previous = runtimeSessionMarks.get(key)
  if (previous && previous.lastSeq >= lastSeq) return
  runtimeSessionMarks.set(key, { lastSeq, updatedAt: Date.now() })
  scheduleRuntimeSessionMarksPersist()
}

/** 把当前会话正文连同水位写回本地：重开时只需补水位之后的事件。 */
function persistRuntimeStream(get: () => AppState, ref: AgentSessionRef): void {
  if (!store) return
  const key = sessionRefKey(ref)
  const stream = get().runtimeStreams[key]
  if (!stream?.snapshot) return
  setRuntimeSessionMark(key, stream.lastSeq)
  void cacheRuntimeSnapshot(store, stream.snapshot).catch(() => undefined)
  void saveCachedSessionSnapshot(store, key, { lastSeq: stream.lastSeq, savedAt: Date.now(), snapshot: stream.snapshot }).catch(() => undefined)
}

const shownConnectHints = new Set<string>()

/** 手机选过的模型记在本机：换页面、重启 App 都保持同一个选择。 */
const MODEL_CHOICE_KEY = 'wb-model-choice'
/** 手机选过的 Agent 同样记住：新建会话默认沿用上次选择。 */
const AGENT_CHOICE_KEY = 'wb-agent-choice'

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

function loadAgentChoice(): string {
  try {
    return window.localStorage.getItem(AGENT_CHOICE_KEY) ?? ''
  } catch {
    return ''
  }
}

function saveAgentChoice(agentId: string): void {
  try {
    if (agentId) window.localStorage.setItem(AGENT_CHOICE_KEY, agentId)
    else window.localStorage.removeItem(AGENT_CHOICE_KEY)
  } catch {
    // 同上：不记忆选择不影响发送。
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
            // 目录已在本地且电脑没重启过就不再整份拉；实时 meta 事件与事件重放会保持增量一致。
            .then(() => get().actions.ensureRuntimeSessions())
            .catch(() => undefined)
            .then(() => {
              // 重连是另一条连接：服务端按连接记账，正在看的统一会话必须重新订阅。
              void get().actions.resumeRuntimeSession()
            })
        }
      })
    }
  }

  const connectInternal = async (link: SavedHostLink) => {
    ensureSubscriptions()
    const previous = get().link
    const switchingHost = previous !== null && (previous.hostId !== link.hostId || previous.deviceId !== link.deviceId)
    // 换电脑时清掉旧主机的项目与会话目录，避免加载期间显示上一台电脑的胶囊与列表。
    if (switchingHost) {
      runtimeSessionsStreamId = ''
      runtimeSessionMarks = new Map()
      if (store) void clearRuntimeCache(store).catch(() => undefined)
    }
    set({
      link,
      notice: '',
      ...(switchingHost ? { projects: [], projectFolders: [], projectTags: [], projectsLoaded: false, runtimeSessions: [], runtimeSessionsLoaded: false, runtimeSessionsCursor: null, runtimeStreams: {}, runtimeActiveKey: null } : {}),
    })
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
    projects: [],
    projectFolders: [],
    projectTags: [],
    projectsLoaded: false,
    models: [],
    modelsLoaded: false,
    activeModelId: '',
    selectedModelId: loadModelChoice(),
    runtimeAgents: [],
    runtimeAgentsLoaded: false,
    runtimeAgentsLoading: false,
    selectedRuntimeAgentId: loadAgentChoice(),
    hostStatus: null,
    gitByProject: {},
    tasksByProject: {},
    taskOutputByKey: {},
    runtimeSessions: [],
    runtimeSessionsLoaded: false,
    runtimeSessionsCursor: null,
    runtimeSessionsLoading: false,
    runtimeIncludeRemote: false,
    runtimeStreams: {},
    runtimeActiveKey: null,
    runtimeError: '',
    recentFiles: [],
    approvals: [],
    resolvedApprovals: [],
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
          // 会话目录与正文水位同样先回放缓存：连上电脑后只对账增量，不再整份重拉。
          runtimeSessionMarks = store ? await loadRuntimeSessionMarks(store).catch(() => new Map()) : new Map()
          const cachedSessions = store ? await loadRuntimeSessionsIndex(store).catch(() => null) : null
          if (cachedSessions) {
            // 只有目录与事件游标同属一次连接流时才能跳过整份对账；缺游标就只回放展示，连上后重拉。
            const streamState = store ? await store.getStreamState().catch(() => null) : null
            if (streamState && streamState.streamId === cachedSessions.streamId && streamState.watermarkSeq > 0) {
              runtimeSessionsStreamId = cachedSessions.streamId
            }
            set((state) => ({
              runtimeSessions: cachedSessions.sessions.length > 0 ? orderRuntimeSessions(cachedSessions.sessions) : state.runtimeSessions,
              runtimeSessionsLoaded: true,
              runtimeSessionsCursor: state.runtimeSessionsCursor ?? cachedSessions.nextCursor,
              runtimeIncludeRemote: cachedSessions.includeRemote,
            }))
          }
          if (saved) {
            void connectInternal(saved).catch((error) => {
              set({ status: { status: 'error', errorCode: (error as { code?: string }).code, message: error instanceof Error ? error.message : String(error) } })
            })
          }
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') {
              // 退到后台先把当前会话正文与水位落盘：被系统杀掉后重开只补增量。
              const activeRef = get().runtimeStreams[get().runtimeActiveKey ?? '']?.snapshot?.session.ref
              if (activeRef) persistRuntimeStream(get, activeRef)
              return
            }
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
          const previousHostId = get().link?.hostId
          const link = await client.pair(payload, existingDeviceId)
          const links = saveLink(link)
          markLastLink(link)
          set({ link, links, pairing: null, hostName: link.hostId.slice(0, 8), status: { status: 'ready' } })
          if (previousHostId && previousHostId !== link.hostId) {
            runtimeSessionsStreamId = ''
            runtimeSessionMarks = new Map()
            if (store) void clearRuntimeCache(store).catch(() => undefined)
            set({ runtimeSessions: [], runtimeSessionsLoaded: false, runtimeSessionsCursor: null, runtimeStreams: {}, runtimeActiveKey: null })
          }
          await get().actions.refreshAll()
          await get().actions.ensureRuntimeSessions()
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
          const [projectsResult, approvalsResult, modelsResult] = await Promise.allSettled([
            client.request('project.list', {}) as Promise<{ projects: RemoteProject[]; folders?: RemoteProjectFolder[]; tags?: RemoteProjectTag[] }>,
            client.request('approval.list', {}) as Promise<{ requests: ApprovalView[] }>,
            client.request('agent.models.list', {}) as Promise<{ models: RemoteModel[]; activeModelId?: string | null }>,
          ])
          const patch: Partial<AppState> = { projectsLoaded: true }
          if (projectsResult.status === 'fulfilled') {
            patch.projects = projectsResult.value.projects ?? []
            patch.projectFolders = projectsResult.value.folders ?? []
            patch.projectTags = projectsResult.value.tags ?? []
          }
          if (approvalsResult.status === 'fulfilled') patch.approvals = sortApprovals(approvalsResult.value.requests ?? [])
          if (modelsResult.status === 'fulfilled') {
            patch.models = modelsResult.value.models ?? []
            patch.activeModelId = modelsResult.value.activeModelId ?? ''
            patch.modelsLoaded = true
          }
          set(patch)
          // 会话目录由实时 meta 事件 + 事件重放维护，同步手势不再整份重拉它。
          if (store && projectsResult.status === 'fulfilled') {
            const now = Date.now()
            // updatedAt 递减保存原顺序：listProjects 按它倒序取回，顺序与电脑上一致。
            await store.replaceProjects((projectsResult.value.projects ?? []).map((project, index) => remoteProjectToCached(project, now - index))).catch(() => undefined)
            await store.setProjectCatalogs({ folders: projectsResult.value.folders ?? [], tags: projectsResult.value.tags ?? [] }).catch(() => undefined)
          }
          for (const result of [projectsResult, approvalsResult]) {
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

      loadRuntimeAgents: async () => {
        if (get().status.status !== 'ready') return
        if (get().runtimeAgentsLoading) return
        set({ runtimeAgentsLoading: true })
        try {
          // 结果带回 available：手机据此禁用不可用项。
          const result = (await client.request('agent.agents.list', {})) as { agents?: AgentRuntimeAgentInfo[] }
          set({ runtimeAgents: result.agents ?? [], runtimeAgentsLoaded: true, runtimeAgentsLoading: false })
          // 记下的 Agent 已不存在/不可用时清掉，下次新建回到默认目标。
          const selected = get().selectedRuntimeAgentId
          if (selected && !(result.agents ?? []).some((agent) => agent.agentId === selected && agent.available)) {
            saveAgentChoice('')
            set({ selectedRuntimeAgentId: '' })
          }
        } catch {
          set({ runtimeAgentsLoading: false })
        }
      },

      selectRuntimeAgent: (agentId: string) => {
        saveAgentChoice(agentId)
        set({ selectedRuntimeAgentId: agentId })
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

      createRuntimeSession: async (projectId, options) => {
        if (get().status.status !== 'ready') return null
        try {
          // 目标 Agent 由新建表单选择；缺省回落本机，保持旧调用方行为。
          const agentId = options?.agentId || 'native'
          const result = (await client.request('agent.session.create', {
            agentId,
            projectId,
            ...(options?.title ? { title: options.title } : {}),
            ...(agentId === 'native' && options?.modelId ? { modelId: options.modelId } : {}),
          })) as { session?: AgentSessionMeta }
          if (!result.session) return null
          set({ runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, result.session)) })
          scheduleRuntimeSessionsPersist(get)
          return { ref: result.session.ref, session: result.session }
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'send_failed' })
          return null
        }
      },

      ensureRuntimeSessions: async () => {
        if (get().status.status !== 'ready') return
        if (get().runtimeSessionsLoading) return
        // 目录已属于当前事件流：实时 meta 事件与事件重放负责增量，不再整份重拉。
        if (get().runtimeSessionsLoaded && runtimeSessionsStreamId === client.streamId) return
        await get().actions.loadRuntimeSessions({ all: true, force: true })
      },

      loadRuntimeSessions: async (options) => {
        const append = options?.append === true
        const all = options?.all === true
        const includeRemote = options?.includeRemote ?? get().runtimeIncludeRemote
        if (get().status.status !== 'ready') {
          set({ runtimeSessionsLoaded: true })
          return
        }
        const remoteChanged = includeRemote !== get().runtimeIncludeRemote
        // 不是翻页、也不是显式强制时直接复用本地目录：没有更新就不用再接收一遍。
        if (!append && !options?.force && !remoteChanged && get().runtimeSessionsLoaded && runtimeSessionsStreamId === client.streamId) return
        const maxPages = all ? 40 : 1
        // 单帧有 64KB 上限：ACP 会话元信息可能很大，超限就缩小页大小重试，而不是整页失败。
        let pageLimit = 50
        // 只有整份重拉才重置游标；第一页对账保留原来的翻页位置，避免「加载更多」被冲掉。
        set({ runtimeSessionsLoading: true, ...(!append && all ? { runtimeSessionsCursor: null } : {}) })
        try {
          for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
            const cursor = append || all ? get().runtimeSessionsCursor : undefined
            let result: { items?: AgentSessionMeta[]; nextCursor?: string }
            for (;;) {
              try {
                result = (await client.request('agent.sessions.list', {
                  limit: pageLimit,
                  ...(includeRemote ? { includeRemote: true } : {}),
                  ...(options?.agentId ? { agentId: options.agentId } : {}),
                  ...(options?.projectId ? { projectId: options.projectId } : {}),
                  ...(cursor ? { cursor } : {}),
                })) as { items?: AgentSessionMeta[]; nextCursor?: string }
                break
              } catch (error) {
                if (error instanceof RemoteCallError && error.code === 'PAYLOAD_TOO_LARGE' && pageLimit > 10) {
                  pageLimit = Math.max(10, Math.floor(pageLimit / 2))
                  continue
                }
                throw error
              }
            }
            // 只按 key 合并，不整表替换：本地目录里更早的分页与正在看的会话都保留。
            const current = get().runtimeSessions
            const merged = new Map<string, AgentSessionMeta>(current.map((meta) => [sessionRefKey(meta.ref), meta]))
            for (const meta of result.items ?? []) {
              if (!meta?.ref?.agentId || !meta.ref.sessionId) continue
              merged.set(sessionRefKey(meta.ref), meta)
            }
            const nextSessions = orderRuntimeSessions([...merged.values()])
            // 与本地逐条一致时不改写状态：同步拉到旧数据也不该让列表重渲一遍。
            const changed = nextSessions.length !== current.length || nextSessions.some((meta, index) => runtimeSessionFingerprint(meta) !== runtimeSessionFingerprint(current[index]))
            set({
              ...(changed ? { runtimeSessions: nextSessions } : {}),
              ...(append || all || get().runtimeSessionsCursor === null ? { runtimeSessionsCursor: result.nextCursor ?? null } : {}),
              runtimeSessionsLoaded: true,
              runtimeIncludeRemote: includeRemote,
              runtimeError: '',
            })
            if (!result.nextCursor || (result.items ?? []).length === 0) break
          }
          runtimeSessionsStreamId = client.streamId
          scheduleRuntimeSessionsPersist(get)
          set({ runtimeSessionsLoading: false })
        } catch (error) {
          set({
            runtimeSessionsLoaded: true,
            runtimeSessionsLoading: false,
            runtimeError: error instanceof Error ? error.message : String(error),
            ...(error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? { notice: 'PERMISSION_DENIED' } : {}),
          })
        }
      },

      refreshRuntimeSessions: async () => {
        if (get().status.status !== 'ready') return
        // 下拉只对账第一页：电脑没重启过时目录由实时事件维护，没必要把历史分页整份重拉。
        await get().actions.loadRuntimeSessions({ all: runtimeSessionsStreamId !== client.streamId, force: true })
        await get().actions.resumeRuntimeSession()
      },

      openRuntimeSession: async (ref) => {
        const key = sessionRefKey(ref)
        const existing = get().runtimeStreams[key]
        // 缓存态不算“已就绪”：再次进入要重试远端，拿到最新正文后覆盖缓存。
        if (get().runtimeActiveKey === key && existing?.status === 'ready' && existing.snapshot && !existing.cached) return true
        const cachedMeta = get().runtimeSessions.find((item) => sessionRefKey(item.ref) === key) ?? null
        // 本地正文 + 水位：重开时先立刻显示，再只补水位之后的事件，不重放整段历史。
        const restoreCached = async (): Promise<{ snapshot: AgentThreadSnapshot; lastSeq: number } | null> => {
          if (!store) return null
          const cached = await loadCachedSessionSnapshot(store, key).catch(() => null)
          const mark = runtimeSessionMarks.get(key)?.lastSeq ?? 0
          if (cached?.snapshot) return { snapshot: cached.snapshot, lastSeq: Math.max(cached.lastSeq, mark) }
          const snapshot = await loadCachedRuntimeSnapshot(store, ref, cachedMeta).catch(() => null)
          return snapshot ? { snapshot, lastSeq: mark } : null
        }
        const showCached = (cached: { snapshot: AgentThreadSnapshot; lastSeq: number }): void => {
          set({
            runtimeActiveKey: key,
            runtimeError: '',
            runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, cached.snapshot.session)),
            runtimeStreams: { ...get().runtimeStreams, [key]: { snapshot: cached.snapshot, status: 'ready', cached: true, lastSeq: cached.lastSeq, buffered: [], bootstrapping: false } },
          })
        }
        if (get().status.status !== 'ready') {
          const cached = await restoreCached()
          if (cached) {
            showCached(cached)
            return true
          }
          set({ runtimeActiveKey: key, runtimeError: 'offline' })
          return false
        }
        const cached = existing?.snapshot ? null : await restoreCached()
        const baseSnapshot = existing?.snapshot ?? cached?.snapshot
        const baseSeq = Math.max(existing?.lastSeq ?? 0, cached?.lastSeq ?? 0)
        // 只有带水位的快照才能当增量基底：旧版只缓存正文没有水位，从 0 重放会重复拼一份消息。
        const resumable = Boolean(baseSnapshot) && baseSeq > 0
        set({
          runtimeActiveKey: key,
          runtimeError: '',
          runtimeStreams: {
            ...get().runtimeStreams,
            // 缓存正文先上屏，但这里是主动同步中，不能挂“电脑未响应”的提示。
            [key]: { snapshot: baseSnapshot, status: 'loading', cached: false, lastSeq: baseSeq, buffered: [], bootstrapping: true },
          },
        })
        try {
          const subscribed = (await client.request('agent.session.subscribe', { session: ref, afterSeq: baseSeq })) as { session?: AgentSessionMeta; lastSeq?: number }
          const meta = subscribed.session ?? get().runtimeSessions.find((item) => sessionRefKey(item.ref) === key)
          if (!meta) throw new Error('Session was not found.')
          set({ runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, meta)) })
          if (resumable && baseSnapshot) {
            // 已有本地正文：只补水位之后的增量；事件日志被压缩/断层时才换一份新快照。
            const outcome = await pullRuntimeHistory(set, get, ref, baseSeq)
            if (outcome === 'needs-snapshot') {
              const loaded = (await client.request('agent.session.load', { session: ref })) as { snapshot?: AgentThreadSnapshot }
              if (!loaded.snapshot) throw new Error('Session snapshot is unavailable.')
              applyRuntimeSnapshot(set, get, ref, loaded.snapshot, Math.max(baseSeq, Number(subscribed.lastSeq ?? 0)))
            }
            finishRuntimeBootstrap(set, get, ref)
            persistRuntimeStream(get, ref)
            return true
          }
          // 首次打开：事件日志完整就回放；ACP 远端会话与压缩过的日志以快照为准。
          const page = (await client.request('agent.session.history', { session: ref, afterSeq: 0, limit: 200 })) as { events?: AgentStoredEvent[]; snapshotSeq?: number | null; truncatedTail?: boolean }
          const events = (page.events ?? []).filter((item) => item && typeof item.seq === 'number')
          if (events.length > 0 && events.length < 200 && page.snapshotSeq == null && page.truncatedTail !== true) {
            const replayed = applyRuntimeEvents(
              { ...get().runtimeStreams[key], snapshot: createEmptyThread(meta), lastSeq: 0 },
              ref,
              events.map((item) => ({ seq: item.seq, event: item.payload as AgentRuntimeEvent })),
            )
            set({ runtimeStreams: { ...get().runtimeStreams, [key]: replayed } })
            finishRuntimeBootstrap(set, get, ref)
            persistRuntimeStream(get, ref)
            return true
          }
          const loaded = (await client.request('agent.session.load', { session: ref })) as { snapshot?: AgentThreadSnapshot }
          if (!loaded.snapshot) throw new Error('Session snapshot is unavailable.')
          const buffered = get().runtimeStreams[key]?.buffered ?? []
          const serverSeq = Number(subscribed.lastSeq ?? 0)
          // 快照在订阅之后生成，已包含订阅水位之前的状态；缓冲里的事件只补快照之后的。
          applyRuntimeSnapshot(set, get, ref, loaded.snapshot, Math.max(baseSeq, serverSeq, ...buffered.map((item) => item.seq)))
          finishRuntimeBootstrap(set, get, ref)
          persistRuntimeStream(get, ref)
          return true
        } catch (error) {
          const fallback = existing?.snapshot ? { snapshot: existing.snapshot, lastSeq: existing.lastSeq } : await restoreCached()
          if (fallback) {
            showCached(fallback)
            return true
          }
          const state = get()
          const stream = state.runtimeStreams[key]
          set({
            runtimeError: error instanceof Error ? error.message : String(error),
            runtimeStreams: stream ? { ...state.runtimeStreams, [key]: { ...stream, status: 'error', bootstrapping: false, buffered: [] } } : state.runtimeStreams,
          })
          return false
        }
      },

      closeRuntimeSession: async (ref) => {
        const key = ref ? sessionRefKey(ref) : get().runtimeActiveKey
        if (key) {
          const closingRef = get().runtimeStreams[key]?.snapshot?.session.ref ?? ref
          // 离开会话页先把正文与水位落盘：下次重开只补增量。
          if (closingRef) persistRuntimeStream(get, closingRef)
        }
        if (get().runtimeActiveKey === key) set({ runtimeActiveKey: null })
        if (get().status.status !== 'ready') return
        try {
          await client.request('agent.session.unsubscribe', ref ? { session: ref } : { all: true })
        } catch {
          // 退订失败不阻塞切页：连接关闭时服务端也会清理订阅。
        }
      },

      refreshRuntimeSession: async (ref) => {
        if (get().status.status !== 'ready') return
        const key = sessionRefKey(ref)
        const stream = get().runtimeStreams[key]
        set({ runtimeStreams: { ...get().runtimeStreams, [key]: { ...(stream ?? { lastSeq: 0, buffered: [], bootstrapping: false }), status: 'loading' } } })
        try {
          const subscribed = (await client.request('agent.session.subscribe', { session: ref, afterSeq: stream?.lastSeq ?? 0 })) as { lastSeq?: number }
          const loaded = (await client.request('agent.session.load', { session: ref })) as { snapshot?: AgentThreadSnapshot }
          if (!loaded.snapshot) throw new Error('Session snapshot is unavailable.')
          const baseSeq = Math.max(stream?.lastSeq ?? 0, Number(subscribed.lastSeq ?? 0))
          applyRuntimeSnapshot(set, get, ref, loaded.snapshot, baseSeq)
          set({ runtimeError: '' })
          scheduleRuntimeAck(ref, baseSeq)
          persistRuntimeStream(get, ref)
        } catch (error) {
          const current = get().runtimeStreams[key]
          // 缓存兜底的页面刷新失败时保留可读内容，不退回“载入失败”空态。
          const status = current?.cached ? 'ready' : 'error'
          set({
            runtimeError: error instanceof Error ? error.message : String(error),
            runtimeStreams: current ? { ...get().runtimeStreams, [key]: { ...current, status } } : get().runtimeStreams,
          })
        }
      },

      sendRuntimePrompt: async (ref, text) => {
        const trimmed = text.trim()
        if (!trimmed || get().status.status !== 'ready') return false
        try {
          await client.request('agent.session.send', { session: ref, text: trimmed, operationId: `op-${createUuid()}` })
          return true
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'send_failed' })
          return false
        }
      },

      cancelRuntimeTurn: async (ref) => {
        try {
          await client.request('agent.session.cancel', { session: ref })
          return true
        } catch {
          return false
        }
      },

      removeRuntimeQueued: async (ref, operationId) => {
        try {
          const result = (await client.request('agent.session.queue.remove', { session: ref, operationId })) as { removed?: boolean }
          return result.removed === true
        } catch {
          return false
        }
      },

      resolveRuntimeDelivery: async (ref, operationId) => {
        try {
          await client.request('agent.session.delivery.resolve', { session: ref, operationId })
          return true
        } catch {
          return false
        }
      },

      setRuntimeMode: async (ref, modeId) => {
        try {
          await client.request('agent.session.mode.set', { session: ref, modeId })
          return true
        } catch {
          return false
        }
      },

      setRuntimeModel: async (ref, modelId) => {
        try {
          await client.request('agent.session.model.set', { session: ref, modelId })
          return true
        } catch {
          return false
        }
      },

      setRuntimeConfigOption: async (ref, optionId, value) => {
        try {
          await client.request('agent.session.config.set', { session: ref, optionId, value })
          return true
        } catch {
          return false
        }
      },

      archiveRuntimeSession: async (ref, archived) => {
        try {
          await client.request('agent.session.archive', { session: ref, archived })
          set({
            runtimeSessions: get().runtimeSessions.map((meta) => (sessionRefKey(meta.ref) === sessionRefKey(ref) ? { ...meta, state: archived ? 'archived' : 'active' } : meta)),
          })
          scheduleRuntimeSessionsPersist(get)
          return true
        } catch {
          return false
        }
      },

      renameRuntimeSession: async (ref, title) => {
        const trimmed = title.trim()
        if (!trimmed) return false
        try {
          await client.request('agent.session.rename', { session: ref, title: trimmed })
          const key = sessionRefKey(ref)
          set({
            runtimeSessions: get().runtimeSessions.map((meta) => (sessionRefKey(meta.ref) === key ? { ...meta, title: trimmed } : meta)),
            runtimeStreams: Object.fromEntries(Object.entries(get().runtimeStreams).map(([streamKey, stream]) => [streamKey, streamKey === key && stream.snapshot ? { ...stream, snapshot: { ...stream.snapshot, session: { ...stream.snapshot.session, title: trimmed } } } : stream])),
          })
          scheduleRuntimeSessionsPersist(get)
          return true
        } catch {
          return false
        }
      },

      resyncRuntimeSession: async (ref, afterSeq) => {
        if (get().status.status !== 'ready') return
        const key = sessionRefKey(ref)
        const stream = get().runtimeStreams[key]
        if (!stream) return
        try {
          const outcome = await pullRuntimeHistory(set, get, ref, Math.max(afterSeq, stream.lastSeq))
          if (outcome === 'needs-snapshot') {
            const loaded = (await client.request('agent.session.load', { session: ref })) as { snapshot?: AgentThreadSnapshot }
            if (!loaded.snapshot) throw new Error('Session snapshot is unavailable.')
            applyRuntimeSnapshot(set, get, ref, loaded.snapshot, Math.max(afterSeq, stream.lastSeq))
            finishRuntimeBootstrap(set, get, ref)
          }
          persistRuntimeStream(get, ref)
        } catch {
          // 补拉失败就等下一次打开或下拉刷新换快照。
        }
      },

      resumeRuntimeSession: async () => {
        const key = get().runtimeActiveKey
        if (!key || get().status.status !== 'ready') return
        const stream = get().runtimeStreams[key]
        const ref = stream?.snapshot?.session.ref ?? get().runtimeSessions.find((meta) => sessionRefKey(meta.ref) === key)?.ref
        if (!ref) return
        try {
          const subscribed = (await client.request('agent.session.subscribe', { session: ref, afterSeq: stream?.lastSeq ?? 0 })) as { lastSeq?: number }
          if (stream?.snapshot && (stream.lastSeq ?? 0) > 0) {
            const outcome = await pullRuntimeHistory(set, get, ref, stream.lastSeq)
            if (outcome === 'needs-snapshot') {
              const loaded = (await client.request('agent.session.load', { session: ref })) as { snapshot?: AgentThreadSnapshot }
              if (!loaded.snapshot) throw new Error('Session snapshot is unavailable.')
              applyRuntimeSnapshot(set, get, ref, loaded.snapshot, Math.max(stream.lastSeq, Number(subscribed.lastSeq ?? 0)))
            }
            finishRuntimeBootstrap(set, get, ref)
            persistRuntimeStream(get, ref)
          } else {
            await get().actions.openRuntimeSession(ref)
          }
        } catch {
          // 重连失败由状态栏提示；事件恢复后用户下拉即可补齐。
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

      clearAllCache: async () => {
        if (!store) return
        await store.clearAll()
        runtimeSessionsStreamId = ''
        runtimeSessionMarks = new Map()
        set({
          projects: [],
          projectFolders: [],
          projectTags: [],
          projectsLoaded: false,
          recentFiles: [],
          runtimeSessions: [],
          runtimeSessionsLoaded: false,
          runtimeSessionsCursor: null,
          runtimeStreams: {},
          runtimeActiveKey: null,
          runtimeIncludeRemote: false,
          stats: await store.stats(),
        })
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

function sortApprovals(approvals: ApprovalView[]): ApprovalView[] {
  return [...approvals].sort((a, b) => b.createdAt - a.createdAt)
}

// ── 统一会话（Agent Runtime）状态工具 ─────────────────────

/** 目录对账用的轻量指纹：只关心列表上会变的东西，避免整份 JSON 比较。 */
function runtimeSessionFingerprint(meta: AgentSessionMeta): string {
  return `${sessionRefKey(meta.ref)}\u0000${meta.updatedAt}\u0000${meta.state}\u0000${meta.title}\u0000${meta.turn.status}\u0000${meta.connection}\u0000${meta.capabilities.protocol}`
}

function upsertRuntimeSession(sessions: AgentSessionMeta[], meta: AgentSessionMeta): AgentSessionMeta[] {
  const key = sessionRefKey(meta.ref)
  const index = sessions.findIndex((item) => sessionRefKey(item.ref) === key)
  if (index < 0) return [meta, ...sessions]
  const next = sessions.slice()
  // 快照 / 实时事件里的 native 元信息不带 nativeThread（花费、模型只在目录聚合里算），
  // 直接整条替换会把列表上的金额冲掉；缺这层摘要时沿用目录里的旧值，下次拉目录再覆盖。
  const previous = sessions[index]
  next[index] = !meta.nativeThread && previous.nativeThread ? { ...meta, nativeThread: previous.nativeThread } : meta
  return next
}

/** 按 seq 顺序把事件归约进快照；重复 seq 直接跳过。 */
function applyRuntimeEvents(stream: RuntimeStream, ref: AgentSessionRef, events: Array<{ seq: number; event: AgentRuntimeEvent }>): RuntimeStream {
  let snapshot = stream.snapshot
  let lastSeq = stream.lastSeq
  for (const item of [...events].sort((left, right) => left.seq - right.seq)) {
    if (item.seq <= lastSeq) continue
    if (snapshot) snapshot = reduceThread(snapshot, { sessionRef: ref, event: item.event })
    lastSeq = item.seq
  }
  return { ...stream, snapshot, lastSeq }
}

/** ack 按会话合并上报：实时事件很密，逐条 ack 只会白占带宽。 */
const runtimeAckTimers = new Map<string, number>()
const runtimeAckSeqs = new Map<string, number>()

function scheduleRuntimeAck(ref: AgentSessionRef, seq: number): void {
  if (seq <= 0) return
  const key = sessionRefKey(ref)
  runtimeAckSeqs.set(key, seq)
  if (runtimeAckTimers.has(key)) return
  const timer = window.setTimeout(() => {
    runtimeAckTimers.delete(key)
    const value = runtimeAckSeqs.get(key) ?? 0
    runtimeAckSeqs.delete(key)
    if (value > 0) void client.request('agent.session.ack', { session: ref, seq: value }).catch(() => undefined)
  }, 1000)
  runtimeAckTimers.set(key, timer)
}

type RuntimeHistoryOutcome = 'complete' | 'needs-snapshot'

/**
 * 从 afterSeq 之后按页补拉历史并归约。
 * - 服务端水位按响应里的 lastSeq 前进：单帧预算会提前截断一页，不能用「不满 200 条」当结束。
 * - 事件日志在本地水位之后被压缩过（snapshotSeq > afterSeq）时，中间事件已不在日志里，改走快照。
 */
async function pullRuntimeHistory(set: (partial: Partial<AppState>) => void, get: () => AppState, ref: AgentSessionRef, afterSeq: number): Promise<RuntimeHistoryOutcome> {
  const key = sessionRefKey(ref)
  let cursor = afterSeq
  for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
    const page = (await client.request('agent.session.history', { session: ref, afterSeq: cursor, limit: 200 })) as {
      events?: AgentStoredEvent[]
      snapshotSeq?: number | null
      lastSeq?: number
    }
    if (pageIndex === 0 && typeof page.snapshotSeq === 'number' && page.snapshotSeq > afterSeq) return 'needs-snapshot'
    const events = (page.events ?? []).filter((item) => item && typeof item.seq === 'number')
    if (events.length === 0) return 'complete'
    const state = get()
    const stream = state.runtimeStreams[key]
    if (!stream) return 'complete'
    const next = applyRuntimeEvents(
      stream,
      ref,
      events.map((item) => ({ seq: item.seq, event: item.payload as AgentRuntimeEvent })),
    )
    set({
      runtimeStreams: { ...get().runtimeStreams, [key]: next },
      ...(next.snapshot ? { runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, next.snapshot.session)) } : {}),
    })
    scheduleRuntimeAck(ref, next.lastSeq)
    const nextCursor = Number(page.lastSeq ?? events[events.length - 1].seq)
    if (!Number.isFinite(nextCursor) || nextCursor <= cursor) return 'complete'
    cursor = nextCursor
  }
  // 积压超过单次补拉上限：直接换权威快照，避免留下看不见的空洞。
  return 'needs-snapshot'
}

/** 用权威快照替换正文；保留首屏装载期间缓冲的实时事件，交给 finishRuntimeBootstrap 补齐。 */
function applyRuntimeSnapshot(set: (partial: Partial<AppState>) => void, get: () => AppState, ref: AgentSessionRef, snapshot: AgentThreadSnapshot, lastSeq: number): void {
  const key = sessionRefKey(ref)
  const stream = get().runtimeStreams[key]
  set({
    runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, snapshot.session)),
    runtimeStreams: {
      ...get().runtimeStreams,
      [key]: { snapshot, status: 'ready', cached: false, lastSeq, buffered: stream?.buffered ?? [], bootstrapping: false },
    },
  })
}

/** 首屏装载结束：清缓冲，把装载期间到达的实时事件按 seq 补上。 */
function finishRuntimeBootstrap(set: (partial: Partial<AppState>) => void, get: () => AppState, ref: AgentSessionRef): void {
  const key = sessionRefKey(ref)
  const state = get()
  const stream = state.runtimeStreams[key]
  if (!stream) return
  const buffered = stream.buffered
  const flushed = applyRuntimeEvents({ ...stream, bootstrapping: false, buffered: [] }, ref, buffered)
  set({
    runtimeStreams: { ...get().runtimeStreams, [key]: { ...flushed, status: 'ready', cached: false, bootstrapping: false, buffered: [] } },
    ...(flushed.snapshot ? { runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, flushed.snapshot.session)) } : {}),
  })
  scheduleRuntimeAck(ref, flushed.lastSeq)
  scheduleRuntimeSessionsPersist(get)
}

/** 实时事件归约：未订阅的会话只更新列表元信息，不保留正文。 */
function applyRuntimeSessionEvent(set: (partial: Partial<AppState>) => void, get: () => AppState, ref: AgentSessionRef, seq: number, event: AgentRuntimeEvent): void {
  const state = get()
  const key = sessionRefKey(ref)
  const stream = state.runtimeStreams[key]
  const sessions = event.type === 'session-updated' ? orderRuntimeSessions(upsertRuntimeSession(state.runtimeSessions, event.session)) : state.runtimeSessions
  if (!stream) {
    if (sessions !== state.runtimeSessions) {
      set({ runtimeSessions: sessions })
      scheduleRuntimeSessionsPersist(get)
    }
    return
  }
  if (seq <= stream.lastSeq) return
  if (stream.bootstrapping) {
    set({ runtimeStreams: { ...state.runtimeStreams, [key]: { ...stream, buffered: [...stream.buffered, { seq, event }] } } })
    return
  }
  if (!stream.snapshot) {
    set({ runtimeStreams: { ...state.runtimeStreams, [key]: { ...stream, lastSeq: seq } } })
    return
  }
  const reduced = reduceThread(stream.snapshot, { sessionRef: ref, event })
  set({
    runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(sessions, reduced.session)),
    runtimeStreams: { ...state.runtimeStreams, [key]: { ...stream, snapshot: reduced, lastSeq: seq, status: 'ready', cached: false } },
  })
  if (event.type === 'session-updated') scheduleRuntimeSessionsPersist(get)
  scheduleRuntimeAck(ref, seq)
}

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
  }
}

async function replayIfNeeded(set: (partial: Partial<AppState>) => void, get: () => AppState): Promise<void> {
  const cursor = get().lastSeq
  if (cursor <= 0) return
  try {
    const result = await client.replayAfter(cursor)
    if (result.missed) {
      // 事件缓冲已丢：会话元信息可能与电脑侧脱节，整份对账一次目录。
      set({ notice: 'EVENT_BUFFER_MISSED' })
      void get().actions.loadRuntimeSessions({ all: true, force: true })
      return
    }
    for (const event of result.events) applyRemoteEvent(event, set, get)
    scheduleStreamPersist(get)
  } catch {
    // 重放失败时下一次快照会补齐；不打断连接。
  }
}

/** 分页快照：只 upsert，不删除；水位取第一页，后续页里的新消息按 id 合并。 */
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
    case 'agent.session-event': {
      const ref = data.sessionRef as AgentSessionRef | undefined
      const seq = Number(data.seq ?? 0)
      const event = data.event as AgentRuntimeEvent | undefined
      if (!ref?.sessionId || !event || !Number.isFinite(seq)) return
      applyRuntimeSessionEvent(set, get, ref, seq, event)
      return
    }
    case 'agent.session-snapshot': {
      const ref = data.sessionRef as AgentSessionRef | undefined
      const incoming = data.snapshot as AgentThreadSnapshot | undefined
      if (!ref?.sessionId || !incoming?.session) return
      const key = sessionRefKey(ref)
      const stream = state.runtimeStreams[key]
      const sessions = orderRuntimeSessions(upsertRuntimeSession(state.runtimeSessions, incoming.session))
      if (!stream) {
        set({ runtimeSessions: sessions })
        scheduleRuntimeSessionsPersist(get)
        return
      }
      // 旧快照不覆盖更新过的实时归约结果。
      if (stream.snapshot && stream.snapshot.session.updatedAt > incoming.session.updatedAt) {
        set({ runtimeSessions: sessions })
        scheduleRuntimeSessionsPersist(get)
        return
      }
      set({
        runtimeSessions: sessions,
        runtimeStreams: {
          ...state.runtimeStreams,
          [key]: { ...stream, snapshot: incoming, status: 'ready', ...(stream.bootstrapping ? {} : { buffered: [] }) },
        },
      })
      scheduleRuntimeSessionsPersist(get)
      return
    }
    case 'agent.session-resync': {
      const ref = data.sessionRef as AgentSessionRef | undefined
      if (!ref?.sessionId) return
      const afterSeq = Number(data.afterSeq ?? 0)
      void get().actions.resyncRuntimeSession(ref, Number.isFinite(afterSeq) ? afterSeq : 0)
      return
    }
    case 'agent.session-meta': {
      const meta = data.meta as AgentSessionMeta | undefined
      if (!meta?.ref?.sessionId) return
      const key = sessionRefKey(meta.ref)
      const stream = state.runtimeStreams[key]
      const sessions = orderRuntimeSessions(upsertRuntimeSession(state.runtimeSessions, meta))
      // 正在看的会话：新 meta 同时更新快照里的会话信息，运行态收尾不用等下一次正文事件。
      if (stream?.snapshot && meta.updatedAt >= stream.snapshot.session.updatedAt) {
        set({ runtimeSessions: sessions, runtimeStreams: { ...state.runtimeStreams, [key]: { ...stream, snapshot: { ...stream.snapshot, session: meta } } } })
        scheduleRuntimeSessionsPersist(get)
        return
      }
      set({ runtimeSessions: sessions })
      scheduleRuntimeSessionsPersist(get)
      return
    }
    case 'hostKey.announced':
      set({ notice: 'HOST_KEY_ROTATION_ANNOUNCED' })
      return
    default:
      return
  }
}
