import type { RemoteScope } from './scopes'

export const REMOTE_EVENTS = [
  'connection.ready',
  'connection.closed',
  'hostKey.announced',
  'pairing.pending',
  'pairing.approved',
  'pairing.rejected',
  'agent.status',
  'agent.pending-send',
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
  /** CLI Agent 会话正文增量：订阅该会话的设备实时收到新落盘的消息。 */
  'cli.message',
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
  'agent.status': 'agent:read',
  'agent.pending-send': 'agent:read',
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
  // CLI transcript 正文与 agent 历史同敏感度，复用 transcript:read。
  'cli.message': 'transcript:read',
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
  'agent.status': Record<string, unknown> & { projectId: string; runId: string; status: string; threadId?: string; startedAt?: number }
  /**
   * 电脑端窗口里「待发送」的排队条数变化（还没进主进程 run 队列那一部分）。
   * 手机只读展示，不做任何操作；count 为 0 表示这个会话已经不排了。
   */
  'agent.pending-send': { projectId: string; threadId: string; count: number }
  'agent.retry': Record<string, unknown> & { projectId: string; runId: string }
  'agent.thread-renamed': Record<string, unknown> & { projectId: string; threadId: string; title: string }
  'agent.approval-resolved': Record<string, unknown> & { projectId: string; runId: string }
  'agent.message': Record<string, unknown> & { projectId: string; runId: string }
  'agent.message-delta': Record<string, unknown> & { projectId: string; runId: string; messageId: string; content: string }
  'agent.compress-progress': Record<string, unknown> & { projectId: string; threadId: string }
  'approval.requested': { request: Record<string, unknown> & { id: string } }
  'approval.resolved': { id: string; approved: boolean; remember?: boolean }
  'thread.deleted': { projectId: string; threadId: string }
  'run.deleted': { projectId: string; threadId: string; runId: string }
  /**
   * CLI Agent 会话的增量消息。按会话订阅投递，只有订阅了该 sessionId 的设备能收到；
   * 消息形状与 cli.session.history 返回的一致，手机按 id 去重后直接 append。
   */
  'cli.message': Record<string, unknown> & { sessionId: string; messages: unknown[] }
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
