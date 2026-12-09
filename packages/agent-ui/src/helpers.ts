import type { AgentUiTranslate } from './services'
import type { AgentUiRunStatus, AgentUiToolStatus } from './types'

export function formatAgentTurnDuration(ms: number, t: AgentUiTranslate): string {
  const safe = Math.max(0, ms)
  if (safe < 1000) return t('localAgent.messageMeta.durationMilliseconds', { ms: String(Math.max(1, Math.round(safe))) })
  const totalSeconds = Math.round(safe / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? t('localAgent.messageMeta.durationMinutes', { minutes: String(minutes), seconds: String(seconds) }) : t('localAgent.messageMeta.durationSeconds', { seconds: String(seconds) })
}

export function formatAgentMessageTime(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function localAgentStatusLabelKey(status: AgentUiRunStatus): string {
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

export function localAgentToolStatusKey(status: AgentUiToolStatus): string {
  return `localAgent.toolStatus.${status}`
}

export function isLocalAgentRunActive(status: AgentUiRunStatus): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying'
}

export function isLocalAgentTurnStart(messageHasOwnRun: boolean, currentTurnStatus: AgentUiRunStatus | null | undefined): boolean {
  if (messageHasOwnRun) return true
  if (!currentTurnStatus) return false
  return !isLocalAgentRunActive(currentTurnStatus)
}
