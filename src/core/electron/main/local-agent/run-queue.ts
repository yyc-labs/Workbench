/**
 * 从项目队列里挑第一个可派发的 run：跳过所属会话已有活动 run 的排队项。
 * threadIdOf 返回 undefined 表示归属未知（历史残留），按可运行处理，派发后按记录校正。
 */
export function findRunnableQueueIndex(queue: readonly string[], activeThreadIds: ReadonlySet<string>, threadIdOf: (runId: string) => string | undefined): number {
  return queue.findIndex((runId) => {
    const threadId = threadIdOf(runId)
    return !threadId || !activeThreadIds.has(threadId)
  })
}
