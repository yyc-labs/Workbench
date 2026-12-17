/**
 * Agent Runtime 渲染层状态切片（docs/reference/agent-runtime-architecture.md §13.6）。
 *
 * 数据流：主进程 AgentRuntimeService → AGENT_RUNTIME_EVENT 广播 → 这里归约。
 * 页面只读快照与能力快照；输入区/按钮按 shared/runtimeUi 的门控函数决定是否渲染。
 */
import type { StateCreator } from 'zustand'
import type { AgentRuntimeBroadcast, AgentRuntimeListQuery } from '../../shared/agentRuntime/runtimeApi'
import { sessionRefKey } from '../../shared/agentRuntime/sessionKeys'
import type { AgentSessionRef, AgentThreadSnapshot } from '../../shared/agentRuntime/types'
import { agentThreadKey, GLOBAL_SESSION_SCOPE } from '../lib/agentThreadKeys'
import { type AgentRuntimeReducerState, reduceAgentRuntimeBroadcast, upsertSessionMeta } from './agentRuntimeReducer'
import type { AppState } from './appStore.types'

export type AgentRuntimeActionsSlice = Pick<
  AppState,
  | 'loadAgentRuntimeAgents'
  | 'loadAgentRuntimeCustomAgents'
  | 'loadAgentRuntimeSessions'
  | 'loadAgentRuntimeRemoteSessions'
  | 'openAgentRuntimeSession'
  | 'refreshAgentRuntimeSession'
  | 'closeAgentRuntimeSession'
  | 'createAgentRuntimeSession'
  | 'warmAgentRuntimeConnection'
  | 'loadAgentRuntimeConnections'
  | 'stopAgentRuntimeConnection'
  | 'sendAgentRuntimePrompt'
  | 'cancelAgentRuntimeTurn'
  | 'removeAgentRuntimeQueued'
  | 'promoteAgentRuntimeQueued'
  | 'reorderAgentRuntimeQueued'
  | 'retryAgentRuntimeQueued'
  | 'injectAgentRuntimeQueued'
  | 'rememberAgentQueuePreview'
  | 'forgetAgentQueuePreview'
  | 'loadAgentRuntimeNativeQueue'
  | 'resolveAgentRuntimeUnknown'
  | 'archiveAgentRuntimeSession'
  | 'renameAgentRuntimeSession'
  | 'undoAgentRuntimeNativeRun'
  | 'compressAgentRuntimeNativeContext'
  | 'dismissAgentRuntimeCommandSuggestions'
  | 'setAgentRuntimeMode'
  | 'setAgentRuntimeModel'
  | 'setAgentRuntimeConfigOption'
  | 'setAgentRuntimePreference'
  | 'authenticateAgentRuntime'
  | 'respondAgentRuntimeElicitation'
  | 'loadAgentRuntimeDebug'
  | 'applyAgentRuntimeBroadcast'
