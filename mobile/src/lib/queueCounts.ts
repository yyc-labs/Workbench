/** 会话目录里排队相关的最小形状：只读 id、projectId 与已缓存的排队条数。 */
type ThreadLike = { id: string; projectId: string; queuedCount?: number }

/** 队列项的最小形状：电脑端给不出归属会话时（threadId 缺失）不计入任何会话。 */
type QueueItemLike = { threadId?: string | null }

/**
 * 把队列项折成「每个会话排了几条」，写回会话目录。
 *
 * 会话卡片上的「有排队消息」图标靠它：排队只点亮它自己那个会话，不会因为项目队列里
 * 还有别的会话的条目就让所有会话都亮。拉完队列顺手刷新，图标不必等下一次整表同步；
 * 这一轮队列里已经没有的会话归零，避免残留旧角标。只碰传入项目的会话，其它项目原样返回。
 */
export function applyQueueCountsToThreads<T extends ThreadLike>(threads: readonly T[], projectId: string, items: readonly QueueItemLike[]): T[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const threadId = item.threadId ?? ''
    if (!threadId) continue
    counts.set(threadId, (counts.get(threadId) ?? 0) + 1)
  }
  let changed = false
  const next = threads.map((thread) => {
    if (thread.projectId !== projectId) return thread
    const count = counts.get(thread.id) ?? 0
    if ((thread.queuedCount ?? 0) === count) return thread
    changed = true
    return { ...thread, queuedCount: count }
  })
  // 一条都没变时返回原数组：调用方把它塞进 store 时不会白触发一次整页重渲染。
  return changed ? next : (threads as T[])
}

/** 只取某个会话的排队项（其余留给「其他会话 N 条」折叠行）。 */
export function queueItemsOfThread<T extends QueueItemLike>(items: readonly T[], threadId: string): T[] {
  if (!threadId) return []
  return items.filter((item) => (item.threadId ?? '') === threadId)
}

/** 取不属于当前会话的排队项：会话还没定下来（threadId 缺失）的一律算「其他」。 */
export function queueItemsOfOtherThreads<T extends QueueItemLike>(items: readonly T[], threadId: string): T[] {
  return items.filter((item) => (item.threadId ?? '') !== threadId)
}
