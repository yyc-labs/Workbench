import type { LocalAgentContextBreakdown } from '../../../shared/localAgent/types'

/**
 * 粗略 token 估算：CJK 字符按 1 个 token，其余非空白字符按 1/4 个 token。
 * 只用于给各类上下文排序，最终会按上游真实 inputTokens 归一。
 */
export function estimateTextTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x2e80) cjk += 1
    else if (!/\s/.test(char)) other += 1
  }
  return cjk + other / 4
}

export interface ContextParts {
  systemPrompt: number
  tools: number
  messages: number
  currentInput: number
}

/** 把估算的四类占比按真实 inputTokens 归一，剩余部分记为 other（角色标记、格式开销等）。 */
export function distributeContextTokens(parts: ContextParts, inputTokens: number): LocalAgentContextBreakdown {
  const total = parts.systemPrompt + parts.tools + parts.messages + parts.currentInput
  const scaled = { systemPrompt: 0, tools: 0, messages: 0, currentInput: 0 }
  if (total > 0 && inputTokens > 0) {
    // 向下取整，四类之和不会超过真实用量；零头和角色标记等开销统一记入 other。
    scaled.systemPrompt = Math.floor((parts.systemPrompt / total) * inputTokens)
    scaled.tools = Math.floor((parts.tools / total) * inputTokens)
    scaled.messages = Math.floor((parts.messages / total) * inputTokens)
    scaled.currentInput = Math.floor((parts.currentInput / total) * inputTokens)
  }
  const used = scaled.systemPrompt + scaled.tools + scaled.messages + scaled.currentInput
  return { inputTokens: Math.max(0, inputTokens), ...scaled, other: Math.max(0, inputTokens - used) }
}
