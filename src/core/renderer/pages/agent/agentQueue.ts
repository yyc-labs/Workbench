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
