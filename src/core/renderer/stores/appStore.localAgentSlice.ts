import type { StateCreator } from 'zustand'
import { type LocalAgentRunDetail, type LocalAgentRunEvent, type LocalAgentRunStatus, type LocalAgentRunSummary, type LocalAgentStartRunRequest, type LocalAgentStartRunResult, type LocalAgentUndoResult, normalizeLocalAgentConfig } from '../../shared/localAgent/types'
import { loadPersistedAgentSendQueue, persistAgentSendQueue } from '../lib/agentSendQueueStorage'
import type { AppState } from './appStore.types'

export type LocalAgentSlice = Pick<
  AppState,
  | 'localAgentConfig'
  | 'localAgentRuns'
  | 'localAgentRunsByProjectId'
  | 'localAgentArchivedThreads'
  | 'localAgentArchivedLoaded'
  | 'localAgentThreadTurns'
  | 'localAgentThreadKey'
  | 'localAgentBusyProjectId'
  | 'localAgentQueueByProjectId'
  | 'localAgentCompressProgress'
  | 'localAgentPendingMessages'
  | 'localAgentRetryByRunId'
  | 'localAgentCommandRules'
  | 'localAgentCommandRulesFile'
  | 'localAgentCommandRulesProjectId'
  | 'localAgentCommandSuggestions'
  | 'enqueueLocalAgentMessage'
  | 'prependLocalAgentMessage'
  | 'moveLocalAgentQueuedMessage'
  | 'removeLocalAgentQueuedMessage'
  | 'takeLocalAgentQueuedMessage'
  | 'updateLocalAgentQueuedMessage'
  | 'loadLocalAgentConfig'
  | 'saveLocalAgentConfig'
  | 'importLocalAgentModels'
  | 'loadLocalAgentRuns'
  | 'loadLocalAgentThread'
  | 'renameLocalAgentThread'
  | 'loadLocalAgentArchivedThreads'
  | 'setLocalAgentThreadArchived'
  | 'deleteLocalAgentThread'
  | 'deleteLocalAgentRun'
  | 'startLocalAgentRun'
  | 'cancelLocalAgentRun'
  | 'steerLocalAgentRun'
  | 'refreshLocalAgentQueue'
  | 'removeQueuedLocalAgentRun'
  | 'promoteQueuedLocalAgentRun'
  | 'compressLocalAgentContext'
  | 'undoLocalAgentRun'
  | 'loadLocalAgentCommandRules'
  | 'addLocalAgentCommandRules'
  | 'removeLocalAgentCommandRule'
  | 'dismissLocalAgentCommandSuggestions'
  | 'applyLocalAgentEvent'
  | 'clearLocalAgentThread'
>

export function localAgentThreadKey(projectId: string, threadId: string): string {
  return `${projectId}:${threadId}`
}

/**
 * renderer 侧列表上限。run 摘要与轮次以前只增不裁，长会话（几百轮）项目下会一直常驻，
 * 连带让依赖它们的 memo 越来越重；这里只保留最近的若干条，
 * 更早的历史仍在磁盘上，需要时由主进程重新读取。
 */
const MAX_LOCAL_AGENT_RUNS = 300
/** 单个会话保留的轮次上限（按 startedAt 升序取末尾）。 */
const MAX_LOCAL_AGENT_THREAD_TURNS = 80

function capRunList(list: LocalAgentRunSummary[]): LocalAgentRunSummary[] {
  return list.length <= MAX_LOCAL_AGENT_RUNS ? list : list.slice(0, MAX_LOCAL_AGENT_RUNS)
}

function capThreadTurns(turns: LocalAgentRunDetail[]): LocalAgentRunDetail[] {
  return turns.length <= MAX_LOCAL_AGENT_THREAD_TURNS ? turns : turns.slice(-MAX_LOCAL_AGENT_THREAD_TURNS)
}

/** 输入框待发送队列与线程共用同一个 key，页面层不用再拼一次。 */
export const localAgentPendingKey = localAgentThreadKey

