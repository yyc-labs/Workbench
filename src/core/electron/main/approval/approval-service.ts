import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, ApprovalEvent, ApprovalRequest, ApprovalRequestInput } from '../../../shared/approval/types'

export interface ApprovalServiceOptions {
  emitEvent: (event: ApprovalEvent) => void
  /** 请求挂起时的额外提醒（例如窗口未聚焦时发系统通知）。 */
  notifyRequest?: (request: ApprovalRequest) => void
  now?: () => number
  createId?: () => string
}

type PendingApproval = {
  request: ApprovalRequest
  resolve: (decision: ApprovalDecision) => void
  /** 挂起期限定时器（expiresAt 缺省时为空）；unref 后不阻止进程退出。 */
  timer?: ReturnType<typeof setTimeout>
}

/** setTimeout 的 32 位上限：超过就分段醒来，避免长期限被静默截断成 1ms。 */
const MAX_TIMER_DELAY_MS = 2_147_483_647

export function createApprovalService(options: ApprovalServiceOptions) {
  const now = options.now ?? Date.now
  const createId = options.createId ?? (() => randomUUID())
  const pending = new Map<string, PendingApproval>()

  function clearTimer(entry: PendingApproval | undefined): void {
    if (!entry?.timer) return
    clearTimeout(entry.timer)
    entry.timer = undefined
  }

  /** 到期收尾：按拒绝 resolve 并广播 expired，让界面收起卡片而不是静默消失。 */
  function expire(id: string): boolean {
    const entry = pending.get(id)
    if (!entry) return false
    pending.delete(id)
    clearTimer(entry)
    const decision: ApprovalDecision = { approved: false, remember: false }
    options.emitEvent({ kind: 'resolved', id, approved: false, remember: false, expired: true })
    entry.resolve(decision)
    return true
  }

  function scheduleExpiry(entry: PendingApproval): void {
    const expiresAt = entry.request.expiresAt
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return
    const delay = Math.min(Math.max(0, expiresAt - now()), MAX_TIMER_DELAY_MS)
    if (delay <= 0) {
      expire(entry.request.id)
      return
    }
    const timer = setTimeout(() => expire(entry.request.id), delay)
    timer.unref?.()
    entry.timer = timer
  }

  function settle(id: string, approved: boolean, remember = false, answers?: string[][], supplement?: string): boolean {
    const entry = pending.get(id)
    if (!entry) return false
    pending.delete(id)
    clearTimer(entry)
    const note = supplement?.trim()
    const decision: ApprovalDecision = { approved, remember: approved && remember, ...(answers !== undefined ? { answers } : {}), ...(note ? { supplement: note } : {}) }
    options.emitEvent({ kind: 'resolved', id, approved: decision.approved, remember: decision.remember, ...(answers !== undefined ? { answers } : {}), ...(note ? { supplement: note } : {}) })
    entry.resolve(decision)
    return true
  }

  function request(input: ApprovalRequestInput): Promise<ApprovalDecision> {
    const request: ApprovalRequest = { ...input, id: input.id ?? createId(), createdAt: now() }
    let resolve: (decision: ApprovalDecision) => void = () => undefined
    const decision = new Promise<ApprovalDecision>((resolveDecision) => {
      resolve = resolveDecision
    })
    const entry: PendingApproval = { request, resolve }
    pending.set(request.id, entry)
    options.emitEvent({ kind: 'requested', request })
    options.notifyRequest?.(request)
    scheduleExpiry(entry)
    return decision
  }

  function respond(id: string, approved: boolean, remember = false, answers?: string[][], supplement?: string): boolean {
    return settle(id, approved, remember, answers, supplement)
  }

  /** 请求方自行结束时回收挂起项（worker 取消/崩溃），界面按“已取消”收起审批卡。 */
  function discard(id: string): boolean {
    return settle(id, false, false)
  }

  function list(): ApprovalRequest[] {
    return [...pending.values()].map((entry) => entry.request)
  }

  return { request, respond, discard, list }
}

export type ApprovalService = ReturnType<typeof createApprovalService>
