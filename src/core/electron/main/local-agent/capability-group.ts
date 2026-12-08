import { createHash } from 'node:crypto'
import type { LocalAgentRunTaskToolMode } from '../../../shared/localAgent/types'
import { localAgentToolDefinitionsForModel, type OpenAiToolDefinition } from './tools/specs'

/** 系统提示词版本：提示词/工具规则结构变化时递增，线程快照据此记录是哪一版生成的前缀。 */
export const AGENT_PROMPT_REVISION = 10

/**
 * 能力组：tools 与 system prompt 只在组内保持一致。
 * 组内切换模型/重试不重建；跨组（换视觉能力、浏览器开关、shell、提示词版本）才允许重建一次。
 */
export interface LocalAgentCapabilityGroup {
  promptRevision: number
  shellLabel?: string
  supportsVision: boolean
  browserEnabled: boolean
  pageScript: boolean
}

export interface LocalAgentToolSurface {
  definitions: readonly OpenAiToolDefinition[]
  /** 请求里实际下发的工具定义序列化结果：同一组内逐字节一致，缓存前缀据此稳定。 */
  json: string
  hash: string
}

const toolSurfaceCache = new Map<string, LocalAgentToolSurface>()

export function resolveCapabilityGroup(input: { shellLabel?: string; supportsVision: boolean; browserEnabled: boolean; pageScript: boolean; promptRevision?: number }): LocalAgentCapabilityGroup {
  return {
    promptRevision: input.promptRevision ?? AGENT_PROMPT_REVISION,
    ...(input.shellLabel ? { shellLabel: input.shellLabel } : {}),
    supportsVision: input.supportsVision === true,
    browserEnabled: input.browserEnabled === true,
    pageScript: input.pageScript === true,
  }
}

/** 组键在序列化末尾追加字段：历史快照从不比对组键，旧值不受影响。 */
export function capabilityGroupKey(group: LocalAgentCapabilityGroup): string {
  return JSON.stringify({ v: group.promptRevision, shell: group.shellLabel ?? '', vision: group.supportsVision, browser: group.browserEnabled, script: group.pageScript })
}

/**
 * 工具面只依赖视觉/浏览器/页面脚本/子代理/提问可用性、是否带主 Agent 专属工具，以及运行任务工具的暴露方式；
 * shell 与提示词版本只影响 system prompt。runTaskToolMode 只进入工具面缓存键，不进能力组组键。
 */
export function capabilityGroupToolSurface(group: Pick<LocalAgentCapabilityGroup, 'supportsVision' | 'browserEnabled' | 'pageScript'>, allowSubagent = true, allowAskUser = true, allowMainAgentTools = true, runTaskToolMode: LocalAgentRunTaskToolMode = 'merged'): LocalAgentToolSurface {
  const cacheKey = `${group.supportsVision ? 1 : 0}:${group.browserEnabled ? 1 : 0}:${group.pageScript ? 1 : 0}:${allowSubagent ? 1 : 0}:${allowAskUser ? 1 : 0}:${allowMainAgentTools ? 1 : 0}:${runTaskToolMode}`
  const cached = toolSurfaceCache.get(cacheKey)
  if (cached) return cached
  const definitions = localAgentToolDefinitionsForModel(group.supportsVision, group.browserEnabled, allowSubagent, allowAskUser, allowMainAgentTools, runTaskToolMode, group.pageScript)
  const json = JSON.stringify(definitions)
  const surface: LocalAgentToolSurface = { definitions, json, hash: createHash('sha256').update(json).digest('hex') }
  toolSurfaceCache.set(cacheKey, surface)
  return surface
}