function isFinalStatus(status: LocalAgentRunStatus): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled' || status === 'undone' || status === 'stalled'
}

/** 终态之外还会继续产出（工具/正文还在流式）的状态：重拉线程前要先确认没有这类轮次在跑。 */
function isActiveStatus(status: LocalAgentRunStatus): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying'
}

/**
 * 一轮跑完后重拉当前会话的防抖窗口：终态事件可能连着来（失败→重试收尾、队列接续），
 * 合并成一次磁盘读取即可。
 */
const THREAD_REFRESH_DEBOUNCE_MS = 120

/** 全局只留一条待执行的重拉任务：同一时刻在看的会话也只有一个。 */
let threadRefreshTimer: ReturnType<typeof setTimeout> | null = null

function scheduleThreadRefresh(refresh: () => void): void {
  if (threadRefreshTimer !== null) clearTimeout(threadRefreshTimer)
  threadRefreshTimer = setTimeout(() => {
    threadRefreshTimer = null
    refresh()
  }, THREAD_REFRESH_DEBOUNCE_MS)
}

/**
 * 由远程设备（手机配对连接）或另一个窗口发起的 run 不经过本窗口的 startLocalAgentRun，
 * 渲染层手里没有它的轮次；applyLocalAgentEvent 只按 runId 打补丁，未知 run 的状态事件会被整条丢掉，
 * 页面于是停在上一轮的非运行态——状态环不转、停止按钮不出现、点停止也没反应，
 * 直到用户在本窗口再发一条消息（startLocalAgentRun 会重拉会话）才恢复。
 * 收到「本地还没接上的 run」的进行中状态时，补拉运行列表和正在看的会话。
 */
const EXTERNAL_RUN_SYNC_INTERVAL_MS = 1500
const EXTERNAL_RUN_SYNC_TRACK_LIMIT = 200
const externalRunSyncAt = new Map<string, number>()

function syncExternalRun(get: () => AppState, event: Extract<LocalAgentRunEvent, { kind: 'status' }>): void {
  // 终态不必再接：本地没有这一轮就没有要收尾的卡片，正文留给下次打开会话时读取。
  if (isFinalStatus(event.status)) return
  const state = get()
  const threadId = event.threadId ?? event.runId
  const knownInRuns = state.localAgentRuns.some((run) => run.id === event.runId) || (state.localAgentRunsByProjectId[event.projectId] ?? []).some((run) => run.id === event.runId)
  const knownInTurns = state.localAgentThreadTurns.some((turn) => turn.summary.id === event.runId)
  // 两份状态各自看：运行列表可能被刷新过而会话正文没跟上（反过来也一样），两处都要接上。
  const needsRuns = !knownInRuns
  const needsThread = !knownInTurns && state.localAgentThreadKey === localAgentThreadKey(event.projectId, threadId)
  if (!needsRuns && !needsThread) return
  const now = Date.now()
  const last = externalRunSyncAt.get(event.runId)
  // 状态事件每步一次、很密；按 run 限流，等磁盘上真的出现这一轮时自然接上。
  if (last !== undefined && now - last < EXTERNAL_RUN_SYNC_INTERVAL_MS) return
  externalRunSyncAt.set(event.runId, now)
  if (externalRunSyncAt.size > EXTERNAL_RUN_SYNC_TRACK_LIMIT) {
    for (const [runId, at] of externalRunSyncAt) {
      if (now - at > EXTERNAL_RUN_SYNC_INTERVAL_MS * 10) externalRunSyncAt.delete(runId)
    }
  }
  if (needsRuns) void state.loadLocalAgentRuns(event.projectId).catch(() => undefined)
  if (!needsThread) return
  // 正在看的会话若已有活跃轮次就不重拉：磁盘快照会盖掉正在增长的内容。
  if (state.localAgentThreadTurns.some((turn) => isActiveStatus(turn.summary.status))) return
  void state.loadLocalAgentThread(event.projectId, threadId).catch(() => undefined)
}

