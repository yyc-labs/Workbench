import { type PairingPayload, parsePairingPayload, type RemoteEvent } from 'workbench-remote-protocol'
import { create } from 'zustand'
import { formatSpend, type RunAnchor, statusLabel } from '../lib/format'
import { createUuid } from '../lib/uuid'
import { createLocalStore } from '../services/local-store'
import type { CachedMessage, CachedProject, CachedRun, CachedThread, LocalStore, RecentFileEntry, StoreStats } from '../services/local-store/types'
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
    sendPrompt: (projectId: string, threadId: string | null, prompt: string) => Promise<string | null>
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

/** 会话目录超过单帧上限，按 (updatedAt, id) 游标逐页取元信息；正文仍由 openThread 按需拉。 */
const THREADS_PAGE_SIZE = 100
const THREADS_MAX_PAGES = 20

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

/**
 * 「需要连接电脑」类提示只在离线时才有意义：已经连上了还说这句话是自相矛盾的。
 * 每个断线周期内同一条只提醒一次，重新连上后清空，下次断线再提醒一次。
 */
const shownConnectHints = new Set<string>()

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
          // 三个请求互相独立：其中一个慢或失败不能连累另外两个，否则列表会一直空着。
          const [projectsResult, threadsResult, approvalsResult] = await Promise.allSettled([
            client.request('project.list', {}) as Promise<{ projects: RemoteProject[]; folders?: RemoteProjectFolder[]; tags?: RemoteProjectTag[] }>,
            fetchAllThreadPages(),
            client.request('approval.list', {}) as Promise<{ requests: ApprovalView[] }>,
          ])
          const patch: Partial<AppState> = { projectsLoaded: true }
          if (projectsResult.status === 'fulfilled') {
            patch.projects = projectsResult.value.projects ?? []
            patch.projectFolders = projectsResult.value.folders ?? []
            patch.projectTags = projectsResult.value.tags ?? []
          }
          if (threadsResult.status === 'fulfilled') patch.threads = sortThreads(threadsResult.value)
          if (approvalsResult.status === 'fulfilled') patch.approvals = sortApprovals(approvalsResult.value.requests ?? [])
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

      sendPrompt: async (projectId: string, threadId: string | null, prompt: string) => {
        try {
          const result = (threadId ? await client.request('agent.send', { projectId, threadId, prompt }) : await client.request('agent.create', { projectId, prompt })) as { runId?: string; threadId?: string }
          if (!result?.runId || !result.threadId) return null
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
          const sentAt = Date.now()
          set((state) => ({
            runThread: { ...state.runThread, [result.runId as string]: result.threadId as string },
            activeRunByThread: { ...state.activeRunByThread, [result.threadId as string]: result.runId as string },
            // 这一轮是自己在手机上发起的：当场记下开始时间，运行卡片的计时从发送那一刻开始跑，
            // 不必等主机的下一条状态事件。
            runAnchors: { ...state.runAnchors, [result.threadId as string]: { runId: result.runId as string, startedAt: sentAt, seenAt: sentAt } },
          }))
          return result.threadId
        } catch (error) {
          set({ notice: error instanceof RemoteCallError ? error.message : 'send_failed' })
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
          set({ notice: error instanceof RemoteCallError ? error.message : 'approval_failed' })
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
        set({ messagesByThread: {}, threads: [], deltas: {}, runAnchors: {}, projects: [], projectFolders: [], projectTags: [], projectsLoaded: false, recentFiles: [], stats: await store.stats() })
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
  tool?: { name: string; status: string; summary?: string; target?: string; detail?: string; durationMs?: number; errorCode?: string }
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

function sortThreads(threads: RemoteThread[]): RemoteThread[] {
  return [...threads].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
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
      setThreadMapping(runId, threadId)
      set({
        threads: updateThread(state.threads, projectId, threadId, (thread) => ({
          ...thread,
          status,
          updatedAt: now,
          lastRunId: runId,
          // 终态清掉：运行卡片消失后不该再残留上一轮的开始时间。
          activeRunStartedAt: active ? startedAt || (thread.activeRunStartedAt ?? null) : null,
        })),
        activeRunByThread: active ? { ...state.activeRunByThread, [threadId]: runId } : omitKey(state.activeRunByThread, threadId),
        runAnchors: active ? { ...state.runAnchors, [threadId]: anchor } : omitKey(state.runAnchors, threadId),
        // 终态后这一轮的正文已经由 message 事件落库；残留的流式碎片留在内存里只会变成关不掉的「幽灵打字」。
        ...(TERMINAL_RUN_STATUSES.has(status) ? { deltas: withoutRunDeltas(state.deltas, runId) } : {}),
      })
      if (!TERMINAL_RUN_STATUSES.has(status)) return
      // 收尾「推送」：这一轮结束后把花费一起报出来（手机不连桌面时也算不了钱，所以金额由桌面算好）。
      // 先拉一次摘要拿到最新花费，再弹提示；拉不到就只报状态，不让提示卡掉。
      const title = state.threads.find((thread) => thread.projectId === projectId && thread.id === threadId)?.title ?? ''
      void (async () => {
        await refreshThreadSpends(projectId, set, get)
        const latest = get().threads.find((thread) => thread.projectId === projectId && thread.id === threadId)
        const amount = formatSpend(latest?.spend)
        set({ notice: `「${title || '会话'}」${statusLabel(status)}${amount ? ` · ${amount}` : ''}` })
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
