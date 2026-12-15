/**
 * CodeBuddy ACP Adapter 描述符（docs/reference/agent-runtime-architecture.md §9.2）。
 * 未声明的高阶能力由能力快照门控，不影响 Adapter 调用路径。
 * 2.191.1 实机：stdio ACP 可用，initialize 只认 v1（v2 请求回退）；
 * session/new 必须带 mcpServers；session/load 可用并回放通知；list/resume/fork/close 未声明；无 steer。
 *
 * 轮次收尾：实机存在「输出完成、session_info_update 报 agentPhase=idle，但不回 session/prompt 响应」的情况，
 * 需要按相位通知兜底结算，否则 Turn 永远停在 running。
 */
import type { AgentAdapterDescriptor } from './adapter'
import { AcpAgentAdapter, type AcpAgentAdapterOptions } from './acp/acp-adapter'

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** CodeBuddy 在 session_info_update 的 `_meta` 里带 `codebuddy.ai/agentPhase` 与 `messageRequestId`。 */
function codeBuddyTurnPhaseOf(update: Record<string, unknown>): { phase: 'active' | 'idle'; turnKey?: string } | null {
  const meta = asRecord(update._meta)
  const phaseRecord = asRecord(meta?.['codebuddy.ai/agentPhase'])
  const phase = typeof phaseRecord?.phase === 'string' ? phaseRecord.phase : null
  if (!phase) return null
  const turnKey = typeof meta?.['codebuddy.ai/messageRequestId'] === 'string' ? (meta['codebuddy.ai/messageRequestId'] as string) : undefined
  return { phase: phase === 'idle' ? 'idle' : 'active', ...(turnKey ? { turnKey } : {}) }
}

/**
 * CodeBuddy 的 session/load 会先回响应、再按 `codebuddy.ai/historyReplay` 的 start/end
 * 流式回放整段历史；这些通知晚于响应到达，连接层捕获不到，需要在 Adapter 里按回放处理。
 */
function codeBuddyHistoryReplayOf(update: Record<string, unknown>): 'start' | 'end' | null {
  const marker = asRecord(update._meta)?.['codebuddy.ai/historyReplay']
  return marker === 'start' || marker === 'end' ? marker : null
}

export const CODEBUDDY_ACP_DESCRIPTOR: AgentAdapterDescriptor = {
  agentId: 'codebuddy',
  label: 'CodeBuddy',
  protocol: 'acp',
  command: 'codebuddy',
  args: ['--acp'],
  enableV2: false,
  turnPhaseOf: codeBuddyTurnPhaseOf,
  historyReplayOf: codeBuddyHistoryReplayOf,
  // 实机 cancel barrier 为 500ms：留 200ms 余量，避免取消后排队消息被短路成 Interrupted by user。
  cancelCooldownMs: 700,
}

export function createCodeBuddyAdapter(options: Omit<AcpAgentAdapterOptions, 'descriptor'>): AcpAgentAdapter {
  return new AcpAgentAdapter({ ...options, descriptor: CODEBUDDY_ACP_DESCRIPTOR })
}
