import type { LocalAgentRunStatus, LocalAgentRunSummary, LocalAgentThreadSummary, LocalAgentToolStatus } from '../../../shared/localAgent/types'

export const EMPTY_LOCAL_AGENT_RUNS: LocalAgentRunSummary[] = []

export function localAgentStatusLabelKey(status: LocalAgentRunStatus): string {
  switch (status) {
    case 'running':
      return 'localAgent.running'
    case 'waiting-approval':
      return 'localAgent.waitingApproval'
    case 'success':
      return 'localAgent.success'
    case 'failed':
      return 'localAgent.failed'
    case 'cancelled':
      return 'localAgent.cancelled'
    case 'undone':
      return 'localAgent.undone'
    case 'max-steps':
      return 'localAgent.maxStepsReached'
    default:
      return 'localAgent.running'
  }
}

export function localAgentStatusDotClass(status: LocalAgentRunStatus): string {
  switch (status) {
    case 'running':
      return 'bg-[color:var(--color-primary)]'
    case 'waiting-approval':
      return 'bg-[color:var(--color-warning)]'
    case 'success':
      return 'bg-[color:var(--color-success)]'
    case 'failed':
      return 'bg-[color:var(--color-destructive)]'
    case 'cancelled':
      return 'bg-[color:var(--color-muted-foreground)]/50'
    case 'undone':
      return 'bg-[color:var(--color-muted-foreground)]/50'
    case 'max-steps':
      return 'bg-[color:var(--color-warning)]'
    default:
      return 'bg-[color:var(--color-muted-foreground)]/50'
  }
}

export function localAgentToolStatusKey(status: LocalAgentToolStatus): string {
  return `localAgent.toolStatus.${status}`
}

export function isLocalAgentRunActive(status: LocalAgentRunStatus): boolean {
  return status === 'running' || status === 'waiting-approval'
}

export function isLocalAgentRunFinal(status: LocalAgentRunStatus): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled' || status === 'max-steps'
}

export function localAgentRunGroups(runs: LocalAgentRunSummary[]): Array<{ key: 'today' | 'earlier'; runs: LocalAgentRunSummary[] }> {
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  const today: LocalAgentRunSummary[] = []
  const earlier: LocalAgentRunSummary[] = []
  for (const run of runs) {
    if (run.startedAt >= startOfToday.getTime()) today.push(run)
    else earlier.push(run)
  }
  const groups: Array<{ key: 'today' | 'earlier'; runs: LocalAgentRunSummary[] }> = []
  if (today.length > 0) groups.push({ key: 'today', runs: today })
  if (earlier.length > 0) groups.push({ key: 'earlier', runs: earlier })
  return groups
}

export function localAgentPathBasename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath
}

export function localAgentThreadIdOf(run: LocalAgentRunSummary): string {
  return run.threadId ?? run.id
}

export function localAgentRunsForThread(runs: LocalAgentRunSummary[], threadId: string): LocalAgentRunSummary[] {
  return runs.filter((run) => localAgentThreadIdOf(run) === threadId).sort((a, b) => a.startedAt - b.startedAt)
}

/** 把 run 列表折叠成聊天列表：旧记录没有 threadId，就按 run.id 视为单轮聊天。 */
export function groupLocalAgentThreads(runs: LocalAgentRunSummary[]): LocalAgentThreadSummary[] {
  const byThread = new Map<string, LocalAgentRunSummary[]>()
  for (const run of runs) {
    const threadId = localAgentThreadIdOf(run)
    const list = byThread.get(threadId) ?? []
    list.push(run)
    byThread.set(threadId, list)
  }
  const threads: LocalAgentThreadSummary[] = []
  for (const [threadId, threadRuns] of byThread) {
    const ordered = [...threadRuns].sort((a, b) => a.startedAt - b.startedAt)
    const first = ordered[0]
    const last = ordered[ordered.length - 1]
    const activeRun = ordered.find((run) => run.status === 'running' || run.status === 'waiting-approval')
    threads.push({
      id: threadId,
      projectId: last.projectId,
      projectPath: last.projectPath,
      title: first.title,
      status: activeRun?.status ?? last.status,
      createdAt: first.startedAt,
      updatedAt: last.endedAt ?? last.startedAt,
      lastRunId: last.id,
      runCount: ordered.length,
      changeCount: ordered.reduce((sum, run) => sum + run.changeCount, 0),
      modelId: last.modelId,
      modelName: last.modelName,
      model: last.model,
      error: last.error,
      contextTokens: last.contextTokens ?? null,
    })
  }
  return threads.sort((a, b) => b.updatedAt - a.updatedAt)
}
