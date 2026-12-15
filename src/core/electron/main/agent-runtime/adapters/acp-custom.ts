/**
 * 用户自定义 ACP Agent 描述符（设置 → Agent → ACP，对齐 Zed `agent_servers`）。
 *
 * 配置只追加在内置 Agent 之后：id 冲突在 config 归一化阶段已被拒绝/改名，
 * 这里只做「配置项 → 描述符」的纯转换，能力仍由 initialize 握手与策略交集决定。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentRuntimeAcpAgentConfig } from '../../../../shared/types'
import type { AgentAdapterDescriptor } from './adapter'

/** `~/xxx`、`~\xxx` 展开到用户目录；其余原样返回（PATH 名、绝对路径）。 */
export function expandHomePath(command: string): string {
  if (command === '~') return homedir()
  if (command.startsWith('~/') || command.startsWith('~\\')) return join(homedir(), command.slice(2))
  return command
}

export function buildCustomAcpDescriptors(agents: readonly AgentRuntimeAcpAgentConfig[]): AgentAdapterDescriptor[] {
  const descriptors: AgentAdapterDescriptor[] = []
  for (const agent of agents) {
    if (agent.disabled) continue
    const command = expandHomePath(agent.command.trim())
    if (!command) continue
    descriptors.push({
      agentId: agent.id,
      label: agent.label,
      protocol: 'acp',
      command,
      ...(agent.args?.length ? { args: agent.args } : {}),
      ...(agent.env ? { env: agent.env } : {}),
      ...(agent.enableV2 ? { enableV2: true } : {}),
      ...(agent.defaultModeId ? { defaultModeId: agent.defaultModeId } : {}),
    })
  }
  return descriptors
}
