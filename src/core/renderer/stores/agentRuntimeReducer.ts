/**
 * Agent Runtime 事件 → renderer 状态的纯归约（docs/reference/agent-runtime-architecture.md §13.6）。
 *
 * 与主进程共用 shared/threadProjection 的 reduceThread；这里只维护「列表 + 快照 + seq 水位」，
 * 不碰窗口、不订阅 IPC，便于单测。主进程快照始终是权威，事件用于实时增量。
 */
import type { AgentRuntimeAgentInfo, AgentRuntimeBroadcast } from '../../shared/agentRuntime/runtimeApi'
import { sessionRefKey } from '../../shared/agentRuntime/sessionKeys'
import { reduceThread } from '../../shared/agentRuntime/threadProjection'
import type { AgentSessionMeta, AgentThreadSnapshot } from '../../shared/agentRuntime/types'
import type { LocalAgentCommandSuggestion } from '../../shared/localAgent/commandRules'
import { agentThreadKey } from '../lib/agentThreadKeys'
import type { AgentRuntimeCompressProgress, AgentRuntimeRetryState, AgentRuntimeSnapshotStatus } from './appStore.types'

export interface AgentRuntimeReducerState {
  agentRuntimeAgents: AgentRuntimeAgentInfo[]
  agentRuntimeSessions: AgentSessionMeta[]
  agentRuntimeSnapshots: Record<string, AgentThreadSnapshot>
  agentRuntimeSnapshotStatus: Record<string, AgentRuntimeSnapshotStatus>
  agentRuntimeLastSeq: Record<string, number>
  agentRuntimeCompressProgress: AgentRuntimeCompressProgress | null
  agentRuntimeRetryByThread: Record<string, AgentRuntimeRetryState>
  agentRuntimeCommandSuggestions: Record<string, LocalAgentCommandSuggestion[]>
}

export function upsertSessionMeta(sessions: AgentSessionMeta[], meta: AgentSessionMeta): AgentSessionMeta[] {
  const key = sessionRefKey(meta.ref)
  let index = sessions.findIndex((item) => sessionRefKey(item.ref) === key)
  if (index < 0) {
    // 连接重建后同一会话会换成新的 connectionId：按 thread 身份收敛，列表不留新旧两条。
    index = sessions.findIndex((item) => item.ref.agentId === meta.ref.agentId && item.ref.projectId === meta.ref.projectId && item.ref.sessionId === meta.ref.sessionId)
  }
  if (index < 0) return [meta, ...sessions]
  // 纯消息/工具事件不会改 meta：同一对象引用直接返回原数组，避免每秒数十次目录投影与侧栏重排。
  if (sessions[index] === meta) return sessions
  const next = sessions.slice()
  next[index] = meta
  return next
}

/** 广播归约：返回需要合并进 store 的字段；无变化时返回空对象。 */
export function reduceAgentRuntimeBroadcast(state: AgentRuntimeReducerState, payload: AgentRuntimeBroadcast): Partial<AgentRuntimeReducerState> {
  if (payload.kind === 'snapshot') {
    const key = sessionRefKey(payload.snapshot.session.ref)
    return {
      agentRuntimeSnapshots: { ...state.agentRuntimeSnapshots, [key]: payload.snapshot },
      agentRuntimeSnapshotStatus: { ...state.agentRuntimeSnapshotStatus, [key]: 'ready' },
      agentRuntimeSessions: upsertSessionMeta(state.agentRuntimeSessions, payload.snapshot.session),
    }
  }
  if (payload.kind === 'session-meta') {
    const key = sessionRefKey(payload.meta.ref)
    const threadKey = agentThreadKey(payload.meta.ref.projectId ?? '', payload.meta.ref.sessionId)
    const current = state.agentRuntimeSnapshots[key]
    let retryByThread = state.agentRuntimeRetryByThread ?? {}
    // 同一会话任何一次状态/消息推进都说明这次重连等待结束了：与旧工作台的清除口径一致。
    if (threadKey in retryByThread) {
      retryByThread = { ...retryByThread }
      delete retryByThread[threadKey]
    }
    return {
      agentRuntimeSessions: upsertSessionMeta(state.agentRuntimeSessions, payload.meta),
      ...(current ? { agentRuntimeSnapshots: { ...state.agentRuntimeSnapshots, [key]: { ...current, session: payload.meta } } } : {}),
      ...(retryByThread !== state.agentRuntimeRetryByThread ? { agentRuntimeRetryByThread: retryByThread } : {}),
    }
  }
  if (payload.kind === 'native-signal') {
    const signal = payload.signal
    if (signal.kind === 'compress-progress') {
      return { agentRuntimeCompressProgress: { projectId: signal.projectId, threadId: signal.threadId, content: signal.content } }
    }
    if (signal.kind === 'retry') {
      const threadKey = agentThreadKey(signal.projectId, signal.threadId)
      return {
        agentRuntimeRetryByThread: {
          ...(state.agentRuntimeRetryByThread ?? {}),
          [threadKey]: {
            attempt: signal.attempt,
            maxRetries: signal.maxRetries,
            delayMs: signal.delayMs,
            errorCode: signal.errorCode,
            until: signal.delayMs > 0 ? Date.now() + signal.delayMs : null,
          },
        },
      }
    }
    const existing = (state.agentRuntimeCommandSuggestions ?? {})[signal.runId] ?? []
    const items = existing.some((item) => item.pattern === signal.item.pattern) ? existing : [...existing, signal.item]
    return items === existing ? {} : { agentRuntimeCommandSuggestions: { ...(state.agentRuntimeCommandSuggestions ?? {}), [signal.runId]: items } }
  }
  if (payload.kind === 'auth') {
    const sessions = state.agentRuntimeSessions.map((meta) => (meta.ref.agentId === payload.agentId ? { ...meta, auth: payload.result.auth, connection: payload.result.ok ? ('ready' as const) : meta.connection } : meta))
    const snapshots = { ...state.agentRuntimeSnapshots }
    for (const [key, snapshot] of Object.entries(snapshots)) {
      if (snapshot.session.ref.agentId !== payload.agentId) continue
      snapshots[key] = { ...snapshot, session: { ...snapshot.session, auth: payload.result.auth } }
    }
    return { agentRuntimeSessions: sessions, agentRuntimeSnapshots: snapshots }
  }
  const key = sessionRefKey(payload.sessionRef)
  const snapshot = state.agentRuntimeSnapshots[key]
  if (!snapshot) return {}
  const applied = state.agentRuntimeLastSeq[key] ?? 0
  if (payload.seq <= applied) return {}
  const reduced = reduceThread(snapshot, { sessionRef: payload.sessionRef, event: payload.event })
  return {
    agentRuntimeSnapshots: { ...state.agentRuntimeSnapshots, [key]: reduced },
    agentRuntimeLastSeq: { ...state.agentRuntimeLastSeq, [key]: payload.seq },
    agentRuntimeSessions: upsertSessionMeta(state.agentRuntimeSessions, reduced.session),
  }
}
