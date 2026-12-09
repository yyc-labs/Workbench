import type { LocalAgentMessage } from '../../shared/localAgent/types'
import type { LocalAgentQueuedMessage } from '../stores/appStore.types'

/**
 * 「立即发送」已受理、但没能在本轮对话里确认到落地的条目标记。
 *
 * 插话由 worker 在下一个安全边界才写进对话（长工具调用期间可能隔十几秒），这中间一旦因为它
 * 「本轮已结束」就被当成普通排队项，派发器会把它作为新 run 再发一次——用户看到的就是同一条消息发两次。
 * 标上这条错误既能让派发器跳过它，也能让卡片提示重试或移出，而不是伪装成一次普通发送失败。
 */
export const AGENT_QUEUE_INJECT_UNCONFIRMED = 'inject-unconfirmed'

/** 条目带着「已受理未确认」标记：既不参与自动派发，也不按普通发送失败渲染。 */
export function isAgentQueueItemUnconfirmed(item: Pick<LocalAgentQueuedMessage, 'error'>): boolean {
  return item.error === AGENT_QUEUE_INJECT_UNCONFIRMED
}

/**
 * 条目是否还压着一次「已受理、未落地」的插话：派发器看到它就跳过，避免同一条消息被再发一次。
 * 回执消息 id 一直保留，直到落地确认把条目移出队列，或用户点重试/移出。
 */
export function isAgentQueueItemPendingDelivery(item: Pick<LocalAgentQueuedMessage, 'sending' | 'steerMessageId' | 'error'>): boolean {
  if (isAgentQueueItemUnconfirmed(item)) return true
  return Boolean(item.sending) || Boolean(item.steerMessageId)
}

/** 落地确认的结论：移出队列 / 标成「未确认」（不再自动派发）/ 继续等。 */
export type AgentQueueSteerResolution = 'remove' | 'flag-unconfirmed' | 'wait'

type AgentQueueThreadMessage = Pick<LocalAgentMessage, 'id' | 'role' | 'content'> & {
  at?: number
  interjection?: boolean
}

type AgentQueueSteerStateInput = {
  item: LocalAgentQueuedMessage
  /** 该会话当前是否还有活动 run：结束了就不可能再被消费。 */
  runActive: boolean
  /** 当前会话已拿到的所有消息（含插话）。 */
  messages: readonly AgentQueueThreadMessage[]
}

/**
 * 「立即发送」的落地对账：
 * - 对话里已经有这条插话（回执 messageId 命中，或回执丢失时退回内容对账）→ 移出队列；
 * - 本轮还在跑 → 继续等（worker 要到下一个安全边界才消费它）；
 * - 本轮已结束、还没见到这条消息 → 标「未确认」，不放回自动派发，否则等于再发一次。
 */
export function resolveAgentQueueSteerState({ item, runActive, messages }: AgentQueueSteerStateInput): AgentQueueSteerResolution {
  const delivered = item.steerMessageId ? messages.some((message) => message.id === item.steerMessageId) : messages.some((message) => message.role === 'user' && message.interjection === true && (message.at ?? 0) >= (item.sendingAt ?? 0) && message.content.trim() === item.prompt.trim())
  if (delivered) return 'remove'
  if (runActive) return 'wait'
  // 已经标过的条目不再重复写入：每次 store 更新都会重跑对账，重复写会自激成无限渲染。
  if (isAgentQueueItemUnconfirmed(item)) return 'wait'
  if (item.sending || item.steerMessageId) return 'flag-unconfirmed'
  return 'wait'
}
