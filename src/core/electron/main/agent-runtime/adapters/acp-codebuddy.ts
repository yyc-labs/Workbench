/**
 * CodeBuddy ACP Adapter 描述符（docs/reference/agent-runtime-architecture.md §9.2）。
 * 未声明的高阶能力由能力快照门控，不影响 Adapter 调用路径。
 * 2.191.1 实机：stdio ACP 可用，initialize 只认 v1（v2 请求回退）；
 * session/new 必须带 mcpServers；session/load 可用并回放通知；list/resume/fork/close 未声明；无 steer。
 */
import type { AgentAdapterDescriptor } from './adapter'
import { AcpAgentAdapter, type AcpAgentAdapterOptions } from './acp/acp-adapter'

export const CODEBUDDY_ACP_DESCRIPTOR: AgentAdapterDescriptor = {
  agentId: 'codebuddy',
  label: 'CodeBuddy',
  protocol: 'acp',
  command: 'codebuddy',
  args: ['--acp'],
  enableV2: false,
}

export function createCodeBuddyAdapter(options: Omit<AcpAgentAdapterOptions, 'descriptor'>): AcpAgentAdapter {
  return new AcpAgentAdapter({ ...options, descriptor: CODEBUDDY_ACP_DESCRIPTOR })
}
