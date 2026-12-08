import type { LocalAgentContextBreakdown } from '../../../shared/localAgent/types'
import { estimateTextTokens } from './context-breakdown'
import type { LlmChatMessage } from './llm-client'

/** 交接摘要消息的统一前缀，便于识别并避免重复压缩时混淆。 */
export const COMPRESSION_SUMMARY_PREFIX = '[Earlier context summary]'

const MAX_CONTENT_CHARS = 2_000
const MAX_TOOL_CONTENT_CHARS = 1_000
const MAX_TOOL_ARG_CHARS = 300
/** 单次摘要请求的转录预算：历史全量汇总，超了从最早的消息开始丢，只把最近这段交给摘要模型。 */
const MAX_TRANSCRIPT_CHARS = 400_000
/** 历史太短时不值得为压缩花一次模型调用。 */
const MIN_HANDOFF_MESSAGES = 4

const COMPRESSION_INSTRUCTIONS = [
  'You write a handoff brief for an autonomous coding agent whose conversation is about to be cleared.',
  'After this brief replaces the whole history, the agent keeps only this text — everything else is gone.',
  '',
  'Write what it needs to keep going:',
  '- What is being worked on right now, in the direction the most recent work actually took. If that drifted from the original request, describe the current direction only.',
  '- What has been done: files read or modified (exact project-relative paths), commands run and their key results, failures and how they were resolved.',
  '- What is still open: concrete next steps, and anything that must not be touched.',
  '- The most recent tool result worth remembering (a few lines at most).',
  '',
  'Drop: lengthy code blocks, verbose tool output, greetings, repetition. Never invent facts.',
  'Write in the language of the conversation. Output plain Markdown, at most 600 words.',
].join('\n')

export interface HandoffPlan {
  /** 即将被丢弃、交给摘要模型的历史消息（不含固定前缀）。 */
  head: LlmChatMessage[]
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/**
 * 交接式压缩的判定：历史够长就整段交给摘要模型，摘要之后全部丢弃。
 *
 * 这里刻意不再计算「保留最近多少」——按轮切分会在单轮长任务里退化成保留几乎全部历史
 * （tail 一直是同一轮的工具消息），压缩后占用仍然贴边；交接式把边界选在「整段历史」上，
 * 压缩结果与历史长度无关。
 */
export function planContextHandoff(messages: LlmChatMessage[]): HandoffPlan | null {
  if (messages.length < MIN_HANDOFF_MESSAGES) return null
  return { head: messages }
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

/**
 * 摘要请求：单独的 system 指令 + 序列化后的历史。
 * 转录超出预算时保留最近的部分——历史越靠后越贴近当前状态，早期内容基本已被后续步骤覆盖。
 */
export function buildCompressionRequest(head: LlmChatMessage[]): LlmChatMessage[] {
  const serialized = head.map((message, index) => serializeMessage(message, index))
  const kept: string[] = []
  let used = 0
  for (let index = serialized.length - 1; index >= 0; index -= 1) {
    const next = used + serialized[index].length + 2
    if (kept.length > 0 && next > MAX_TRANSCRIPT_CHARS) break
    used = next
    kept.push(serialized[index])
  }
  kept.reverse()
  const omitted = serialized.length - kept.length
  const transcript = [...(omitted > 0 ? [`(${omitted} earlier messages omitted)`] : []), ...kept].join('\n\n')
  return [
    { role: 'system', content: COMPRESSION_INSTRUCTIONS },
    { role: 'user', content: transcript },
  ]
}

export function buildSummaryMessage(summary: string): LlmChatMessage {
  return { role: 'system', content: `${COMPRESSION_SUMMARY_PREFIX}\n${summary.trim()}` }
}

/**
 * 交接后的用量口径：摘要之后只剩「固定前缀 + 摘要」，与旧历史无关，所以不再按比例缩放旧值，
 * 直接用 system/tools 的真实分区加摘要估算重算，界面数字会真的掉到个位数百分比。
 */
export function estimateHandoffUsage(breakdown: LocalAgentContextBreakdown, summary: string): { contextTokens: number; contextBreakdown: LocalAgentContextBreakdown } {
  const messages = Math.max(1, Math.round(estimateTextTokens(`${COMPRESSION_SUMMARY_PREFIX}\n${summary.trim()}`)))
  const inputTokens = Math.max(1, Math.round(breakdown.systemPrompt + breakdown.tools + messages))
  return {
    contextTokens: inputTokens,
    contextBreakdown: { systemPrompt: breakdown.systemPrompt, tools: breakdown.tools, messages, currentInput: 0, other: 0, inputTokens },
  }
}
