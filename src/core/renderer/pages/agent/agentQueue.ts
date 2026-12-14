import type { AgentNativeQueueItem } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../../shared/agentRuntime/types'
import { agentThreadKey } from '../../lib/agentThreadKeys'

/**
 * 排队面板的统一展示项：native 项目队列（LocalAgentService 的 run）和 ACP 会话队列
 * （统一调度器的 Turn）都收敛成这一种结构，面板只认这一份，不再各画一套。
 */
export interface AgentQueueRailItem {
  /** runId（native）或 operationId（ACP）。 */
  id: string
  ref: AgentSessionRef
  threadId: string
  /** 0 基：界面显示 #position + 1。 */
  position: number
  title: string
  /** 次要说明：native 用模型名；ACP 只在送达未知时展示状态。 */
  detail?: string
  state: 'queued' | 'delivery-unknown'
}

/**
 * 项目级排队项按会话拆开：本会话的直接列出来，其他会话收进「其他会话 N 条」折叠行。
 * 排队项来自统一命名空间的 native 队列（实体是 LocalAgentService 的 run）。
 */
export function splitQueueByThread<T extends { threadId: string }>(entries: readonly T[], threadId: string | null): { mine: T[]; others: T[] } {
  if (!threadId) return { mine: [], others: [...entries] }
  const mine: T[] = []
  const others: T[] = []
  for (const entry of entries) {
    if (entry.threadId === threadId) mine.push(entry)
    else others.push(entry)
  }
  return { mine, others }
}

/** native 项目队列 → 面板展示项。 */
export function nativeQueueRailItems(entries: readonly AgentNativeQueueItem[]): AgentQueueRailItem[] {
  return entries.map((entry) => ({
    id: entry.runId,
    ref: entry.ref,
    threadId: entry.threadId,
    position: entry.position,
    title: entry.title,
    ...(entry.modelName || entry.model ? { detail: entry.modelName || entry.model } : {}),
    state: 'queued',
  }))
}

/**
 * ACP 会话队列 → 面板展示项。
 * sending 是当前正在跑的这一轮，不算排队；title 用排队正文，缺正文时才退回 messageRef。
 */
export function runtimeQueueRailItems(snapshot: AgentThreadSnapshot | null | undefined): AgentQueueRailItem[] {
  if (!snapshot || snapshot.session.capabilities.protocol === 'native') return []
  const ref = snapshot.session.ref
  const items: AgentQueueRailItem[] = []
  let position = 0
  for (const turn of snapshot.queue) {
    if (turn.state === 'sending') continue
    items.push({
      id: turn.operationId,
      ref,
      threadId: ref.sessionId,
      position: position++,
      title: turn.text?.trim() || turn.messageRef,
      state: turn.state,
    })
  }
  return items
}

/**
 * 排队变化的失效信号：会话元信息里 queued 轮次的 (会话, run, 位置) 摘要。
 * 项目级队列以主进程为准（同一会话可能排多条），这里只在信号变化时重拉，避免每次广播都读盘。
 */
export function queuedSessionSignature(sessions: readonly AgentSessionMeta[], projectId: string): string {
  return sessions
    .filter((meta) => meta.capabilities.protocol === 'native' && meta.ref.projectId === projectId && meta.turn.status === 'queued')
    .map((meta) => (meta.turn.status === 'queued' ? `${meta.ref.sessionId}:${meta.turn.operationId}:${meta.turn.queuePosition}` : ''))
    .sort()
    .join('|')
}

/** 每个会话排了几条（会话元信息粒度）：项目级队列未加载时的兜底徽标计数。 */
export function countQueuedSessionsByThread(sessions: readonly AgentSessionMeta[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const meta of sessions) {
    if (meta.capabilities.protocol !== 'native' || meta.turn.status !== 'queued' || !meta.ref.projectId) continue
    const key = agentThreadKey(meta.ref.projectId, meta.ref.sessionId)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}