function patchSummary(summary: LocalAgentRunSummary, patch: Partial<LocalAgentRunSummary>): LocalAgentRunSummary {
  return { ...summary, ...patch }
}

function patchRunList(list: LocalAgentRunSummary[], runId: string, patch: Partial<LocalAgentRunSummary>): LocalAgentRunSummary[] {
  let changed = false
  const next = list.map((summary) => {
    if (summary.id !== runId) return summary
    changed = true
    return patchSummary(summary, patch)
  })
  return changed ? next : list
}

/** 运行列表按开始时间倒序截断；同一轮被重复广播（发起窗口 + 其它窗口）时只替换摘要，不重复入列。 */
function upsertRunSummary(list: LocalAgentRunSummary[], summary: LocalAgentRunSummary): LocalAgentRunSummary[] {
  const exists = list.some((run) => run.id === summary.id)
  const merged = exists ? list.map((run) => (run.id === summary.id ? { ...run, ...summary } : run)) : [summary, ...list]
  return capRunList(merged.sort((a, b) => b.startedAt - a.startedAt))
}

function mergeProjectRuns(allRuns: LocalAgentRunSummary[], projectId: string, projectRuns: LocalAgentRunSummary[]): LocalAgentRunSummary[] {
  const merged = [...projectRuns, ...allRuns.filter((summary) => summary.projectId !== projectId)].sort((a, b) => b.startedAt - a.startedAt)
  return capRunList(merged)
}

function patchThreadTurns(turns: LocalAgentRunDetail[], runId: string, patch: Partial<LocalAgentRunSummary>): LocalAgentRunDetail[] {
  let changed = false
  const next = turns.map((turn) => {
    if (turn.summary.id !== runId) return turn
    changed = true
    return { ...turn, summary: patchSummary(turn.summary, patch) }
  })
  return changed ? next : turns
}

/** 会话里还没有这一轮时补一个只有摘要的空轮（正文随后由 message / message-delta 事件填入）；已有则只更新摘要。 */
function upsertThreadTurn(turns: LocalAgentRunDetail[], summary: LocalAgentRunSummary): LocalAgentRunDetail[] {
  if (turns.some((turn) => turn.summary.id === summary.id)) return patchThreadTurns(turns, summary.id, summary)
  const next = [...turns, { summary, messages: [], changes: [], journal: [] }]
  return capThreadTurns(next.sort((a, b) => a.summary.startedAt - b.summary.startedAt))
}

function upsertThreadMessage(turns: LocalAgentRunDetail[], runId: string, message: LocalAgentRunDetail['messages'][number]): LocalAgentRunDetail[] {
  let changed = false
  const next = turns.map((turn) => {
    if (turn.summary.id !== runId) return turn
    changed = true
    const index = turn.messages.findIndex((item) => item.id === message.id)
    const messages = index >= 0 ? turn.messages.map((item, itemIndex) => (itemIndex === index ? message : item)) : [...turn.messages, message]
    return { ...turn, messages }
  })
  return changed ? next : turns
}

type StreamingMessageEvent = Extract<LocalAgentRunEvent, { kind: 'message-delta' }>

/** 流式快照整条覆盖：中途挂载页面或丢事件也不会拼错文本，结束时由 message 事件再收敛一次。 */
function patchStreamingMessage(turns: LocalAgentRunDetail[], runId: string, event: StreamingMessageEvent): LocalAgentRunDetail[] {
  let changed = false
  const next = turns.map((turn) => {
    if (turn.summary.id !== runId) return turn
    changed = true
    const index = turn.messages.findIndex((item) => item.id === event.messageId)
    const patch: Partial<LocalAgentRunDetail['messages'][number]> = {
      content: event.content,
      reasoning: event.reasoning || undefined,
      stream: event.tool ? { ...event.tool } : undefined,
    }
    const messages =
      index >= 0 ? turn.messages.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)) : [...turn.messages, { id: event.messageId, role: 'assistant' as const, at: event.at, content: event.content, reasoning: event.reasoning || undefined, stream: event.tool ? { ...event.tool } : undefined }]
    return { ...turn, messages }
  })
  return changed ? next : turns
}

