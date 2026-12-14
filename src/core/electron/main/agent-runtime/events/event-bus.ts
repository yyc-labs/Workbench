/**
 * 会话事件总线（docs/reference/agent-runtime-architecture.md §4.5 / §6.4）。
 *
 * Event Store 先落盘、再 publish；订阅者只拿会话信封，不感知存储与 Adapter。
 * 发布顺序：先按会话订阅者，再全局订阅者；单个监听者异常不影响其他订阅。
 */
import type { AgentSessionEventEnvelope, AgentSessionRef } from '../../../../shared/agentRuntime/types'
import { sessionRefKey } from '../../../../shared/agentRuntime/sessionKeys'

export type AgentSessionEventListener = (envelope: AgentSessionEventEnvelope) => void

export class AgentEventBus {
  private readonly listeners = new Map<string, Set<AgentSessionEventListener>>()
  private readonly globalListeners = new Set<AgentSessionEventListener>()

  subscribe(ref: AgentSessionRef, listener: AgentSessionEventListener): () => void {
    const key = sessionRefKey(ref)
    const bucket = this.listeners.get(key) ?? new Set<AgentSessionEventListener>()
    bucket.add(listener)
    this.listeners.set(key, bucket)
    return () => {
      bucket.delete(listener)
      if (!bucket.size) this.listeners.delete(key)
    }
  }

  subscribeAll(listener: AgentSessionEventListener): () => void {
    this.globalListeners.add(listener)
    return () => this.globalListeners.delete(listener)
  }

  publish(envelope: AgentSessionEventEnvelope): void {
    const bucket = this.listeners.get(sessionRefKey(envelope.sessionRef))
    if (bucket) {
      for (const listener of bucket) {
        try {
          listener(envelope)
        } catch {
          /* 订阅者异常不能中断发布 */
        }
      }
    }
    for (const listener of this.globalListeners) {
      try {
        listener(envelope)
      } catch {
        /* 订阅者异常不能中断发布 */
      }
    }
  }

  clear(): void {
    this.listeners.clear()
    this.globalListeners.clear()
  }

  get size(): number {
    let count = 0
    for (const bucket of this.listeners.values()) count += bucket.size
    return count + this.globalListeners.size
  }
}
