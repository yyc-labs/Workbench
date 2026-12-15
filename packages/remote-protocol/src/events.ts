import type { RemoteScope } from './scopes'

export const REMOTE_EVENTS = [
  'connection.ready',
  'connection.closed',
  'hostKey.announced',
  'pairing.pending',
  'pairing.approved',
  'pairing.rejected',
  'approval.requested',
  'approval.resolved',
  /** 统一会话事件：按会话订阅投递，带 per-session seq 供断线续传与去重。 */
  'agent.session-event',
  /** 事件缺失（超出缓冲/单帧预算）时下发：客户端据此转拉快照。 */
  'agent.session-snapshot',
  /** 订阅方落后过多：客户端应从 afterSeq 之后重新拉历史。 */
  'agent.session-resync',
  /** 会话元信息（标题/状态/能力）变化：不需要订阅正文也能刷新会话列表。 */
  'agent.session-meta',
  'files.dirty',
  'files.changed',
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
  'approval.requested': 'approval:read',
  'approval.resolved': 'approval:read',
  // 统一会话事件含正文，与历史同敏感度，复用 transcript:read。
  'agent.session-event': 'transcript:read',
  'agent.session-snapshot': 'transcript:read',
  'agent.session-resync': 'transcript:read',
  'agent.session-meta': 'transcript:read',
  'files.dirty': 'project:files:read',
  'files.changed': 'project:files:read',
}

export type RemoteEventBody = {
  'connection.ready': { streamId: string; serverTime: number; deviceId: string }
  'connection.closed': { reason: string }
  'hostKey.announced': { hostId: string; spki: string; effectiveAt: number }
  'pairing.pending': { requestId: string; expiresAt: number; deviceName: string; verificationCode: string }
  'pairing.approved': { device: { deviceId: string; name: string; platform: string }; scopes: RemoteScope[] }
  'pairing.rejected': { reason?: string }
  'approval.requested': { request: Record<string, unknown> & { id: string } }
  'approval.resolved': { id: string; approved: boolean; remember?: boolean }
  /** 统一会话事件：event 为 AgentRuntimeEvent 原文，seq/eventId 与事件日志一致。 */
  'agent.session-event': { sessionRef: Record<string, unknown> & { sessionId: string }; seq: number; eventId: string; event: unknown }
  /** 权威快照：首次订阅或事件断层时替换本地状态。 */
  'agent.session-snapshot': { sessionRef: Record<string, unknown> & { sessionId: string }; snapshot: unknown }
  /** 断层提示：客户端从 afterSeq 之后重新拉 agent.session.history。 */
  'agent.session-resync': { sessionRef: Record<string, unknown> & { sessionId: string }; afterSeq: number }
  /** 会话元信息：标题 / 轮次状态 / 能力 / 归档状态；用于会话列表角标与判忙。 */
  'agent.session-meta': { meta: Record<string, unknown> & { ref: { sessionId: string } } }
  /**
   * 目录结构脏标记（只推「哪里变了」，不推列表也不推内容）。
   *
   * `dirs` 是与订阅命中的目录相对路径（'' 表示项目根）；
   * `dropped > 0` 表示该连接因背压丢了通知，客户端应整体失效该项目缓存后重取。
   */
  'files.dirty': { projectId: string; dirs: string[]; rootChanged: boolean; dropped: number }
  /** 订阅中的文件内容变更；客户端比对 `rev` 决定是否替换本地副本。 */
  'files.changed': { projectId: string; path: string; rev: string; size: number; mtimeMs: number }
}
