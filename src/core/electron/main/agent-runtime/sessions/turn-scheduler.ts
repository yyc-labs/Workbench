/**
 * 会话轮次调度（docs/reference/agent-runtime-architecture.md §6.3 / §13.3）。
 *
 * - 每个会话严格串行，同时最多一个执行中 Turn；
 * - 跨会话按「最早入队」公平调度，运行中的 Turn 不被抢占；
 * - 每连接并发数由 Adapter 声明（默认 1）；
 * - operationId 幂等：重复提交返回已有 Turn 或上次结果；
 * - 重启时 queued 继续排队，sending 一律降级为 delivery-unknown，禁止自动重发。
 */
import type { AgentQueuedTurn, AgentSessionRef } from '../../../../shared/agentRuntime/types'
import { normalizeSessionRef, sessionRefKey, sessionRefsEqual } from '../../../../shared/agentRuntime/sessionKeys'

export interface ScheduledTurn {
  operationId: string
  sessionRef: AgentSessionRef
  messageRef: string
  enqueuedAt: number
  state: 'queued' | 'sending' | 'delivery-unknown'
  /**
   * 派发前被拒的原因（缺密钥、正文超长等）：条目留在队列里但不再参与调度，
   * 由用户点「重试」清除，或撤回。没有它的话一条坏消息会被 drain 反复撞同一次失败。
   */
  error?: string
}

export type SchedulerOutcome = 'completed' | 'failed' | 'cancelled'

export type SchedulerEnqueueResult = { kind: 'enqueued'; turn: ScheduledTurn } | { kind: 'existing'; turn: ScheduledTurn } | { kind: 'completed'; outcome: SchedulerOutcome }

export interface EnqueueTurnInput {
  operationId: string
  sessionRef: AgentSessionRef
  messageRef: string
  enqueuedAt?: number
}

export class AgentTurnScheduler {
  private readonly queues = new Map<string, ScheduledTurn[]>()
  private readonly runningBySession = new Map<string, string>()
  private readonly runningByConnection = new Map<string, number>()
  private readonly concurrency = new Map<string, number>()
  private readonly byOperation = new Map<string, ScheduledTurn>()
  private readonly outcomes = new Map<string, SchedulerOutcome>()

  setConnectionConcurrency(connectionId: string, sessions: number): void {
    this.concurrency.set(connectionId, Math.max(1, Math.floor(sessions)))
  }

  getConnectionConcurrency(connectionId: string): number {
    return this.concurrency.get(connectionId) ?? 1
  }

  enqueue(input: EnqueueTurnInput): SchedulerEnqueueResult {
    const operationId = input.operationId.trim()
    if (!operationId) throw new Error('Turn operationId must not be empty')
    const existing = this.byOperation.get(operationId)
    if (existing) return { kind: 'existing', turn: existing }
    const outcome = this.outcomes.get(operationId)
    if (outcome) return { kind: 'completed', outcome }

    const sessionRef = normalizeSessionRef(input.sessionRef)
    const key = sessionRefKey(sessionRef)
    const turn: ScheduledTurn = {
      operationId,
      sessionRef,
      messageRef: input.messageRef,
      enqueuedAt: input.enqueuedAt ?? Date.now(),
      state: 'queued',
    }
    const queue = this.queues.get(key) ?? []
    queue.push(turn)
    this.queues.set(key, queue)
    this.byOperation.set(operationId, turn)
    return { kind: 'enqueued', turn }
  }

  /** 只能撤回 queued；running / sending 只能走 cancel。 */
  withdraw(operationId: string): boolean {
    const turn = this.byOperation.get(operationId)
    if (!turn || turn.state !== 'queued') return false
    const key = sessionRefKey(turn.sessionRef)
    const queue = this.queues.get(key)
    if (queue) {
      const index = queue.indexOf(turn)
      if (index >= 0) queue.splice(index, 1)
      if (!queue.length) this.queues.delete(key)
    }
    this.byOperation.delete(operationId)
    return true
  }

