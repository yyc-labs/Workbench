import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'

/** 会话内同一文件多次写入后的聚合产出：original 取最早一次备份，drift 校验取最晚一次 afterSha。 */
export interface AggregatedSessionChange {
  path: string
  /** project=项目内相对路径；absolute=项目外绝对路径。 */
  scope: 'project' | 'absolute'
  /** create=会话内首次是新建；overwrite=覆盖；delete=删除（会话内首次动到它就是删除）。 */
  kind: 'create' | 'overwrite' | 'delete'
  firstRunId: string
  firstSeq: number
  lastRunId: string
  lastSeq: number
  added: number
  removed: number
  at: number
  undone: boolean
  /** 该文件最近一次改动由子 Agent 发起时记录来源。 */
  subagent?: { callId: string; goal: string; depth: number }
}

/**
 * 按 path 聚合一个会话（thread）全部轮次的文件变更。
 * turns 需按 startedAt 升序（getThread 已保证）；轮次内 changes 按 seq 递增。
 * 跨项目防御：summary.projectId 与传入 projectId 不一致的轮次直接跳过。
 */
export function aggregateSessionChanges(projectId: string, turns: LocalAgentRunDetail[]): AggregatedSessionChange[] {
  const byPath = new Map<string, AggregatedSessionChange>()
  for (const turn of turns) {
    if (turn.summary.projectId !== projectId) continue
    const undone = turn.summary.status === 'undone'
    for (const change of turn.changes) {
      const existing = byPath.get(change.path)
      if (existing) {
        existing.added += change.added
        existing.removed += change.removed
        existing.at = Math.max(existing.at, change.at)
        existing.lastRunId = turn.summary.id
        existing.lastSeq = change.seq
        existing.undone = undone
        if (change.subagent) existing.subagent = change.subagent
        continue
      }
      byPath.set(change.path, {
        path: change.path,
        scope: change.scope === 'absolute' ? 'absolute' : 'project',
        kind: change.kind,
        firstRunId: turn.summary.id,
        firstSeq: change.seq,
        lastRunId: turn.summary.id,
        lastSeq: change.seq,
        added: change.added,
        removed: change.removed,
        at: change.at,
        undone,
        ...(change.subagent ? { subagent: change.subagent } : {}),
      })
    }
  }
  return [...byPath.values()].sort((a, b) => b.at - a.at)
}
