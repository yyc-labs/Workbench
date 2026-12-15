import type { AgentRuntimeAgentInfo, AgentRuntimeEvent, AgentSessionMeta, AgentSessionRef, AgentStoredEvent, AgentThreadSnapshot } from 'workbench-agent-runtime'
import { createEmptyThread, reduceThread, sessionRefKey } from 'workbench-agent-runtime'
import { type PairingPayload, parsePairingPayload, type RemoteEvent } from 'workbench-remote-protocol'
import { create } from 'zustand'
import { prepareNotifications, showLocalNotice } from '../lib/notifications'
import { cacheRuntimeSnapshot, loadCachedRuntimeSnapshot } from '../lib/runtimeCache'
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
    /** 新建统一会话：可选目标 Agent（本机 / ACP），本机可带模型。 */
    createRuntimeSession: (projectId: string, options?: { title?: string; modelId?: string; agentId?: string }) => Promise<AgentSessionRef | null>
    /** 拉取电脑上的可选 Agent 清单（含 ACP 可用性）。 */
    loadRuntimeAgents: () => Promise<void>
    /** 记住新建会话选择的 Agent。 */
    selectRuntimeAgent: (agentId: string) => void
    /** 拉统一会话列表（native / ACP / transcript 三源合并）。 */
    loadRuntimeSessions: (options?: { append?: boolean; all?: boolean; includeRemote?: boolean; agentId?: string; projectId?: string | null }) => Promise<void>
    /** 下拉同步：重拉列表并刷新当前打开的会话。 */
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
          // 统一会话列表跟随项目/审批一起刷新。
          void get().actions.loadRuntimeSessions()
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
          return result.session.ref
        } catch (error) {
          set({ notice: error instanceof RemoteCallError && error.code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'send_failed' })
          return null
        }
      },

      loadRuntimeSessions: async (options) => {
        const append = options?.append === true
        const all = options?.all === true
        const includeRemote = options?.includeRemote ?? get().runtimeIncludeRemote
        if (get().status.status !== 'ready') {
          set({ runtimeSessionsLoaded: true })
          return
        }
        const maxPages = all ? 40 : 1
        // 单帧有 64KB 上限：ACP 会话元信息可能很大，超限就缩小页大小重试，而不是整页失败。
        let pageLimit = 50
        set({ runtimeSessionsLoading: true, ...(append ? {} : { runtimeSessionsCursor: null }) })
        try {
          for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
            const cursor = get().runtimeSessionsCursor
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
            // 重新拉目录时保留本机已经打开过的会话：ACP 远端历史不在 Repository 里，
            // 整表替换会把“手机上正开着的会话”从列表里冲掉。
            const base = pageIndex === 0 && !append ? get().runtimeSessions.filter((meta) => Boolean(get().runtimeStreams[sessionRefKey(meta.ref)]?.snapshot)) : get().runtimeSessions
            const merged = new Map<string, AgentSessionMeta>(base.map((meta) => [sessionRefKey(meta.ref), meta]))
            for (const meta of result.items ?? []) {
              if (!meta?.ref?.agentId || !meta.ref.sessionId) continue
              merged.set(sessionRefKey(meta.ref), meta)
            }
            set({
              runtimeSessions: orderRuntimeSessions([...merged.values()]),
              runtimeSessionsCursor: result.nextCursor ?? null,
              runtimeSessionsLoaded: true,
              runtimeIncludeRemote: includeRemote,
              runtimeError: '',
            })
            if (!result.nextCursor || (result.items ?? []).length === 0) break
          }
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
        await get().actions.loadRuntimeSessions({ all: true })
        await get().actions.resumeRuntimeSession()
      },

      openRuntimeSession: async (ref) => {
        const key = sessionRefKey(ref)
        const existing = get().runtimeStreams[key]
        // 缓存态不算“已就绪”：再次进入要重试远端，拿到最新正文后覆盖缓存。
        if (get().runtimeActiveKey === key && existing?.status === 'ready' && existing.snapshot && !existing.cached) return true
        const cachedMeta = get().runtimeSessions.find((item) => sessionRefKey(item.ref) === key) ?? null
        const restoreCached = async (): Promise<boolean> => {
          if (!store) return false
          const snapshot = await loadCachedRuntimeSnapshot(store, ref, cachedMeta).catch(() => null)
          if (!snapshot) return false
          set({
            runtimeActiveKey: key,
            runtimeError: '',
            runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, snapshot.session)),
            runtimeStreams: { ...get().runtimeStreams, [key]: { snapshot, status: 'ready', cached: true, lastSeq: 0, buffered: [], bootstrapping: false } },
          })
          return true
        }
        if (get().status.status !== 'ready') {
          if (await restoreCached()) return true
          set({ runtimeActiveKey: key, runtimeError: 'offline' })
          return false
        }
        const base: RuntimeStream = existing ?? { status: 'loading', lastSeq: 0, buffered: [], bootstrapping: false }
        set({
          runtimeActiveKey: key,
          runtimeError: '',
          runtimeStreams: { ...get().runtimeStreams, [key]: { ...base, status: 'loading', bootstrapping: true, buffered: [] } },
        })
        try {
          const subscribed = (await client.request('agent.session.subscribe', { session: ref, afterSeq: existing?.lastSeq ?? 0 })) as { session?: AgentSessionMeta; lastSeq?: number }
          const meta = subscribed.session ?? get().runtimeSessions.find((item) => sessionRefKey(item.ref) === key)
          if (!meta) throw new Error('Session was not found.')
          set({ runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, meta)) })
          // 已看过正文：只补 afterSeq 之后的事件，快照保持现状。
          if (existing?.snapshot && existing.lastSeq > 0) {
            await pullRuntimeHistory(set, get, ref, existing.lastSeq)
            finishRuntimeBootstrap(set, get, ref)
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
            if (store && replayed.snapshot) void cacheRuntimeSnapshot(store, replayed.snapshot).catch(() => undefined)
            finishRuntimeBootstrap(set, get, ref)
            return true
          }
          const loaded = (await client.request('agent.session.load', { session: ref })) as { snapshot?: AgentThreadSnapshot }
          if (!loaded.snapshot) throw new Error('Session snapshot is unavailable.')
          const buffered = get().runtimeStreams[key]?.buffered ?? []
          const serverSeq = Number(subscribed.lastSeq ?? 0)
          // 快照在订阅之后生成，已包含订阅水位之前的状态；缓冲里的事件只补快照之后的。
          const baseSeq = Math.max(existing?.lastSeq ?? 0, serverSeq, ...buffered.map((item) => item.seq))
          set({
            runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, loaded.snapshot.session)),
            runtimeStreams: {
              ...get().runtimeStreams,
              [key]: { snapshot: loaded.snapshot, status: 'ready', cached: false, lastSeq: baseSeq, buffered: [], bootstrapping: false },
            },
          })
          if (store) void cacheRuntimeSnapshot(store, loaded.snapshot).catch(() => undefined)
          scheduleRuntimeAck(ref, baseSeq)
          return true
        } catch (error) {
          if (await restoreCached()) return true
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
          set({
            runtimeSessions: orderRuntimeSessions(upsertRuntimeSession(get().runtimeSessions, loaded.snapshot.session)),
            runtimeStreams: {
              ...get().runtimeStreams,
              [key]: { snapshot: loaded.snapshot, status: 'ready', cached: false, lastSeq: baseSeq, buffered: [], bootstrapping: false },
            },
            runtimeError: '',
          })
          if (store) void cacheRuntimeSnapshot(store, loaded.snapshot).catch(() => undefined)
          scheduleRuntimeAck(ref, baseSeq)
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
          await pullRuntimeHistory(set, get, ref, Math.max(afterSeq, stream.lastSeq))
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
          await client.request('agent.session.subscribe', { session: ref, afterSeq: stream?.lastSeq ?? 0 })
          if (stream?.snapshot && (stream.lastSeq ?? 0) > 0) await pullRuntimeHistory(set, get, ref, stream.lastSeq)
          else await get().actions.openRuntimeSession(ref)
          finishRuntimeBootstrap(set, get, ref)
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
        set({ projects: [], projectFolders: [], projectTags: [], projectsLoaded: false, recentFiles: [], stats: await store.stats() })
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

/** 从 afterSeq 之后按页补拉历史并归约；每页 200 条，最多 10 页防止异常游标。 */
async function pullRuntimeHistory(set: (partial: Partial<AppState>) => void, get: () => AppState, ref: AgentSessionRef, afterSeq: number): Promise<void> {
  const key = sessionRefKey(ref)
  let cursor = afterSeq
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const page = (await client.request('agent.session.history', { session: ref, afterSeq: cursor, limit: 200 })) as { events?: AgentStoredEvent[] }
    const events = (page.events ?? []).filter((item) => item && typeof item.seq === 'number')
    if (events.length === 0) return
    const state = get()
    const stream = state.runtimeStreams[key]
    if (!stream) return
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
    cursor = events[events.length - 1].seq
    if (events.length < 200) return
  }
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
}

