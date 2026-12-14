import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import type { RemoteConnection } from '../../gateway/connection'
import type { RemoteRouterDeps } from '../context'

/** CLI Agent 会话列表（可按项目过滤）。 */
export async function listCliSessions(deps: RemoteRouterDeps, params: { projectId?: string; limit?: number }) {
  const sessions = deps.cliTranscript.listSessions(params.projectId)
  // 单帧有字节上限（MAX_FRAME_BYTES），全量会话会撑爆响应帧导致手机端直接丢帧。
  // 列表页只需最近会话的索引，默认截断到安全条数；需要更多时由调用方显式分页。
  const limit = Math.min(params.limit ?? 100, 200)
  const page = sessions.slice(0, limit)
  deps.log?.('info', `[cli-debug] listCliSessions projectId=${params.projectId ?? '(all)'} total=${sessions.length} returned=${page.length}`)
  return { sessions: page }
}

/** CLI Agent 会话历史（分页）。 */
export async function getCliSessionHistory(deps: RemoteRouterDeps, params: { sessionId: string; before?: number; limit?: number }) {
  const messages = deps.cliTranscript.getSessionHistory(params.sessionId, params.before, params.limit)
  deps.log?.('info', `[cli-debug] getCliSessionHistory sessionId=${params.sessionId} count=${messages.length}`)
  return { sessionId: params.sessionId, messages }
}

/**
 * 订阅一个 CLI 会话：先确认会话存在（按 sessionId 反查到源文件），再按连接记账。
 * 回执带 messageCount，手机据此判断首屏拉取是否落后于已经到达的实时事件。
 */
export function subscribeCliSession(deps: RemoteRouterDeps, connection: RemoteConnection, params: { sessionId: string }) {
  try {
    return deps.cliSubscriptions.subscribe(connection, params.sessionId)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'SESSION_NOT_FOUND') throw new RemoteProtocolError('NOT_FOUND', 'CLI session not found.')
    if (message === 'SUBSCRIPTION_LIMIT') throw new RemoteProtocolError('RATE_LIMITED', 'Too many CLI session subscriptions.')
    throw error
  }
}

/** 退订：all=true 清空该连接的全部 CLI 订阅；不传 sessionId 也等价于清空。 */
export function unsubscribeCliSession(deps: RemoteRouterDeps, connection: RemoteConnection, params: { sessionId?: string; all?: boolean }) {
  return deps.cliSubscriptions.unsubscribe(connection, params)
}
