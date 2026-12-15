/**
 * 统一会话的每连接订阅集合（§13.7）。
 *
 * 与文件订阅同构：只做订阅记账与精确投递，不持有会话状态。
 * 事件按会话精确下发；订阅上限、单帧预算与断层降级都在这里收口：
 * - 事件帧超过预算 → 下发 `agent.session-resync`，让客户端按 afterSeq 重拉历史；
 * - 快照类广播只在订阅了该会话的连接上转发。
 */
import { MAX_FRAME_BYTES } from '../../../../../../packages/remote-protocol/src'
import { sessionRefKey } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentSessionRef } from '../../../../shared/agentRuntime/types'
import type { RemoteConnection } from '../gateway/connection'
import type { RemoteConnectionManager } from '../gateway/connection-manager'
import type { RemoteAgentRuntimeBroadcast } from './agent-runtime-port'

/** 每连接同时订阅的会话上限：手机同一时间只看一个会话，留余量覆盖页面切换。 */
export const MAX_RUNTIME_SESSION_SUBSCRIPTIONS = 8
/** 单帧预算：留出信封与 JSON 转义的余量。 */
const EVENT_BUDGET = MAX_FRAME_BYTES - 2 * 1024

type LogLevel = 'info' | 'warn' | 'error'

export type AgentSessionSubscriptionDeps = {
  getConnections: () => RemoteConnectionManager | null
  log?: (level: LogLevel, message: string) => void
}

type SubscriptionEntry = { ref: AgentSessionRef; lastSeq: number }

export type RuntimeSubscribeResult = { lastSeq: number }

export class AgentSessionSubscriptionService {
  private readonly deps: AgentSessionSubscriptionDeps
  /** connectionId → (sessionKey → 订阅项) */
  private readonly subscriptions = new Map<string, Map<string, SubscriptionEntry>>()
  /** 会话元信息的最近广播签名：流式期间每个 chunk 都会推 meta，远程只关心状态/标题级变化。 */
  private readonly metaSignatures = new Map<string, string>()

  constructor(deps: AgentSessionSubscriptionDeps) {
    this.deps = deps
  }

  subscribe(connection: RemoteConnection, ref: AgentSessionRef, lastSeq: number): RuntimeSubscribeResult {
    let entries = this.subscriptions.get(connection.id)
    if (!entries) {
      entries = new Map()
      this.subscriptions.set(connection.id, entries)
    }
    const key = sessionRefKey(ref)
    const existing = entries.get(key)
    if (!existing && entries.size >= MAX_RUNTIME_SESSION_SUBSCRIPTIONS) throw new Error('SUBSCRIPTION_LIMIT')
    const next: SubscriptionEntry = { ref, lastSeq: Math.max(existing?.lastSeq ?? 0, lastSeq) }
    entries.set(key, next)
    return { lastSeq: next.lastSeq }
  }

  unsubscribe(connection: RemoteConnection, ref?: AgentSessionRef): void {
    if (!ref) {
      this.subscriptions.delete(connection.id)
      return
    }
    const entries = this.subscriptions.get(connection.id)
    if (!entries) return
    entries.delete(sessionRefKey(ref))
    if (!entries.size) this.subscriptions.delete(connection.id)
  }

  release(connectionId: string): void {
    this.subscriptions.delete(connectionId)
  }

  releaseAll(): void {
    this.subscriptions.clear()
  }

  /** 客户端确认已应用的最大 seq；只影响续传起点，不做删除。 */
  ack(connection: RemoteConnection, ref: AgentSessionRef, seq: number): void {
    const entry = this.subscriptions.get(connection.id)?.get(sessionRefKey(ref))
    if (entry) entry.lastSeq = Math.max(entry.lastSeq, seq)
  }

  isSubscribed(connectionId: string, ref: AgentSessionRef): boolean {
    return this.subscriptions.get(connectionId)?.has(sessionRefKey(ref)) ?? false
  }

  get subscriptionCount(): number {
    let count = 0
    for (const entries of this.subscriptions.values()) count += entries.size
    return count
  }

  /**
   * 会话事件扇出：
   * - 事件按 seq 单调投递，重复事件（重放/重试）直接跳过；
   * - 超帧事件转为 resync（客户端拉历史，避免静默丢内容）；
   * - 元信息按「状态/标题级变化」去重后广播，手机列表不订阅正文也能看到运行态收尾。
   */
  fanout(payload: RemoteAgentRuntimeBroadcast): void {
    const manager = this.deps.getConnections()
    if (!manager) return
    if (payload.kind === 'session-meta') {
      const key = sessionRefKey(payload.meta.ref)
      const turn = payload.meta.turn
      const signature = JSON.stringify([turn.status, turn.status === 'failed' ? turn.errorCode : undefined, payload.meta.state, payload.meta.title, payload.meta.connection, payload.meta.auth])
      if (this.metaSignatures.get(key) === signature) return
      this.metaSignatures.set(key, signature)
      if (this.metaSignatures.size > 500) {
        const oldest = this.metaSignatures.keys().next().value
        if (oldest !== undefined) this.metaSignatures.delete(oldest)
      }
      manager.broadcast('agent.session-meta', { meta: payload.meta }, 'transcript:read')
      return
    }
    if (!this.subscriptions.size) return
    if (payload.kind === 'event') {
      const key = sessionRefKey(payload.sessionRef)
      const data = { sessionRef: payload.sessionRef, seq: payload.seq, eventId: payload.eventId, event: payload.event }
      const size = JSON.stringify(data).length
      for (const [connectionId, entries] of this.subscriptions) {
        const entry = entries.get(key)
        if (!entry) continue
        const connection = manager.find(connectionId)
        if (!connection) continue
        if (payload.seq <= entry.lastSeq) continue
        const lastSeq = entry.lastSeq
        if (size > EVENT_BUDGET) {
          manager.sendTo(connection, 'agent.session-resync', { sessionRef: payload.sessionRef, afterSeq: lastSeq }, 'transcript:read')
          continue
        }
        manager.sendTo(connection, 'agent.session-event', data, 'transcript:read')
        entry.lastSeq = payload.seq
      }
      return
    }
    if (payload.kind === 'snapshot') {
      const key = sessionRefKey(payload.snapshot.session.ref)
      // 先确认有订阅者再序列化整份快照：没有手机在看这个会话时不该为它付出 stringify 成本。
      const targets = [...this.subscriptions].flatMap(([connectionId, entries]) => (entries.has(key) ? [connectionId] : []))
      if (!targets.length) return
      const data = { sessionRef: payload.snapshot.session.ref, snapshot: payload.snapshot }
      if (JSON.stringify(data).length > EVENT_BUDGET) return
      for (const connectionId of targets) {
        const connection = manager.find(connectionId)
        if (connection) manager.sendTo(connection, 'agent.session-snapshot', data, 'transcript:read')
      }
    }
  }
}