  /** 置顶会话内的排队 Turn：只改会话队列顺序，跨会话仍按 enqueuedAt 公平比较。 */
  promote(operationId: string): boolean {
    return this.reorderInto(operationId, 0)
  }

  /**
   * 把排队 Turn 挪到同会话另一条所在的位置：只动会话内顺序，
   * 非 queued 的条目与别的会话不参与（跨会话仍按 enqueuedAt 公平调度）。
   */
  reorder(operationId: string, targetOperationId: string): boolean {
    const turn = this.byOperation.get(operationId)
    const target = this.byOperation.get(targetOperationId)
    if (!turn || !target || turn.state !== 'queued' || target.state !== 'queued') return false
    if (!sessionRefsEqual(turn.sessionRef, target.sessionRef)) return false
    const queue = this.queues.get(sessionRefKey(turn.sessionRef))
    if (!queue) return false
    // 先摘出再按目标当前位置插入：向上拖动时直接拿目标下标会差一格。
    const from = queue.indexOf(turn)
    if (from < 0) return false
    queue.splice(from, 1)
    const to = queue.indexOf(target)
    queue.splice(to < 0 ? queue.length : to, 0, turn)
    return true
  }

  private reorderInto(operationId: string, index: number): boolean {
    const turn = this.byOperation.get(operationId)
    if (!turn || turn.state !== 'queued') return false
    const queue = this.queues.get(sessionRefKey(turn.sessionRef))
    if (!queue) return false
    const current = queue.indexOf(turn)
    if (current < 0) return false
    if (current === index) return true
    queue.splice(current, 1)
    queue.splice(index, 0, turn)
    return true
  }

  /**
   * 派发前被拒（缺密钥、正文超长等）：条目退回队列并记下原因，用户重试或撤回前不再调度。
   * 没有这一步的话 drain 会反复撞同一次失败，且消息直接消失等于丢用户的输入。
   */
  markDispatchError(operationId: string, error: string): boolean {
    const turn = this.byOperation.get(operationId)
    if (!turn) return false
    if (turn.state === 'sending') this.releaseRunning(turn)
    turn.state = 'queued'
    turn.error = error
    const key = sessionRefKey(turn.sessionRef)
    const queue = this.queues.get(key) ?? []
    if (!queue.includes(turn)) {
      queue.push(turn)
      this.queues.set(key, queue)
    }
    return true
  }

  /** 用户确认重试：清掉失败原因，条目重新参与调度。 */
  clearDispatchError(operationId: string): boolean {
    const turn = this.byOperation.get(operationId)
    if (!turn || !turn.error) return false
    delete turn.error
    return true
  }

  private eligible(turn: ScheduledTurn): boolean {
    const key = sessionRefKey(turn.sessionRef)
    if (this.runningBySession.has(key)) return false
    const connectionId = turn.sessionRef.connectionId
    return (this.runningByConnection.get(connectionId) ?? 0) < this.getConnectionConcurrency(connectionId)
  }

  /** 最早入队的可运行 Turn；不修改状态。 */
  peekNext(): ScheduledTurn | null {
    let best: ScheduledTurn | null = null
    for (const queue of this.queues.values()) {
      const head = queue[0]
      if (!head || head.state !== 'queued' || head.error || !this.eligible(head)) continue
      if (!best || head.enqueuedAt < best.enqueuedAt) best = head
    }
    return best
  }

  /** 取下一个 Turn 并标记发送中；会话串行与连接并发在这里生效。 */
  takeNext(): ScheduledTurn | null {
    const turn = this.peekNext()
    if (!turn) return null
    this.start(turn)
    return turn
  }

  private start(turn: ScheduledTurn): void {
    const key = sessionRefKey(turn.sessionRef)
    const queue = this.queues.get(key)
    if (queue) {
      const index = queue.indexOf(turn)
      if (index >= 0) queue.splice(index, 1)
      if (!queue.length) this.queues.delete(key)
    }
    turn.state = 'sending'
    this.runningBySession.set(key, turn.operationId)
    const connectionId = turn.sessionRef.connectionId
    this.runningByConnection.set(connectionId, (this.runningByConnection.get(connectionId) ?? 0) + 1)
  }

