import type { RemoteScope } from './scopes'

export const REMOTE_EVENTS = [
  'connection.ready',
  'connection.closed',
  'hostKey.announced',
  'pairing.pending',
  'pairing.approved',
  'pairing.rejected',
  'agent.status',
  'agent.retry',
  'agent.thread-renamed',
  'agent.approval-resolved',
  'agent.message',
  'agent.message-delta',
  'agent.compress-progress',
  'approval.requested',
  'approval.resolved',
  'thread.deleted',
  'run.deleted',
] as const

export type RemoteEventName = (typeof REMOTE_EVENTS)[number]

/** null = 已认证即可接收；否则要求对应 Scope。 */
export const EVENT_SCOPE: Record<RemoteEventName, RemoteScope | null> = {
  'connection.ready': null,
  'connection.closed': null,
  'hostKey.announced': null,
  'pairing.pending': null,
  'pairing.approved': null,
  'pairing.rejected': null,
  'agent.status': 'agent:read',
  'agent.retry': 'agent:read',
  'agent.thread-renamed': 'agent:read',
  'agent.approval-resolved': 'agent:read',
  'agent.message': 'transcript:read',
  'agent.message-delta': 'transcript:read',
  'agent.compress-progress': 'transcript:read',
  'approval.requested': 'approval:read',
  'approval.resolved': 'approval:read',
  'thread.deleted': 'agent:read',
  'run.deleted': 'agent:read',
}

export type RemoteEventBody = {
  'connection.ready': { streamId: string; serverTime: number; deviceId: string }
  'connection.closed': { reason: string }
  'hostKey.announced': { hostId: string; spki: string; effectiveAt: number }
  'pairing.pending': { requestId: string; expiresAt: number; deviceName: string; verificationCode: string }
  'pairing.approved': { device: { deviceId: string; name: string; platform: string }; scopes: RemoteScope[] }
  'pairing.rejected': { reason?: string }
  'agent.status': Record<string, unknown> & { projectId: string; runId: string; status: string }
  'agent.retry': Record<string, unknown> & { projectId: string; runId: string }
  'agent.thread-renamed': Record<string, unknown> & { projectId: string; threadId: string; title: string }
  'agent.approval-resolved': Record<string, unknown> & { projectId: string; runId: string }
  'agent.message': Record<string, unknown> & { projectId: string; runId: string }
  'agent.message-delta': Record<string, unknown> & { projectId: string; runId: string; messageId: string; content: string }
  'agent.compress-progress': Record<string, unknown> & { projectId: string; threadId: string }
  'approval.requested': { request: Record<string, unknown> & { id: string } }
  'approval.resolved': { id: string; approved: boolean }
  'thread.deleted': { projectId: string; threadId: string }
  'run.deleted': { projectId: string; threadId: string; runId: string }
}
