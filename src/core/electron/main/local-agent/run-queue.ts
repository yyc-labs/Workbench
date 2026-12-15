/**
 * 从项目队列里挑第一个可派发的 run：跳过所属会话已有活动 run 的排队项。
 * threadIdOf 返回 undefined 表示归属未知（历史残留），按可运行处理，派发后按记录校正。
 * isBlocked 命中的是派发失败后停在队列里等用户处理的条目：不过滤的话每次 pump 都会撞同一个错误。
 */
export function findRunnableQueueIndex(queue: readonly string[], activeThreadIds: ReadonlySet<string>, threadIdOf: (runId: string) => string | undefined, isBlocked: (runId: string) => boolean = () => false): number {
  return queue.findIndex((runId) => {
    if (isBlocked(runId)) return false
    const threadId = threadIdOf(runId)
    return !threadId || !activeThreadIds.has(threadId)
  })
}

/**
 * 配置热更新后是否需要立刻重新调度排队项。
 * 开关从关到开、或全局并发上调，都会凭空多出可用槽位；此时不主动 pump，
 * 排队项就得等到某个 run 进入终态才被唤醒（表现就是「并发调大了却还在排队」）。
 * 配额下调不需要：pump 会因槽位不足直接返回，也不会打断已经在跑的 run。
 */
export function shouldRepumpAfterConfigChange(previous: { enabled: boolean; maxGlobalConcurrentRuns: number }, next: { enabled: boolean; maxGlobalConcurrentRuns: number }): boolean {
  if (!next.enabled) return false
  if (!previous.enabled) return true
  return next.maxGlobalConcurrentRuns > previous.maxGlobalConcurrentRuns
}