  /**
   * 已交给 Agent 但没收到确认（发送超时 / 崩溃 / 重启恢复）：
   * 释放会话与连接占用，状态降级为 delivery-unknown，等待用户重发或丢弃。
   */
  markDeliveryUnknown(operationId: string): boolean {
    const turn = this.byOperation.get(operationId)
    if (!turn || turn.state !== 'sending') return false
    this.releaseRunning(turn)
    turn.state = 'delivery-unknown'
    return true
  }

  finish(operationId: string, outcome: SchedulerOutcome): void {
    const turn = this.byOperation.get(operationId)
    if (!turn) {
      this.outcomes.set(operationId, outcome)
      return
    }
    if (turn.state === 'sending') this.releaseRunning(turn)
    this.byOperation.delete(operationId)
    this.outcomes.set(operationId, outcome)
  }

  private releaseRunning(turn: ScheduledTurn): void {
    const key = sessionRefKey(turn.sessionRef)
    if (this.runningBySession.get(key) === turn.operationId) this.runningBySession.delete(key)
    const connectionId = turn.sessionRef.connectionId
    const count = (this.runningByConnection.get(connectionId) ?? 1) - 1
    if (count <= 0) this.runningByConnection.delete(connectionId)
    else this.runningByConnection.set(connectionId, count)
  }

  /** 用户处理 delivery-unknown：重发或丢弃后清理。 */
  resolveDeliveryUnknown(operationId: string): void {
    this.byOperation.delete(operationId)
  }

  hasRunning(sessionRef: AgentSessionRef): boolean {
    return this.runningBySession.has(sessionRefKey(sessionRef))
  }

  runningCount(connectionId: string): number {
    return this.runningByConnection.get(connectionId) ?? 0
  }

  snapshot(sessionRef: AgentSessionRef): AgentQueuedTurn[] {
    const key = sessionRefKey(sessionRef)
    const queue = this.queues.get(key) ?? []
    const sending = [...this.byOperation.values()].find((turn) => turn.state === 'sending' && sessionRefsEqual(turn.sessionRef, sessionRef))
    const unknown = [...this.byOperation.values()].filter((turn) => turn.state === 'delivery-unknown' && sessionRefsEqual(turn.sessionRef, sessionRef))
    const turns = [...(sending ? [sending] : []), ...queue, ...unknown]
    return turns.map((turn) => ({ operationId: turn.operationId, messageRef: turn.messageRef, enqueuedAt: turn.enqueuedAt, state: turn.state, ...(turn.error ? { error: turn.error } : {}) }))
  }

  /** 重启恢复：queued 继续排队，sending 降级为 delivery-unknown。 */
  restore(items: ReadonlyArray<{ sessionRef: AgentSessionRef; turn: AgentQueuedTurn }>): void {
    this.queues.clear()
    this.runningBySession.clear()
    this.runningByConnection.clear()
    this.byOperation.clear()
    for (const item of items) {
      const sessionRef = normalizeSessionRef(item.sessionRef)
      const state = item.turn.state === 'sending' ? 'delivery-unknown' : item.turn.state
      const turn: ScheduledTurn = {
        operationId: item.turn.operationId,
        sessionRef,
        messageRef: item.turn.messageRef,
        enqueuedAt: item.turn.enqueuedAt,
        state,
        ...(item.turn.error ? { error: item.turn.error } : {}),
      }
      if (state === 'queued') {
        const key = sessionRefKey(sessionRef)
        const queue = this.queues.get(key) ?? []
        queue.push(turn)
        this.queues.set(key, queue)
      }
      this.byOperation.set(turn.operationId, turn)
    }
  }

  get queuedCount(): number {
    let count = 0
    for (const queue of this.queues.values()) count += queue.length
    return count
  }
}
