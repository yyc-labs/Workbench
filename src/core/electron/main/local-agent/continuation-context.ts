import type { LocalAgentChatMessage, LocalAgentMessage } from '../../../shared/localAgent/types'
import type { LocalAgentRunRepository } from './run-repository'

/** 老记录没有上下文快照时，用已落盘的消息尽力重建（只保留可回放的文本与工具摘要）。 */
export function buildLegacyContext(messages: LocalAgentMessage[]): LocalAgentChatMessage[] {
  const context: LocalAgentChatMessage[] = []
  for (const message of messages) {
    if (message.role === 'user' || message.role === 'assistant') {
      if (message.content.trim()) context.push({ role: message.role, content: message.content.slice(0, 8_000) })
      continue
    }
    if (message.role === 'tool' && message.tool) {
      context.push({ role: 'assistant', content: `[tool ${message.tool.name}] ${message.tool.summary ?? ''}`.slice(0, 4_000) })
    }
  }
  return context.slice(-40)
}

/** 是否真正送达过模型：有助手或工具产出才算（首次请求失败/未产生输出 → false）。续聊与「查看上下文」共用同一判定。 */
export function runReachedModel(messages: LocalAgentMessage[]): boolean {
  return messages.some((message) => message.role === 'assistant' || message.role === 'tool')
}

/**
 * 挑出需要提醒模型的撤销记录：只取在「最近一次真正送达模型的 run 启动之后」被撤销的轮次。
 * 更早撤销的轮次已经包含在那次送达的上下文快照里，不再重复注入。
 */
export function selectUndoNoticeRuns<T extends { status: string; startedAt: number; endedAt: number | null; undoneAt?: number | null }>(runs: readonly T[], latestDeliveredStartedAt: number): T[] {
  return runs.filter((run) => run.status === 'undone' && (run.undoneAt ?? run.endedAt ?? 0) >= latestDeliveredStartedAt)
}

/** checkpoint 恢复同理：只提醒最近一次送达模型之后发生的恢复。 */
export function selectCheckpointNoticeRuns<T extends { checkpointRestoredAt?: number | null }>(runs: readonly T[], latestDeliveredStartedAt: number): T[] {
  return runs.filter((run) => (run.checkpointRestoredAt ?? 0) >= latestDeliveredStartedAt)
}

/**
 * 续聊上下文来源：从最新轮往前，取最近一个真正送达过模型的轮次。
 * 「送达」的判定是落盘消息里存在助手/工具产出——首次请求就失败或未产生任何模型输出的轮次会被跳过，
 * 避免把没送出去的用户消息当成历史，也避免它挤掉更早的真实历史。
 */
export async function resolveContinuationContext(repository: LocalAgentRunRepository, projectId: string, threadId: string | undefined): Promise<LocalAgentChatMessage[] | undefined> {
  if (!threadId) return undefined
  const threadRuns = (await repository.listRuns(projectId)).filter((run) => (run.threadId ?? run.id) === threadId && run.status !== 'queued').sort((a, b) => b.startedAt - a.startedAt)
  for (const run of threadRuns) {
    const messages = await repository.readMessages(projectId, run.id)
    if (!runReachedModel(messages)) continue
    const stored = await repository.readContext(projectId, run.id)
    if (stored) {
      // 只丢弃首条系统提示词（每轮会重新生成）；压缩摘要也是 system 消息，必须保留。
      return stored.filter((message, index) => !(message.role === 'system' && index === 0))
    }
    return buildLegacyContext(messages)
  }
  return undefined
}