function statusPatchFromEvent(event: Extract<LocalAgentRunEvent, { kind: 'status' }>): Partial<LocalAgentRunSummary> {
  const patch: Partial<LocalAgentRunSummary> = { status: event.status }
  if (typeof event.step === 'number') patch.step = event.step
  if (event.error !== undefined) patch.error = event.error
  if (event.errorCode !== undefined) patch.errorCode = event.errorCode
  if (typeof event.retryAttempts === 'number') patch.retryAttempts = event.retryAttempts
  if (typeof event.changeCount === 'number') patch.changeCount = event.changeCount
  if (event.contextTokens !== undefined) patch.contextTokens = event.contextTokens
  if (event.contextBreakdown !== undefined) patch.contextBreakdown = event.contextBreakdown
  if (typeof event.sentMessages === 'number') patch.sentMessages = event.sentMessages
  if (typeof event.totalMessages === 'number') patch.totalMessages = event.totalMessages
  if (isFinalStatus(event.status)) patch.pendingApproval = undefined
  if (isFinalStatus(event.status) && event.status !== 'undone') patch.endedAt = Date.now()
  return patch
}

export const createLocalAgentSlice: StateCreator<AppState, [], [], LocalAgentSlice> = (set, get) => ({
  localAgentConfig: normalizeLocalAgentConfig(undefined),
  localAgentRuns: [],
  localAgentRunsByProjectId: {},
  localAgentArchivedThreads: [],
  localAgentArchivedLoaded: false,
  localAgentThreadTurns: [],
  localAgentThreadKey: null,
  localAgentBusyProjectId: null,
  localAgentQueueByProjectId: {},
  localAgentCompressProgress: null,
  localAgentPendingMessages: loadPersistedAgentSendQueue(),
  localAgentRetryByRunId: {},
  localAgentCommandRules: [],
  localAgentCommandRulesFile: '',
  localAgentCommandRulesProjectId: null,
  localAgentCommandSuggestions: {},

  loadLocalAgentConfig: async () => {
    const config = await window.electronAPI.getLocalAgentConfig()
    set((state) => ({ localAgentConfig: config, config: { ...state.config, localAgent: config } }))
    return config
  },

  saveLocalAgentConfig: async (config) => {
    const saved = await window.electronAPI.saveLocalAgentConfig(config)
    set((state) => ({ localAgentConfig: saved, config: { ...state.config, localAgent: saved } }))
    return saved
  },

  importLocalAgentModels: async (source) => {
    const result = await window.electronAPI.importLocalAgentModels(source)
    set((state) => ({ localAgentConfig: result.config, config: { ...state.config, localAgent: result.config } }))
    return result
  },

  loadLocalAgentRuns: async (projectId) => {
    const runs = await window.electronAPI.listLocalAgentRuns(projectId)
    if (projectId) {
      set((state) => ({
        localAgentRunsByProjectId: { ...state.localAgentRunsByProjectId, [projectId]: capRunList(runs) },
        localAgentRuns: mergeProjectRuns(state.localAgentRuns, projectId, runs),
      }))
    } else {
      set({ localAgentRuns: capRunList(runs) })
    }
    return runs
  },

  loadLocalAgentThread: async (projectId, threadId) => {
    const turns = capThreadTurns(await window.electronAPI.getLocalAgentThread(projectId, threadId))
    set({ localAgentThreadTurns: turns, localAgentThreadKey: localAgentThreadKey(projectId, threadId) })
    return turns
  },

  renameLocalAgentThread: async (projectId, threadId, title) => {
    const result = await window.electronAPI.renameLocalAgentThread(projectId, threadId, title)
    if (result.ok) {
      await get()
        .loadLocalAgentRuns(projectId)
        .catch(() => undefined)
    }
    return result
  },

  /** 归档索引：锚点仍以主进程磁盘为准，成功后回写 store 并标记已拉取。 */
  loadLocalAgentArchivedThreads: async (projectId) => {
    try {
      const archived = await window.electronAPI.listLocalAgentArchivedThreads(projectId)
      set({ localAgentArchivedThreads: archived, localAgentArchivedLoaded: true })
      return archived
    } catch {
      // 索引读失败不应把「恢复上次会话」永久卡在未就绪：按没有归档处理。
      set({ localAgentArchivedLoaded: true })
      return []
    }
  },

  /**
   * 归档/恢复会话：只动归档索引。归档成功后顺便重拉会话列表，
   * 让页面其它入口（项目展开列表、搜索结果）也立刻看不见它。
   */
  setLocalAgentThreadArchived: async (projectId, threadId, archived) => {
    const result = await window.electronAPI.setLocalAgentThreadArchived(projectId, threadId, archived)
    if (!result.ok) return result
    await get()
      .loadLocalAgentArchivedThreads()
      .catch(() => undefined)
    return result
  },

  /** 删除会话（当前策略下主进程拒删并返回 delete-disabled）：成功后列表与归档索引一起重拉，会话正文由页面决定是否回到新建态。 */
  deleteLocalAgentThread: async (projectId, threadId) => {
    const result = await window.electronAPI.deleteLocalAgentThread(projectId, threadId)
    if (!result.ok) return result
    await Promise.all([
      get()
        .loadLocalAgentRuns(projectId)
        .catch(() => undefined),
      get()
        .loadLocalAgentArchivedThreads()
        .catch(() => undefined),
    ])
    if (get().localAgentThreadKey === localAgentThreadKey(projectId, threadId)) get().clearLocalAgentThread()
    return result
  },

  /** 删除单轮（当前策略下主进程拒删并返回 delete-disabled）：重拉会话列表；当前正在看这个会话时按会话是否已删分别收敛正文。 */
  deleteLocalAgentRun: async (projectId, runId) => {
    const result = await window.electronAPI.deleteLocalAgentRun(projectId, runId)
    if (!result.ok) return result
    await get()
      .loadLocalAgentRuns(projectId)
      .catch(() => undefined)
    if (result.threadId && get().localAgentThreadKey === localAgentThreadKey(projectId, result.threadId)) {
      if (result.threadDeleted) get().clearLocalAgentThread()
      else
        await get()
          .loadLocalAgentThread(projectId, result.threadId)
          .catch(() => undefined)
    }
    return result
  },

  startLocalAgentRun: async (request: LocalAgentStartRunRequest, options?: { loadThread?: boolean }): Promise<LocalAgentStartRunResult> => {
    set({ localAgentBusyProjectId: request.projectId })
    try {
      const result = await window.electronAPI.startLocalAgentRun(request)
      if (result.ok) {
        // 后台派发（输入框队列）只在目标线程正被查看时才加载它，避免抢占当前对话视图。
        const viewed = get().localAgentThreadKey === localAgentThreadKey(request.projectId, result.threadId)
        if (options?.loadThread !== false || viewed) await get().loadLocalAgentThread(request.projectId, result.threadId)
        void get().loadLocalAgentRuns(request.projectId)
      }
      return result
    } finally {
      set({ localAgentBusyProjectId: null })
    }
  },

  cancelLocalAgentRun: async (projectId, runId) => {
    return await window.electronAPI.cancelLocalAgentRun(projectId, runId)
  },

  steerLocalAgentRun: async (projectId, runId, input) => {
    return await window.electronAPI.steerLocalAgentRun(projectId, runId, input)
  },

  enqueueLocalAgentMessage: (message) => {
    const key = localAgentPendingKey(message.projectId, message.threadId)
    const pending = get().localAgentPendingMessages
    const next = { ...pending, [key]: [...(pending[key] ?? []), message] }
    set({ localAgentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  prependLocalAgentMessage: (message) => {
    const key = localAgentPendingKey(message.projectId, message.threadId)
    const pending = get().localAgentPendingMessages
    const next = { ...pending, [key]: [message, ...(pending[key] ?? [])] }
    set({ localAgentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  moveLocalAgentQueuedMessage: (key, fromId, toId) => {
    const pending = get().localAgentPendingMessages
    const list = pending[key]
    if (!list) return
    const from = list.findIndex((item) => item.id === fromId)
    const to = list.findIndex((item) => item.id === toId)
    if (from < 0 || to < 0 || from === to) return
    const nextList = [...list]
    const [moved] = nextList.splice(from, 1)
    nextList.splice(to, 0, moved)
    const next = { ...pending, [key]: nextList }
    set({ localAgentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  removeLocalAgentQueuedMessage: (key, id) => {
    const pending = get().localAgentPendingMessages
    const list = pending[key]
    if (!list) return
    const nextList = list.filter((item) => item.id !== id)
    const next = { ...pending }
    if (nextList.length > 0) next[key] = nextList
    else delete next[key]
    set({ localAgentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  takeLocalAgentQueuedMessage: (key) => {
    const head = get().localAgentPendingMessages[key]?.[0]
    if (!head) return null
    get().removeLocalAgentQueuedMessage(key, head.id)
    return head
  },

  updateLocalAgentQueuedMessage: (key, id, patch) => {
    const pending = get().localAgentPendingMessages
    const list = pending[key]
    if (!list) return
    const next = { ...pending, [key]: list.map((item) => (item.id === id ? { ...item, ...patch } : item)) }
    set({ localAgentPendingMessages: next })
    persistAgentSendQueue(next)
  },

  refreshLocalAgentQueue: async (projectId) => {
    const queue = await window.electronAPI.listLocalAgentQueued(projectId)
    set((state) => ({ localAgentQueueByProjectId: { ...state.localAgentQueueByProjectId, [projectId]: queue } }))
    return queue
  },

  removeQueuedLocalAgentRun: async (projectId, runId) => {
    const result = await window.electronAPI.removeLocalAgentQueued(projectId, runId)
    if (result.ok) {
      await Promise.all([get().refreshLocalAgentQueue(projectId), get().loadLocalAgentRuns(projectId)]).catch(() => undefined)
    }
    return result
  },

  promoteQueuedLocalAgentRun: async (projectId, runId) => {
    const result = await window.electronAPI.promoteLocalAgentQueued(projectId, runId)
    if (result.ok)
      await get()
        .refreshLocalAgentQueue(projectId)
        .catch(() => undefined)
    return result
  },

  compressLocalAgentContext: async (projectId, threadId) => {
    set({ localAgentCompressProgress: null })
    try {
      const result = await window.electronAPI.compressLocalAgentContext(projectId, threadId)
      if (result.ok) await Promise.all([get().loadLocalAgentThread(projectId, threadId), get().loadLocalAgentRuns(projectId)])
      return result
    } finally {
      set({ localAgentCompressProgress: null })
    }
  },

  undoLocalAgentRun: async (projectId, runId): Promise<LocalAgentUndoResult> => {
    const result = await window.electronAPI.undoLocalAgentRun(projectId, runId)
    if (result.ok) {
      set((state) => {
        const patch: Partial<LocalAgentRunSummary> = { status: 'undone', undoneAt: Date.now() }
        return {
          localAgentThreadTurns: patchThreadTurns(state.localAgentThreadTurns, runId, patch),
          localAgentRuns: patchRunList(state.localAgentRuns, runId, patch),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [projectId]: patchRunList(state.localAgentRunsByProjectId[projectId] ?? [], runId, patch),
          },
        }
      })
    }
    return result
  },

  /** 项目命令规则：列表与文件路径都回写 store，设置区与审批卡共用同一份。 */
  loadLocalAgentCommandRules: async (projectId) => {
    try {
      const result = await window.electronAPI.listLocalAgentCommandRules(projectId)
      set({ localAgentCommandRules: result.rules, localAgentCommandRulesFile: result.file, localAgentCommandRulesProjectId: projectId })
      return result.rules
    } catch {
      set({ localAgentCommandRules: [], localAgentCommandRulesProjectId: projectId })
      return []
    }
  },

  addLocalAgentCommandRules: async (projectId, rules) => {
    const next = await window.electronAPI.addLocalAgentCommandRules(projectId, rules)
    set((state) => ({ localAgentCommandRules: next, ...(state.localAgentCommandRulesProjectId === projectId ? {} : { localAgentCommandRulesProjectId: projectId }) }))
    return next
  },

  removeLocalAgentCommandRule: async (projectId, pattern) => {
    const next = await window.electronAPI.removeLocalAgentCommandRule(projectId, pattern)
    set({ localAgentCommandRules: next })
    return next
  },

  /** 用户点「不用了」：只丢掉这条 run 的建议，不写文件。 */
  dismissLocalAgentCommandSuggestions: (runId) =>
    set((state) => {
      if (!(runId in state.localAgentCommandSuggestions)) return {}
      const next = { ...state.localAgentCommandSuggestions }
      delete next[runId]
      return { localAgentCommandSuggestions: next }
    }),

  applyLocalAgentEvent: (event) => {
    // 一轮跑完就重拉一次正在看的会话：改动明细只落在磁盘（状态事件只带 changeCount），
    // 不重拉的话对话末尾的改动大卡片要等下一次发送触发 loadLocalAgentThread 才补出来，
    // 那一轮结束时卡片是缺席的。
    if (event.kind === 'status' && isFinalStatus(event.status)) {
      const threadId = event.threadId ?? event.runId
      const key = localAgentThreadKey(event.projectId, threadId)
      if (get().localAgentThreadKey === key) {
        scheduleThreadRefresh(() => {
          const state = get()
          // 期间切换了会话（或离开页面清空了线程）：这次重拉已经没有意义。
          if (state.localAgentThreadKey !== key) return
          // 队列里的下一轮已经开跑：让它自己的终态收尾，别用磁盘快照盖掉正在流式的内容。
          if (state.localAgentThreadTurns.some((turn) => isActiveStatus(turn.summary.status))) return
          void state.loadLocalAgentThread(event.projectId, threadId).catch(() => undefined)
        })
      }
    }
    // 远程（手机）/另一窗口发起的 run：先把这一轮接进本地状态，下面的补丁才不会全落在未知 runId 上。
    if (event.kind === 'status') syncExternalRun(get, event)
    set((state) => {
      const threadProjectId = state.localAgentThreadTurns[0]?.summary.projectId ?? null
      const threadMatches = threadProjectId === event.projectId

      if (event.kind === 'run-started') {
        // 远程设备（手机）或另一个窗口发起的 run：主进程把已落盘的摘要广播过来，这里原地补出这一轮，
        // 不做磁盘读取；正文由随后的 message / message-delta 事件按 runId 填进来。
        const sameThread = state.localAgentThreadKey === localAgentThreadKey(event.projectId, event.threadId)
        return {
          localAgentRuns: upsertRunSummary(state.localAgentRuns, event.summary),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [event.projectId]: upsertRunSummary(state.localAgentRunsByProjectId[event.projectId] ?? [], event.summary),
          },
          localAgentThreadTurns: sameThread ? upsertThreadTurn(state.localAgentThreadTurns, event.summary) : state.localAgentThreadTurns,
        }
      }

      if (event.kind === 'compress-progress') {
        return { localAgentCompressProgress: { projectId: event.projectId, threadId: event.threadId, content: event.content } }
      }

      if (event.kind === 'retry') {
        return {
          localAgentRetryByRunId: {
            ...state.localAgentRetryByRunId,
            [event.runId]: {
              attempt: event.attempt,
              maxRetries: event.maxRetries,
              delayMs: event.delayMs,
              errorCode: event.errorCode,
              until: event.delayMs > 0 ? Date.now() + event.delayMs : null,
            },
          },
        }
      }
      if (event.kind === 'command-rules-suggested') {
        // 候选先攒在 store：等该 run 进入终态后，会话末尾的卡片才把选择交给用户。
        const existing = state.localAgentCommandSuggestions[event.runId] ?? []
        const items = existing.some((item) => item.pattern === event.item.pattern) ? existing : [...existing, event.item]
        return items === existing ? {} : { localAgentCommandSuggestions: { ...state.localAgentCommandSuggestions, [event.runId]: items } }
      }

      if (event.kind === 'status') {
        const patch = statusPatchFromEvent(event)
        // 队列镜像随状态事件维护：queued 入列，离开 queued 即出列（终态/派发都覆盖）。
        const queue = state.localAgentQueueByProjectId[event.projectId] ?? []
        const nextQueue = event.status === 'queued' ? (queue.includes(event.runId) ? queue : [...queue, event.runId]) : queue.filter((item) => item !== event.runId)
        const queueChanged = nextQueue !== queue
        // 任何状态推进都意味着重连等待结束（成功继续或被终态接管）。
        const retryMap = event.runId in state.localAgentRetryByRunId ? Object.fromEntries(Object.entries(state.localAgentRetryByRunId).filter(([id]) => id !== event.runId)) : state.localAgentRetryByRunId
        return {
          localAgentRuns: patchRunList(state.localAgentRuns, event.runId, patch),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [event.projectId]: patchRunList(state.localAgentRunsByProjectId[event.projectId] ?? [], event.runId, patch),
          },
          localAgentThreadTurns: threadMatches ? patchThreadTurns(state.localAgentThreadTurns, event.runId, patch) : state.localAgentThreadTurns,
          localAgentQueueByProjectId: queueChanged ? { ...state.localAgentQueueByProjectId, [event.projectId]: nextQueue } : state.localAgentQueueByProjectId,
          ...(retryMap !== state.localAgentRetryByRunId ? { localAgentRetryByRunId: retryMap } : {}),
        }
      }

      if (event.kind === 'thread-renamed') {
        const patch: Partial<LocalAgentRunSummary> = { title: event.title, titleLocked: event.locked }
        return {
          localAgentRuns: patchRunList(state.localAgentRuns, event.runId, patch),
          localAgentRunsByProjectId: {
            ...state.localAgentRunsByProjectId,
            [event.projectId]: patchRunList(state.localAgentRunsByProjectId[event.projectId] ?? [], event.runId, patch),
          },
          localAgentThreadTurns: threadMatches ? patchThreadTurns(state.localAgentThreadTurns, event.runId, patch) : state.localAgentThreadTurns,
        }
      }

      if (event.kind === 'message') {
        const retryMap = event.runId in state.localAgentRetryByRunId ? Object.fromEntries(Object.entries(state.localAgentRetryByRunId).filter(([id]) => id !== event.runId)) : state.localAgentRetryByRunId
        return {
          localAgentThreadTurns: threadMatches ? upsertThreadMessage(state.localAgentThreadTurns, event.runId, event.message) : state.localAgentThreadTurns,
          ...(retryMap !== state.localAgentRetryByRunId ? { localAgentRetryByRunId: retryMap } : {}),
        }
      }

      if (event.kind === 'message-delta') {
        const retryMap = event.runId in state.localAgentRetryByRunId ? Object.fromEntries(Object.entries(state.localAgentRetryByRunId).filter(([id]) => id !== event.runId)) : state.localAgentRetryByRunId
        return {
          localAgentThreadTurns: threadMatches ? patchStreamingMessage(state.localAgentThreadTurns, event.runId, event) : state.localAgentThreadTurns,
          ...(retryMap !== state.localAgentRetryByRunId ? { localAgentRetryByRunId: retryMap } : {}),
        }
      }

      return {}
    })
  },

  clearLocalAgentThread: () => set({ localAgentThreadTurns: [], localAgentThreadKey: null, localAgentRetryByRunId: {} }),
})
