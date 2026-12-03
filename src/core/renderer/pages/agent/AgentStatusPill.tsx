import type { LocalAgentRunStatus } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { localAgentStatusDotClass, localAgentStatusLabelKey } from './agent.ui'

type AgentStatusPillProps = {
  status: LocalAgentRunStatus
  className?: string
}

export function AgentStatusPill({ status, className = '' }: AgentStatusPillProps) {
  const { t } = useI18n()
  const active = status === 'running' || status === 'waiting-approval' || status === 'retrying'
  return (
    <span className={`quiet-control inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium text-[color:var(--color-muted-foreground)] ${className}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${localAgentStatusDotClass(status)} ${active ? 'animate-pulse' : ''}`} />
      {t(localAgentStatusLabelKey(status))}
    </span>
  )
}
