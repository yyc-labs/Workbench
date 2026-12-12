import { type LocalAgentRunStatus, type LocalAgentRunSummary, type LocalAgentThreadSummary, localAgentThreadArchiveKey } from './types'

/** 「会话正被 Agent 使用」的运行状态：排队、运行中、等审批、重连都算占用。 */
export function isLocalAgentRunBusy(status: LocalAgentRunStatus): boolean {
  return status === 'queued' || status === 'running' || status === 'waiting-approval' || status === 'retrying'
}

/** 线程内最后一次 update_plan 即「当前计划」；中间的快照只是过程记录。 */
export function latestLocalAgentPlan(messages: Array<{ role: string; tool?: { name: string; plan?: import('./types').LocalAgentPlanItem[] } | null }>): import('./types').LocalAgentPlanItem[] | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'tool' && message.tool?.name === 'update_plan' && message.tool.plan) return message.tool.plan
  }
  return null
}

export function localAgentThreadIdOf(run: LocalAgentRunSummary): string {
  return run.threadId ?? run.id
}

export function localAgentRunsForThread(runs: LocalAgentRunSummary[], threadId: string): LocalAgentRunSummary[] {
  return runs.filter((run) => localAgentThreadIdOf(run) === threadId).sort((a, b) => a.startedAt - b.startedAt)
}

/**
 * 把 run 列表折叠成聊天列表：旧记录没有 threadId，就按 run.id 视为单轮聊天。
 * `archivedAtByKey`（key = localAgentThreadArchiveKey）把归档时间挂到会话上。
 * 桌面侧栏与远程网关共用这一份聚合，避免两处折叠规则漂移。
 */
export function groupLocalAgentThreads(runs: LocalAgentRunSummary[], archivedAtByKey?: ReadonlyMap<string, number>): LocalAgentThreadSummary[] {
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
    const activeRun = ordered.find((run) => run.status === 'running' || run.status === 'waiting-approval' || run.status === 'retrying')
    // 排队中的轮次也算「当前这一轮」：手机上的运行卡片要从发出去的时刻开始计时，
    // 而不是退回会话创建时间（续聊会话会算成几小时）。
    const currentRun = activeRun ?? ordered.find((run) => run.status === 'queued')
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
      activeRunStartedAt: currentRun?.startedAt ?? null,
      modelId: last.modelId,
      modelName: last.modelName,
      model: last.model,
      error: last.error,
      contextTokens: last.contextTokens ?? null,
      titleLocked: first.titleLocked === true,
      archivedAt: archivedAtByKey?.get(localAgentThreadArchiveKey(last.projectId, threadId)) ?? null,
    })
  }
  return threads.sort((a, b) => b.updatedAt - a.updatedAt)
}
