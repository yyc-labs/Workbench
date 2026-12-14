/**
 * Agent Runtime 渲染层状态切片（docs/reference/agent-runtime-architecture.md §13.6）。
 *
 * 数据流：主进程 AgentRuntimeService → AGENT_RUNTIME_EVENT 广播 → 这里归约。
 * 页面只读快照与能力快照；输入区/按钮按 shared/runtimeUi 的门控函数决定是否渲染。
 */
import type { StateCreator } from 'zustand'
import type { AgentRuntimeListQuery } from '../../shared/agentRuntime/runtimeApi'
import { sessionRefKey } from '../../shared/agentRuntime/sessionKeys'
import type { AgentSessionRef, AgentThreadSnapshot } from '../../shared/agentRuntime/types'
import type { AppState } from './appStore.types'
import { agentThreadKey } from '../lib/agentThreadKeys'
import { reduceAgentRuntimeBroadcast, upsertSessionMeta } from './agentRuntimeReducer'

export type AgentRuntimeActionsSlice = Pick<
  AppState,
  | 'loadAgentRuntimeAgents'
  | 'loadAgentRuntimeSessions'
  | 'loadAgentRuntimeRemoteSessions'
  | 'openAgentRuntimeSession'
  | 'refreshAgentRuntimeSession'
  | 'closeAgentRuntimeSession'
  | 'createAgentRuntimeSession'
  | 'warmAgentRuntimeConnection'
  | 'sendAgentRuntimePrompt'
  | 'cancelAgentRuntimeTurn'
  | 'removeAgentRuntimeQueued'
  | 'promoteAgentRuntimeQueued'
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

export const createAgentRuntimeSlice: StateCreator<AppState, [], [], AgentRuntimeActionsSlice> = (set, get) => ({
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

  loadAgentRuntimeSessions: async (query) => {
    const append = query?.append === true
    const limit = query?.limit ?? 100
    const request: AgentRuntimeListQuery = {
      agentId: query?.agentId,
      projectId: query?.projectId,
      state: query?.state,
      cursor: append ? (get().agentRuntimeSessionsCursor ?? undefined) : undefined,
      limit,
    }
    set({ agentRuntimeSessionsLoading: true })
    try {
      const page = await window.electronAPI.listAgentRuntimeSessions(request)
      const existing = append ? get().agentRuntimeSessions : []
      const merged = new Map(existing.map((meta) => [sessionRefKey(meta.ref), meta]))
      for (const meta of page.items) merged.set(sessionRefKey(meta.ref), meta)
      const sessions = [...merged.values()].sort((left, right) => right.updatedAt - left.updatedAt)
      set({ agentRuntimeSessions: sessions, agentRuntimeSessionsLoaded: true, agentRuntimeSessionsCursor: page.nextCursor ?? null, agentRuntimeSessionsLoading: false, agentRuntimeError: null })
    } catch (error) {
      set({ agentRuntimeSessionsLoaded: true, agentRuntimeSessionsLoading: false, agentRuntimeError: errorMessage(error) })
    }
  },

  loadAgentRuntimeRemoteSessions: async (agentId, projectId) => {
    try {
      await window.electronAPI.listAgentRuntimeRemoteSessions(agentId, projectId)
      await get().loadAgentRuntimeSessions({ agentId, projectId, limit: 100 })
    } catch (error) {
      set({ agentRuntimeError: errorMessage(error) })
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

  closeAgentRuntimeSession: () => set({ agentRuntimeActiveKey: null }),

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
    set((state) => reduceAgentRuntimeBroadcast(state, payload))
  },
})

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