>

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function newOperationId(): string {
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 拉取与广播并发时保留更新的一份，避免旧快照盖掉实时归约结果。 */
function mergeSnapshot(existing: AgentThreadSnapshot | undefined, incoming: AgentThreadSnapshot) {
  return existing && existing.session.updatedAt > incoming.session.updatedAt ? existing : incoming
}

export const createAgentRuntimeSlice: StateCreator<AppState, [], [], AgentRuntimeActionsSlice> = (set, get) => {
  // 实时事件帧（ACP 按 chunk 推送）是最高频的一类广播：同一帧内多条先入队，
  // 用一次 set 归约完再渲染，避免每个 chunk 各自触发一次整页重渲染。
  let pendingEvents: AgentRuntimeBroadcast[] = []
  // 用短超时而非 requestAnimationFrame：窗口最小化时 rAF 会停，事件会一直堆积；
  // 超时在后台虽被钳制到 ~1s，但至少保证有界，不会无上限积压。
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  /** 一次 set 内按顺序归约一批广播：减少快照/目录对象重建与渲染次数。 */
  const reduceBatch = (payloads: AgentRuntimeBroadcast[]) => {
    if (payloads.length === 0) return
    set((state) => {
      let merged: Partial<AgentRuntimeReducerState> = {}
      let changed = false
      // 用「已归约后的工作态」喂下一条，保持与逐条 set 完全一致的顺序与 seq 水位。
      let working: AgentRuntimeReducerState = state
      for (const payload of payloads) {
        const patch = reduceAgentRuntimeBroadcast(working, payload)
        if (Object.keys(patch).length === 0) continue
        merged = { ...merged, ...patch }
        working = { ...working, ...patch } as AgentRuntimeReducerState
        changed = true
      }
      // 整批都是重复帧（seq 已应用）时返回原状态，跳过这次无意义的 set 通知。
      return changed ? (merged as Partial<AppState>) : state
    })
  }

  const cancelScheduledFlush = () => {
    if (flushTimer === null) return
    clearTimeout(flushTimer)
    flushTimer = null
  }

  /** 取出已入队事件并停掉待执行的合并冲刷，供非事件广播在应用前保序冲刷。 */
  const drainPendingEvents = (): AgentRuntimeBroadcast[] => {
    cancelScheduledFlush()
    if (pendingEvents.length === 0) return []
    const batch = pendingEvents
    pendingEvents = []
    return batch
  }

  const runScheduledFlush = () => {
    flushTimer = null
    const batch = pendingEvents
    pendingEvents = []
    reduceBatch(batch)
  }

  const scheduleFlush = () => {
    if (flushTimer !== null) return
    flushTimer = setTimeout(runScheduledFlush, 16)
  }

  return {
    loadAgentRuntimeAgents: async (force) => {
      set({ agentRuntimeAgentsLoading: true })
      try {
        const agents = await window.electronAPI.listAgentRuntimeAgents(force)
        set({ agentRuntimeAgents: agents, agentRuntimeAgentsLoading: false })
        return agents
      } catch (error) {
        set({ agentRuntimeAgentsLoading: false, agentRuntimeError: errorMessage(error) })
        return []
      }
    },

    loadAgentRuntimeCustomAgents: async () => {
      try {
        const snapshot = await window.electronAPI.getAgentRuntimeCustomAgents()
        set({ agentRuntimeCustomAgents: snapshot.agents, agentRuntimeCustomAgentsPath: snapshot.path })
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    loadAgentRuntimeSessions: async (query) => {
      const append = query?.append === true
      const merge = query?.merge === true
      const limit = query?.limit ?? 100
      const scopeKey = query?.scopeKey ?? GLOBAL_SESSION_SCOPE
      const explicitCursor = query?.cursor
      const request: AgentRuntimeListQuery = {
        agentId: query?.agentId,
        projectId: query?.projectId,
        state: query?.state,
        // 显式 cursor 用于深链逐页查找：不读也不写 scope 游标，免得把侧栏的加载位置推到深处。
        cursor: explicitCursor !== undefined ? explicitCursor : append && !merge ? (get().agentRuntimeSessionsCursors[scopeKey] ?? undefined) : undefined,
        limit,
      }
      if (!merge) set({ agentRuntimeSessionsLoading: true })
      try {
        const page = await window.electronAPI.listAgentRuntimeSessions(request)
        const existing = append || merge ? get().agentRuntimeSessions : []
        const merged = new Map(existing.map((meta) => [sessionRefKey(meta.ref), meta]))
        for (const meta of page.items) merged.set(sessionRefKey(meta.ref), meta)
        const sessions = [...merged.values()].sort((left, right) => right.updatedAt - left.updatedAt)
        // merge 是后台补拉：只并入结果，不动加载状态、目录游标与错误，避免把整栏会话替换成子集。
        if (merge) set({ agentRuntimeSessions: sessions })
        else
          set({
            agentRuntimeSessions: sessions,
            agentRuntimeSessionsLoaded: true,
            ...(explicitCursor !== undefined ? {} : { agentRuntimeSessionsCursors: { ...get().agentRuntimeSessionsCursors, [scopeKey]: page.nextCursor ?? null } }),
            agentRuntimeSessionsLoading: false,
            agentRuntimeError: null,
          })
        return page.nextCursor ?? null
      } catch (error) {
        if (!merge) set({ agentRuntimeSessionsLoaded: true, agentRuntimeSessionsLoading: false, agentRuntimeError: errorMessage(error) })
        return null
      }
    },

    loadAgentRuntimeRemoteSessions: async (agentId, projectId) => {
      try {
        await window.electronAPI.listAgentRuntimeRemoteSessions(agentId, projectId)
        // 补拉远端会话是追加语义：其它 Agent / 项目的会话必须留在 rail 里。
        await get().loadAgentRuntimeSessions({ agentId, projectId, limit: 100, merge: true })
      } catch {
        // 拉取是尽力而为：Agent 未登录 / 未声明 session/list / 正在冷启动都不该在页面上弹错。
      }
    },

    openAgentRuntimeSession: async (ref) => {
      const key = sessionRefKey(ref)
      set((state) => ({
        agentRuntimeActiveKey: key,
        agentRuntimeSnapshotStatus: { ...state.agentRuntimeSnapshotStatus, [key]: 'loading' },
        agentRuntimeError: null,
      }))
      try {
        const snapshot = await window.electronAPI.getAgentRuntimeSnapshot(ref)
        if (!snapshot) throw new Error('Session snapshot is unavailable')
        set((state) => ({
          agentRuntimeSnapshots: { ...state.agentRuntimeSnapshots, [key]: mergeSnapshot(state.agentRuntimeSnapshots[key], snapshot) },
          agentRuntimeSnapshotStatus: { ...state.agentRuntimeSnapshotStatus, [key]: 'ready' },
          agentRuntimeSessions: upsertSessionMeta(state.agentRuntimeSessions, snapshot.session),
        }))
      } catch (error) {
        set((state) => ({
          agentRuntimeSnapshotStatus: { ...state.agentRuntimeSnapshotStatus, [key]: 'error' },
          agentRuntimeError: errorMessage(error),
        }))
      }
    },

    refreshAgentRuntimeSession: async (ref) => {
      const key = sessionRefKey(ref)
      try {
        const snapshot = await window.electronAPI.getAgentRuntimeSnapshot(ref)
        if (!snapshot) return
        set((state) => ({
          agentRuntimeSnapshots: { ...state.agentRuntimeSnapshots, [key]: mergeSnapshot(state.agentRuntimeSnapshots[key], snapshot) },
          agentRuntimeSnapshotStatus: { ...state.agentRuntimeSnapshotStatus, [key]: 'ready' },
          agentRuntimeSessions: upsertSessionMeta(state.agentRuntimeSessions, snapshot.session),
        }))
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    closeAgentRuntimeSession: (targetKey) =>
      set((state) => {
        const key = targetKey ?? state.agentRuntimeActiveKey
        if (!key) return {}
        const agentRuntimeSnapshots = { ...state.agentRuntimeSnapshots }
        delete agentRuntimeSnapshots[key]
        const agentRuntimeLastSeq = { ...state.agentRuntimeLastSeq }
        delete agentRuntimeLastSeq[key]
        const agentRuntimeSnapshotStatus = { ...state.agentRuntimeSnapshotStatus }
        delete agentRuntimeSnapshotStatus[key]
        return {
          agentRuntimeActiveKey: state.agentRuntimeActiveKey === key ? null : state.agentRuntimeActiveKey,
          agentRuntimeSnapshots,
          agentRuntimeLastSeq,
          agentRuntimeSnapshotStatus,
        }
      }),

    createAgentRuntimeSession: async (input) => {
      const snapshot = await window.electronAPI.createAgentRuntimeSession(input)
      const key = sessionRefKey(snapshot.session.ref)
      set((state) => ({
        agentRuntimeSnapshots: { ...state.agentRuntimeSnapshots, [key]: snapshot },
        agentRuntimeSnapshotStatus: { ...state.agentRuntimeSnapshotStatus, [key]: 'ready' },
        agentRuntimeSessions: upsertSessionMeta(state.agentRuntimeSessions, snapshot.session),
        agentRuntimeError: null,
      }))
      return snapshot
    },

    /** 预热 ACP 连接：best-effort，失败不写全局错误（真正的错误留给创建会话/发送）。 */
    warmAgentRuntimeConnection: async (agentId, projectId) => {
      try {
        return await window.electronAPI.warmAgentRuntimeConnection(agentId, projectId)
      } catch {
        return false
      }
    },

    /** 设置页：拉取运行中的 ACP 进程；失败只记全局错误，不阻塞设置页其他内容。 */
    loadAgentRuntimeConnections: async () => {
      set({ agentRuntimeConnectionsLoading: true })
      try {
        const connections = await window.electronAPI.listAgentRuntimeConnections()
        set({ agentRuntimeConnections: connections, agentRuntimeConnectionsLoading: false })
        return connections
      } catch (error) {
        set({ agentRuntimeConnectionsLoading: false, agentRuntimeError: errorMessage(error) })
        return []
      }
    },

    /** 结束一个 ACP 进程：只结束进程，会话历史保留；返回是否确实关闭了连接。 */
    stopAgentRuntimeConnection: async (connectionId) => {
      try {
        const stopped = await window.electronAPI.stopAgentRuntimeConnection(connectionId)
        if (stopped) {
          set((state) => ({ agentRuntimeConnections: state.agentRuntimeConnections.filter((item) => item.connectionId !== connectionId) }))
        }
        return stopped
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return false
      }
    },

    /** 发送要区分 sent/steer/queued，并把失败抛回给调用方决定是否还原草稿。 */
    sendAgentRuntimePrompt: async (ref, input) => {
      try {
        return await window.electronAPI.sendAgentRuntimePrompt(ref, { ...input, operationId: input.operationId || newOperationId() })
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        throw error
      }
    },

    cancelAgentRuntimeTurn: async (ref) => {
      try {
        await window.electronAPI.cancelAgentRuntimeTurn(ref)
        await get().refreshAgentRuntimeSession(ref)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    removeAgentRuntimeQueued: async (ref, operationId) => {
      try {
        const removed = await window.electronAPI.removeAgentRuntimeQueued(ref, operationId)
        // native 的队列实体在 LocalAgentService：撤回后重拉项目级排队项。
        if (removed && ref.projectId) void get().loadAgentRuntimeNativeQueue(ref.projectId)
        await get().refreshAgentRuntimeSession(ref)
        return removed
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return false
      }
    },

    promoteAgentRuntimeQueued: async (ref, operationId) => {
      try {
        const promoted = await window.electronAPI.promoteAgentRuntimeQueued(ref, operationId)
        if (promoted && ref.projectId) await get().loadAgentRuntimeNativeQueue(ref.projectId)
        return promoted
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return false
      }
    },

    /** 拖拽排序：targetOperationId 为空即置顶；成功后重拉项目队列让序号对齐主进程。 */
    reorderAgentRuntimeQueued: async (ref, operationId, targetOperationId) => {
      try {
        const moved = await window.electronAPI.reorderAgentRuntimeQueued(ref, operationId, targetOperationId)
        if (moved && ref.projectId) await get().loadAgentRuntimeNativeQueue(ref.projectId)
        return moved
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return false
      }
    },

    retryAgentRuntimeQueued: async (ref, operationId) => {
      try {
        const retried = await window.electronAPI.retryAgentRuntimeQueued(ref, operationId)
        if (retried && ref.projectId) await get().loadAgentRuntimeNativeQueue(ref.projectId)
        await get().refreshAgentRuntimeSession(ref)
        return retried
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return false
      }
    },

    /** 插话：把排队中的这条注入当前轮；成功后条目自然从队列广播里消失。 */
    injectAgentRuntimeQueued: async (ref, operationId) => {
      try {
        const result = await window.electronAPI.injectAgentRuntimeQueued(ref, operationId)
        if (ref.projectId) void get().loadAgentRuntimeNativeQueue(ref.projectId)
        return result
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        throw error
      }
    },

    rememberAgentQueuePreview: (operationId, preview) => {
      set((state) => ({ agentQueuePreviews: { ...state.agentQueuePreviews, [operationId]: preview } }))
    },

    forgetAgentQueuePreview: (operationId) => {
      set((state) => {
        if (!(operationId in state.agentQueuePreviews)) return {}
        const next = { ...state.agentQueuePreviews }
        delete next[operationId]
        return { agentQueuePreviews: next }
      })
    },

    loadAgentRuntimeNativeQueue: async (projectId) => {
      try {
        const items = await window.electronAPI.listAgentRuntimeNativeQueue(projectId)
        set((state) => ({ agentRuntimeNativeQueue: { ...state.agentRuntimeNativeQueue, [projectId]: items } }))
        return items
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return []
      }
    },

    resolveAgentRuntimeUnknown: async (ref, operationId) => {
      try {
        await window.electronAPI.resolveAgentRuntimeUnknown(ref, operationId)
        await get().refreshAgentRuntimeSession(ref)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    archiveAgentRuntimeSession: async (ref, archived) => {
      try {
        await window.electronAPI.archiveAgentRuntimeSession(ref, archived)
        set((state) => ({
          agentRuntimeSessions: state.agentRuntimeSessions.map((meta) => (sessionRefKey(meta.ref) === sessionRefKey(ref) ? { ...meta, state: archived ? 'archived' : 'active' } : meta)),
        }))
        await get().refreshAgentRuntimeSession(ref)
        return { ok: true }
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return { ok: false, error: errorMessage(error) }
      }
    },

    renameAgentRuntimeSession: async (ref, title) => {
      try {
        await window.electronAPI.renameAgentRuntimeSession(ref, title.trim())
        return { ok: true }
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return { ok: false, error: errorMessage(error) }
      }
    },

    /** native 撤销：主进程成功后重读磁盘并广播，这里不再本地打补丁。 */
    undoAgentRuntimeNativeRun: async (projectId, threadId, runId) => {
      set({ agentRuntimeError: null })
      return await window.electronAPI.undoAgentRuntimeNativeRun(projectId, threadId, runId)
    },

    /** native 压缩：进度由 native-signal 广播；结束时清空预览，快照交给主进程刷新。 */
    compressAgentRuntimeNativeContext: async (projectId, threadId) => {
      set({ agentRuntimeCompressProgress: null })
      try {
        return await window.electronAPI.compressAgentRuntimeNativeContext(projectId, threadId)
      } finally {
        set({ agentRuntimeCompressProgress: null })
      }
    },

    dismissAgentRuntimeCommandSuggestions: (runId) =>
      set((state) => {
        if (!(runId in state.agentRuntimeCommandSuggestions)) return {}
        const next = { ...state.agentRuntimeCommandSuggestions }
        delete next[runId]
        return { agentRuntimeCommandSuggestions: next }
      }),

    setAgentRuntimeMode: async (ref, modeId) => {
      try {
        await window.electronAPI.setAgentRuntimeMode(ref, modeId)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    setAgentRuntimeModel: async (ref, modelId) => {
      try {
        await window.electronAPI.setAgentRuntimeModel(ref, modelId)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    setAgentRuntimeConfigOption: async (ref, optionId, value) => {
      try {
        await window.electronAPI.setAgentRuntimeConfigOption(ref, optionId, value)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    /** 新对话首连前的模式/模型选择：写偏好并就地更新列表，发送建会话时自动套用。 */
    setAgentRuntimePreference: async (agentId, preference) => {
      set((state) => ({
        agentRuntimeAgents: state.agentRuntimeAgents.map((agent) =>
          agent.agentId === agentId
            ? {
                ...agent,
                ...(preference.modeId ? { preferredMode: preference.modeId } : {}),
                ...(preference.modelId ? { preferredModel: preference.modelId } : {}),
              }
            : agent,
        ),
      }))
      try {
        await window.electronAPI.setAgentRuntimePreference(agentId, preference)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    authenticateAgentRuntime: async (agentId, projectId, methodId) => {
      try {
        const result = await window.electronAPI.authenticateAgentRuntime(agentId, projectId, methodId)
        if (!result.ok) set({ agentRuntimeError: result.errorCode ?? 'Authentication failed' })
        return result
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
        return { ok: false, auth: 'failed', errorCode: errorMessage(error) }
      }
    },

    respondAgentRuntimeElicitation: async (input) => {
      try {
        await window.electronAPI.respondAgentRuntimeElicitation(input)
      } catch (error) {
        set({ agentRuntimeError: errorMessage(error) })
      }
    },

    loadAgentRuntimeDebug: async (query) => {
      set({ agentRuntimeDebugLoading: true })
      try {
        const debug = await window.electronAPI.getAgentRuntimeDebug(query ?? {})
        set({ agentRuntimeDebug: debug, agentRuntimeDebugLoading: false })
      } catch (error) {
        set({ agentRuntimeDebugLoading: false, agentRuntimeError: errorMessage(error) })
      }
    },

    applyAgentRuntimeBroadcast: (payload) => {
      if (payload.kind === 'event') {
        pendingEvents.push(payload)
        scheduleFlush()
        return
      }
      // 快照/元信息/信号必须排在已入队事件之后：先同步取出事件，和本帧一起归约。
      const batch = drainPendingEvents()
      reduceBatch(batch.length ? [...batch, payload] : [payload])
    },
  }
}

/** 页面订阅一次全局广播；返回取消函数。 */
export function subscribeAgentRuntimeEvents(apply: (payload: Parameters<AppState['applyAgentRuntimeBroadcast']>[0]) => void): () => void {
  return window.electronAPI.onAgentRuntimeEvent(apply)
}

/** 当前活动会话 ref（从 key 反查列表，避免页面重复持有两份）。 */
export function activeAgentRuntimeSession(state: Pick<AppState, 'agentRuntimeActiveKey' | 'agentRuntimeSessions' | 'agentRuntimeSnapshots'>): AgentSessionRef | null {
  if (!state.agentRuntimeActiveKey) return null
  const found = state.agentRuntimeSessions.find((meta) => sessionRefKey(meta.ref) === state.agentRuntimeActiveKey)
  if (found) return found.ref
  const snapshot = Object.entries(state.agentRuntimeSnapshots ?? {}).find(([key]) => key === state.agentRuntimeActiveKey)
  return snapshot ? snapshot[1].session.ref : null
}

/** 「正在看哪条会话」的扁平 key（与未读/待发送队列同一口径）。 */
export function activeAgentRuntimeThreadKey(state: Pick<AppState, 'agentRuntimeActiveKey' | 'agentRuntimeSessions' | 'agentRuntimeSnapshots'>): string | null {
  const ref = activeAgentRuntimeSession(state)
  return ref ? agentThreadKey(ref.projectId ?? '', ref.sessionId) : null
}
