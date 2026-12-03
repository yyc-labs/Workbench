import type { LocalAgentChatMessage } from '../../../shared/localAgent/types'

/**
 * 取消/中断发生在流式输出中途时使用：把已经展示出来的部分助手产出补进模型侧消息数组，
 * 保证上下文快照与用户看到的历史一致（正常情况下这条消息在请求完成路径里已入数组，不会重复调用）。
 */
export function appendPartialAssistantMessage(messages: LocalAgentChatMessage[], partial: { content: string; reasoning?: string }): boolean {
  const reasoning = partial.reasoning?.trim() ? partial.reasoning : undefined
  if (!partial.content.trim() && !reasoning) return false
  messages.push({ role: 'assistant', content: partial.content, ...(reasoning ? { reasoning } : {}) })
  return true
}
