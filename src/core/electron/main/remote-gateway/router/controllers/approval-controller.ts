import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import { requiresDesktopConfirmation } from '../../security/permission-policy'
import type { RemoteRouterDeps } from '../context'

export async function listApprovals(deps: RemoteRouterDeps) {
  return { requests: deps.approvals.list() }
}

export async function respondApproval(deps: RemoteRouterDeps, params: { approvalId: string; approved: boolean; remember?: boolean; answers?: string[][]; supplement?: string }) {
  const request = deps.approvals.list().find((item) => item.id === params.approvalId)
  if (!request) throw new RemoteProtocolError('NOT_FOUND', 'Approval is no longer pending.')
  if (requiresDesktopConfirmation(request)) {
    throw new RemoteProtocolError('DESKTOP_CONFIRMATION_REQUIRED', 'This approval must be confirmed on the desktop.')
  }
  const accepted = deps.approvals.respond(params.approvalId, params.approved, params.remember === true, params.answers, params.supplement)
  if (!accepted) throw new RemoteProtocolError('NOT_FOUND', 'Approval is no longer pending.')
  return { ok: true }
}
