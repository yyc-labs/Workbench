import type { LocalAgentMessage, LocalAgentRunDetail, LocalAgentRunStatus, LocalAgentRunSummary, LocalAgentThreadSummary, LocalAgentToolStatus } from '../../../shared/localAgent/types'

export const EMPTY_LOCAL_AGENT_RUNS: LocalAgentRunSummary[] = []

/** 对话流展示用：在已加载线程末尾追加乐观回显；头部/对话框仍用落盘数据。 */
export function appendEchoMessage(detail: LocalAgentRunDetail | null, echo: LocalAgentMessage | null): LocalAgentRunDetail | null {
  return detail && echo ? { ...detail, messages: [...detail.messages, echo] } : detail
}

/** 新会话首条消息：线程尚未创建/加载，用单轮合成详情渲染回显与等待动画。 */
export function buildPendingEchoDetail(message: LocalAgentMessage | null, meta: { projectId: string; projectPath: string; modelId: string; modelName: string; model: string }): LocalAgentRunDetail | null {
  if (!message) return null
  return {
    summary: {
      id: 'pending-echo',
      threadId: 'pending',
      projectId: meta.projectId,
      projectPath: meta.projectPath,
      title: '',
      status: 'queued',
      modelId: meta.modelId,
      modelName: meta.modelName,
      model: meta.model,
      step: 0,
      startedAt: message.at,
      endedAt: null,
      error: null,
      changeCount: 0,
      commandCount: 0,
    },
    changes: [],
    messages: [message],
    journal: [],
  }
}

/** 消息元信息时间：紧凑的 MM/DD HH:mm（不带年份）。 */
export function formatAgentMessageTime(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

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
    case 'stalled':
      return 'localAgent.stalled'
    case 'queued':
      return 'localAgent.queued'
    case 'retrying':
      return 'localAgent.retrying'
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
    case 'stalled':
      return 'bg-[color:var(--color-warning)]'
    case 'queued':
      return 'bg-[color:var(--color-muted-foreground)]/40'
    case 'retrying':
      return 'bg-[color:var(--color-warning)]'
    default:
      return 'bg-[color:var(--color-muted-foreground)]/50'
  }
}

export function localAgentToolStatusKey(status: LocalAgentToolStatus): string {
  return `localAgent.toolStatus.${status}`
}

export function isLocalAgentRunActive(status: LocalAgentRunStatus): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying'
}

export function isLocalAgentRunFinal(status: LocalAgentRunStatus): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled' || status === 'stalled'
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

/** 线程内最后一次 update_plan 即「当前计划」；中间的快照只是过程记录。 */
export function latestLocalAgentPlan(messages: Array<{ role: string; tool?: { name: string; plan?: import('../../../shared/localAgent/types').LocalAgentPlanItem[] } | null }>): import('../../../shared/localAgent/types').LocalAgentPlanItem[] | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'tool' && message.tool?.name === 'update_plan' && message.tool.plan) return message.tool.plan
  }
  return null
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
    const activeRun = ordered.find((run) => run.status === 'running' || run.status === 'waiting-approval' || run.status === 'retrying')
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