/** 实时事件归约：未订阅的会话只更新列表元信息，不保留正文。 */
function applyRuntimeSessionEvent(set: (partial: Partial<AppState>) => void, get: () => AppState, ref: AgentSessionRef, seq: number, event: AgentRuntimeEvent): void {
  const state = get()
  const key = sessionRefKey(ref)
  const stream = state.runtimeStreams[key]
  const sessions = event.type === 'session-updated' ? orderRuntimeSessions(upsertRuntimeSession(state.runtimeSessions, event.session)) : state.runtimeSessions
  if (!stream) {
    if (sessions !== state.runtimeSessions) set({ runtimeSessions: sessions })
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
      // 统一会话以订阅/快照自行补齐；这里只提示错过了全局审批事件，刷新列表即可恢复。
      set({ notice: 'EVENT_BUFFER_MISSED' })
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
        return
      }
      // 旧快照不覆盖更新过的实时归约结果。
      if (stream.snapshot && stream.snapshot.session.updatedAt > incoming.session.updatedAt) {
        set({ runtimeSessions: sessions })
        return
      }
      set({
        runtimeSessions: sessions,
        runtimeStreams: {
          ...state.runtimeStreams,
          [key]: { ...stream, snapshot: incoming, status: 'ready', ...(stream.bootstrapping ? {} : { buffered: [] }) },
        },
      })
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
        return
      }
      set({ runtimeSessions: sessions })
      return
    }
    case 'hostKey.announced':
      set({ notice: 'HOST_KEY_ROTATION_ANNOUNCED' })
      return
    default:
      return
  }
}
