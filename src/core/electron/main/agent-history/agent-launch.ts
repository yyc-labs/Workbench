/**
 * 拉起模板解析：provider 自带的声明优先（动态 provider 可在 JSON 里自定义），
 * 其次内置模板表；两者都没有时返回 null，由调用方按「agent 名即命令名」兜底。
 */
import type { AgentLaunchTemplate } from '../../../shared/agentHistory/agentLaunch'
import { builtinAgentLaunchTemplate } from '../../../shared/agentHistory/agentLaunch'
import type { AgentHistoryProviderRegistry } from './provider-registry'

export function resolveAgentLaunchTemplate(agent: string, providers?: AgentHistoryProviderRegistry | null): AgentLaunchTemplate | null {
  const declared = providers?.find(agent)?.launch
  // 显式 null 是「没有命令行入口」的声明，不能再回落内置模板表或「agent 名即命令」。
  if (declared === null) return null
  return declared ?? builtinAgentLaunchTemplate(agent) ?? null
}

/** 该 agent 能不能自动拉起：仅桌面端 provider（声明 `launch: null`）为 false，其余沿用既有兜底。 */
export function isAgentLaunchable(agent: string, providers?: AgentHistoryProviderRegistry | null): boolean {
  return providers?.find(agent)?.launch !== null
}
