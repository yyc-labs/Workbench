import type { AgentSessionMeta, AgentTurnState } from '../../shared/agentRuntime/types'

/** 会话仍会继续占用输入（排队 / 运行中 / 等审批）。 */
export function isAgentTurnBusy(turn: AgentTurnState): boolean {
  return turn.status === 'queued' || turn.status === 'running' || turn.status === 'waiting-approval'
}

/** 会话是否正在跑（含排队与等待审批）。 */
export function isAgentSessionBusy(meta: AgentSessionMeta): boolean {
  return isAgentTurnBusy(meta.turn)
}

/** 按线程 id 判忙：浏览器卡片只拿到 threadId，不关心项目。 */
export function isAgentThreadBusy(sessions: readonly AgentSessionMeta[], threadId: string): boolean {
  return sessions.some((meta) => meta.ref.sessionId === threadId && isAgentSessionBusy(meta))
}
