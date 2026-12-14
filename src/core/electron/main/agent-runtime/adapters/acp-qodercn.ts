/**
 * Qoder CN ACP Adapter 描述符（docs/reference/agent-runtime-architecture.md §9.2）。
 * `--acp` 是否存在、走 v1 还是 v2 由实机 probe 决定；这里默认 v1。
 * 实机 1.1.111：--acp 是隐藏参数（--help 不列），initialize 可用；clientCapabilities.elicitation
 * 必须是对象（布尔会被判 Invalid params）；initialize 的 sessionCapabilities 用空对象声明
 * list/resume/fork/close，按「出现即支持」解析。
 */
import type { AgentAdapterDescriptor } from './adapter'
import { AcpAgentAdapter, type AcpAgentAdapterOptions } from './acp/acp-adapter'

export const QODERCN_ACP_DESCRIPTOR: AgentAdapterDescriptor = {
  agentId: 'qodercn',
  label: 'Qoder CN',
  protocol: 'acp',
  command: 'qodercn',
  args: ['--acp'],
  enableV2: false,
}

export function createQoderCnAdapter(options: Omit<AcpAgentAdapterOptions, 'descriptor'>): AcpAgentAdapter {
  return new AcpAgentAdapter({ ...options, descriptor: QODERCN_ACP_DESCRIPTOR })
}
