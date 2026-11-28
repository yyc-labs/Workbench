/**
 * 拉起模板解析：provider 自带的声明优先（动态 provider 可在 JSON 里自定义），
 * 其次内置模板表；两者都没有时返回 null，由调用方按「agent 名即命令名」兜底。
 */
import type { AgentLaunchTemplate } from '../../../shared/agentHistory/agentLaunch'
import { builtinAgentLaunchTemplate } from '../../../shared/agentHistory/agentLaunch'
import type { AgentHistoryProviderRegistry } from './provider-registry'

export function resolveAgentLaunchTemplate(agent: string, providers?: AgentHistoryProviderRegistry | null): AgentLaunchTemplate | null {
  return providers?.find(agent)?.launch ?? builtinAgentLaunchTemplate(agent) ?? null
}
