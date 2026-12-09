import type { LocalAgentCommandSuggestion } from '../../../shared/localAgent/commandRules'
import { type LocalAgentMessage, type LocalAgentRunDetail, type LocalAgentRunStatus, type LocalAgentRunSummary, type LocalAgentThreadSummary, type LocalAgentToolStatus, localAgentThreadArchiveKey } from '../../../shared/localAgent/types'

export const EMPTY_LOCAL_AGENT_RUNS: LocalAgentRunSummary[] = []

/** 没有「以后不再询问」候选时的稳定空引用：避免每次渲染都换新数组把卡片拖着重渲染。 */
export const EMPTY_COMMAND_SUGGESTIONS: LocalAgentCommandSuggestion[] = []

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

/**
 * 一轮 run 的总耗时文案：不足 1 秒按毫秒（否则会四舍五入成「0 秒」），1 分钟内按秒，更长按分秒。
 * 元信息行与失败卡共用，保证同一个数字在两处读起来一致。
 */
export function formatAgentTurnDuration(ms: number, t: (key: string, values?: Record<string, string>) => string): string {
  const safe = Math.max(0, ms)
  if (safe < 1000) return t('localAgent.messageMeta.durationMilliseconds', { ms: String(Math.max(1, Math.round(safe))) })
  const totalSeconds = Math.round(safe / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? t('localAgent.messageMeta.durationMinutes', { minutes: String(minutes), seconds: String(seconds) }) : t('localAgent.messageMeta.durationSeconds', { seconds: String(seconds) })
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

export function localAgentToolStatusKey(status: LocalAgentToolStatus): string {
  return `localAgent.toolStatus.${status}`
}

export function isLocalAgentRunActive(status: LocalAgentRunStatus): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying'
}

/**
 * 一条用户消息是否是新一轮的开头：
 * - 带自己 run 的消息一定是；
 * - 不带 run 的消息（发送回显、队列消息）看当前这一轮是否还在跑：还在跑就是插进本轮的消息，
 *   本轮已经结束则它必然是下一轮的开头。
 * 后者不是细节：发送回显先于 run 落盘，若把回显当成插队消息，上一轮就不会在这里收尾，
 * 改动大卡片会被跳过、新消息先占住卡片的位置，等 run 落盘后卡片再插回来，消息又往下跳。
 */
export function isLocalAgentTurnStart(messageHasOwnRun: boolean, currentTurnStatus: LocalAgentRunStatus | null | undefined): boolean {
  if (messageHasOwnRun) return true
  if (!currentTurnStatus) return false
  return !isLocalAgentRunActive(currentTurnStatus)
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

/** 把 run 列表折叠成聊天列表：旧记录没有 threadId，就按 run.id 视为单轮聊天。
 *  `archivedAtByKey` （key = localAgentArchivedKey）把归档时间挂到会话上，页面据此把已归档会话从列表里滤掉。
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
      titleLocked: first.titleLocked === true,
      archivedAt: archivedAtByKey?.get(localAgentThreadArchiveKey(last.projectId, threadId)) ?? null,
    })
  }
  return threads.sort((a, b) => b.updatedAt - a.updatedAt)
}
