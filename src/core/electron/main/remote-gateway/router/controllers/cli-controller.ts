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
