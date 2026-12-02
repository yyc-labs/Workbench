import type { LocalAgentContextBreakdown } from '../../../shared/localAgent/types'
import { DEFAULT_LOCAL_AGENT_IMAGE_TOKENS } from '../../../shared/localAgent/types'
import { estimateTextTokens } from './context-breakdown'
import type { LlmChatMessage } from './llm-client'

/** 摘要消息的统一前缀，便于识别并避免重复压缩时混淆。 */
export const COMPRESSION_SUMMARY_PREFIX = '[Earlier context summary]'

const MAX_CONTENT_CHARS = 2_000
const MAX_TOOL_CONTENT_CHARS = 1_000
const MAX_TOOL_ARG_CHARS = 300
const MIN_HEAD_MESSAGES = 4

const COMPRESSION_INSTRUCTIONS = [
  'You compress earlier conversation history for an autonomous coding agent. Read the transcript and write a compact, factual summary the agent can use as background afterwards.',
  '',
  'Keep: the user goals and constraints, decisions made, files read or modified (exact project-relative paths), important command results, current state and open todos.',
  'Drop: large code blocks, verbose tool output, greetings and redundancy. Do not invent facts.',
  'Write in the language of the conversation. Output plain Markdown, at most 600 words.',
].join('\n')

export interface CompressionPlan {
  head: LlmChatMessage[]
  tail: LlmChatMessage[]
}

function estimateMessageTokens(message: LlmChatMessage, imageTokens: number): number {
  const toolArgs = message.tool_calls?.reduce((sum, call) => sum + estimateTextTokens(call.function.arguments), 0) ?? 0
  const images = (message.images?.length ?? 0) * imageTokens
  return estimateTextTokens(message.content) + toolArgs + images + 4
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * 找出压缩切分点：优先保留最近一轮用户输入及其后的全部消息，头部从更早的 user 消息切起。
 * 手动压缩在整段会话都落在最近一轮时（如单轮长任务已占满窗口），允许 allowWithinTurn
 * 退化为轮内切分：按 keepPercent 保留尾部窗口，头部汇总更早的内容。两种切分都不会把
 * assistant tool_calls 与对应 tool 结果拆开。
 */
export function planContextCompression(messages: LlmChatMessage[], options: { contextWindow: number; keepPercent: number; allowWithinTurn?: boolean; imageTokens?: number }): CompressionPlan | null {
  const window = Math.max(1, options.contextWindow)
  const keepBudget = Math.max(1, Math.floor((window * Math.min(50, Math.max(5, options.keepPercent))) / 100))
  const imageTokens = options.imageTokens ?? DEFAULT_LOCAL_AGENT_IMAGE_TOKENS
  const tailStart = findTailStart(messages, keepBudget, imageTokens)

  let lastUser = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      lastUser = index
      break
    }
  }
  if (lastUser > 0) {
    let start = Math.min(tailStart, lastUser)
    // 对齐到 user 边界，避免从工具调用组中间切开。
    while (start > 0 && messages[start].role !== 'user') start -= 1
    const plan = buildPlan(messages, start, MIN_HEAD_MESSAGES)
    if (plan) return plan
    // 单条大消息可能占满保留预算，对齐到更早的 user 边界后头部为空或太短；
    // 整段会话仍超出保留窗口时，退到「只保留最近一轮」，把最近一轮之前的全部内容纳入摘要。
    if (tailStart > 0 && start !== lastUser) {
      const tailOnly = buildPlan(messages, lastUser, MIN_HEAD_MESSAGES)
      if (tailOnly) return tailOnly
    }
  }

  if (!options.allowWithinTurn) return null

  // 轮内切分：尾部不能以孤立的 tool 结果开头，否则上游会拒绝这段上下文。
  let start = tailStart
  while (start < messages.length && messages[start].role === 'tool') start += 1
  return buildPlan(messages, start, 2)
}

function findTailStart(messages: LlmChatMessage[], keepBudget: number, imageTokens: number): number {
  let used = 0
  let start = messages.length
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    used += estimateMessageTokens(messages[index], imageTokens)
    start = index
    if (used >= keepBudget) break
  }
  return start
}

function buildPlan(messages: LlmChatMessage[], start: number, minHeadMessages: number): CompressionPlan | null {
  if (start <= 0 || start >= messages.length) return null
  const head = messages.slice(0, start)
  if (head.length < minHeadMessages) return null
  return { head, tail: messages.slice(start) }
}

export function estimateMessagesTokens(messages: LlmChatMessage[], imageTokens = DEFAULT_LOCAL_AGENT_IMAGE_TOKENS): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message, imageTokens), 0)
}

/**
 * 压缩后用消息 token 的估算比例缩放真实用量：system/tools 不随压缩变化，
 * 只按消息占比缩减，让输入卡立即显示近似结果（下一次真实调用后会被覆盖）。
 */
export function rescaleUsageAfterCompression(breakdown: LocalAgentContextBreakdown, contextTokens: number, beforeTokens: number, afterTokens: number): { contextTokens: number; contextBreakdown: LocalAgentContextBreakdown } {
  if (beforeTokens <= 0 || afterTokens >= beforeTokens) return { contextTokens, contextBreakdown: breakdown }
  const scaledMessages = Math.round((breakdown.messages * afterTokens) / beforeTokens)
  const saved = breakdown.messages - scaledMessages
  return {
    contextTokens: Math.max(1, contextTokens - saved),
    contextBreakdown: { ...breakdown, inputTokens: Math.max(1, breakdown.inputTokens - saved), messages: scaledMessages },
  }
}

function serializeMessage(message: LlmChatMessage, index: number): string {
  const parts = [`#${index + 1} ${message.role}`]
  if (message.role === 'tool') {
    if (message.content.trim()) parts.push(truncate(message.content, MAX_TOOL_CONTENT_CHARS))
  } else if (message.content.trim()) {
    parts.push(truncate(message.content, MAX_CONTENT_CHARS))
  }
  if (message.tool_calls?.length) {
    parts.push(`tool calls: ${message.tool_calls.map((call) => `${call.function.name}(${truncate(call.function.arguments, MAX_TOOL_ARG_CHARS)})`).join(', ')}`)
  }
  return parts.join('\n')
}

/** 摘要请求：单独的 system 指令 + 序列化后的被压缩消息。 */
export function buildCompressionRequest(head: LlmChatMessage[]): LlmChatMessage[] {
  const transcript = head.map((message, index) => serializeMessage(message, index)).join('\n\n')
  return [
    { role: 'system', content: COMPRESSION_INSTRUCTIONS },
    { role: 'user', content: transcript },
  ]
}

export function buildSummaryMessage(summary: string): LlmChatMessage {
  return { role: 'system', content: `${COMPRESSION_SUMMARY_PREFIX}\n${summary.trim()}` }
}
