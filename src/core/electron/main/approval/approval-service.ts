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
}

export function createApprovalService(options: ApprovalServiceOptions) {
  const now = options.now ?? Date.now
  const createId = options.createId ?? (() => randomUUID())
  const pending = new Map<string, PendingApproval>()

  function settle(id: string, approved: boolean, remember = false, answers?: string[][], supplement?: string): boolean {
    const entry = pending.get(id)
    if (!entry) return false
    pending.delete(id)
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
    pending.set(request.id, { request, resolve })
    options.emitEvent({ kind: 'requested', request })
    options.notifyRequest?.(request)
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
