/**
 * 审批与会话的绑定规则（docs/reference/agent-runtime-architecture.md §8.2 / §13.5）。
 *
 * - 审批 id 带会话键：取消 / 断线时能按会话精确回收，不误伤其它会话的卡片；
 * - 挂起期限独立于命令 `timeoutSec`（D8：600 秒后按拒绝收尾）。
 * 纯函数 + 模块内序号，不持有挂起项本身。
 */

import { sessionRefKey } from '../../../shared/agentRuntime/sessionKeys'
import type { ApprovalContext } from '../../../shared/approval/types'

export type SessionApprovalRef = NonNullable<ApprovalContext['sessionRef']>

/** 审批挂起期限（D8）：600 秒后 discard 并按拒绝收尾。 */
export const APPROVAL_PENDING_EXPIRY_MS = 600_000

let hostApprovalCounter = 0

function sessionKeyOf(ref: SessionApprovalRef | null | undefined): string | null {
  if (!ref) return null
  try {
    return sessionRefKey(ref)
  } catch {
    // 字段不全的引用不能当键：退回随机 id，避免把不同会话的审批混成一个。
    return null
  }
}

/** 会话键（与 sessionRefKey 同口径），缺省或非法引用返回 null。 */
export function approvalSessionKey(ref: SessionApprovalRef | null | undefined): string | null {
  return sessionKeyOf(ref)
}

/** host 审批 id：`<会话键>:host:<operation>:<序号>`，作废时能按会话前缀回收。 */
export function hostApprovalId(ref: SessionApprovalRef | null | undefined, operation: string): string | undefined {
  const key = sessionKeyOf(ref)
  if (!key) return undefined
  hostApprovalCounter += 1
  return `${key}:host:${operation}:${hostApprovalCounter}`
}

/** permission 审批 id：`<会话键>:perm:<协议 requestId>`，同一请求重放时幂等。 */
export function permissionApprovalId(ref: SessionApprovalRef | null | undefined, requestId: string): string | undefined {
  const key = sessionKeyOf(ref)
  if (!key) return undefined
  return `${key}:perm:${requestId}`
}

export function approvalExpiresAt(at: number = Date.now()): number {
  return at + APPROVAL_PENDING_EXPIRY_MS
}

/** 挂起项是否属于该会话：没有会话归属的审批不参与按会话作废。 */
export function approvalBelongsToSession(request: { context?: ApprovalContext }, ref: SessionApprovalRef): boolean {
  const target = sessionKeyOf(ref)
  if (!target) return false
  return sessionKeyOf(request.context?.sessionRef) === target
}

export interface SessionApprovalSink {
  list: () => Array<{ id: string; context?: ApprovalContext }>
  discard: (id: string) => boolean
}

/** 取消 / 断线：只丢弃该会话的挂起审批，返回实际收起的数量。 */
export function discardSessionApprovals(service: SessionApprovalSink, ref: SessionApprovalRef): number {
  let discarded = 0
  for (const request of service.list()) {
    if (!approvalBelongsToSession(request, ref)) continue
    if (service.discard(request.id)) discarded += 1
  }
  return discarded
}
