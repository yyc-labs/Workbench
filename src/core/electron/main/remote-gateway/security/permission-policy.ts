import { EVENT_SCOPE, METHOD_SCOPE, type RemoteEventName, type RemoteMethod, type RemoteScope } from '../../../../../../packages/remote-protocol/src'
import type { ApprovalRequest } from '../../../../shared/approval/types'

export function canCallMethod(scopes: readonly RemoteScope[], method: RemoteMethod): boolean {
  const required = METHOD_SCOPE[method]
  return required === null || scopes.includes(required)
}

export function canReceiveEvent(scopes: readonly RemoteScope[], event: RemoteEventName): boolean {
  const required = EVENT_SCOPE[event]
  return required === null || scopes.includes(required)
}

/**
 * 高危审批默认仅电脑端可批：danger 命令与不可备份的永久写入。
 * 手机收到 DESKTOP_CONFIRMATION_REQUIRED，审批继续保持挂起。
 */
export function requiresDesktopConfirmation(request: ApprovalRequest): boolean {
  if (request.danger === true) return true
  if (request.kind === 'file-write' && request.context?.permanent === true) return true
  return false
}

/** 事件 data 里带正文的消息事件要求 transcript:read（§8.2）；Scope 映射已覆盖，这里只是显式说明。 */
export const CONTENT_EVENTS: RemoteEventName[] = ['agent.message', 'agent.message-delta', 'agent.compress-progress']
