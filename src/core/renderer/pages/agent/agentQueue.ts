import type { LocalAgentRunSummary } from '../../../shared/localAgent/types'

export type AgentQueueEntry = {
  runId: string
  /** 队列里的 0 基位置：界面显示 #position + 1。 */
  position: number
  run: LocalAgentRunSummary
}

/**
 * 排队镜像 + run 列表 join：只有能对上 run 的排队项才可展示。
 * 面板可见性与排队轨道共用这一份口径，列表尚未回填时不会先撑出一张空卡片。
 */
export function joinAgentQueue(queue: string[] | undefined, runs: LocalAgentRunSummary[] | undefined): AgentQueueEntry[] {
  if (!queue || queue.length === 0) return []
  const runsById = new Map((runs ?? []).map((run) => [run.id, run]))
  const entries: AgentQueueEntry[] = []
  queue.forEach((runId, position) => {
    const run = runsById.get(runId)
    if (run) entries.push({ runId, position, run })
  })
  return entries
}

/**
 * 一个 run 归属的会话：队列项可能还没回填 threadId，回落到 runId（与轨道里点它跳转同一口径）。
 */
function threadIdOfRun(run: LocalAgentRunSummary | undefined, runId: string): string {
  return run?.threadId ?? runId
}

/**
 * 队列镜像 + run 摘要 → 每个会话的排队条数（projectId → threadId → 条数）。
 *
 * 会话卡片元信息上的「有排队消息」图标靠它定位：排队只跟着自己那个会话出现，
 * 不会因为项目级队列里还有别的会话的条目，就把所有会话都点亮。
 * 拿不到 run 摘要的条目回落到 runId，宁可算成独立会话，也不把它挂到当前会话头上。
 */
export function countQueuedByThread(queueByProject: Record<string, string[] | undefined>, runsByProject: Record<string, LocalAgentRunSummary[] | undefined>): Map<string, Map<string, number>> {
  const counts = new Map<string, Map<string, number>>()
  for (const [projectId, runIds] of Object.entries(queueByProject)) {
    if (!runIds || runIds.length === 0) continue
    const runsById = new Map((runsByProject[projectId] ?? []).map((run) => [run.id, run]))
    const byThread = new Map<string, number>()
    for (const runId of runIds) {
      const threadId = threadIdOfRun(runsById.get(runId), runId)
      byThread.set(threadId, (byThread.get(threadId) ?? 0) + 1)
    }
    if (byThread.size > 0) counts.set(projectId, byThread)
  }
  return counts
}

/**
 * 把项目级队列按会话拆开：本会话的进输入卡上方的排队轨道，
 * 其他会话的收进「其他会话 N 条」折叠行；会话还没定下来（threadId 为空）时一律当「其他」。
 */
export function splitQueueByThread(entries: AgentQueueEntry[], threadId: string | null): { mine: AgentQueueEntry[]; others: AgentQueueEntry[] } {
  if (!threadId) return { mine: [], others: entries }
  const mine: AgentQueueEntry[] = []
  const others: AgentQueueEntry[] = []
  for (const entry of entries) {
    if (threadIdOfRun(entry.run, entry.runId) === threadId) mine.push(entry)
    else others.push(entry)
  }
  return { mine, others }
}
