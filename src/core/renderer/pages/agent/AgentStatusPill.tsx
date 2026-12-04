import type { LocalAgentRunStatus } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { localAgentStatusLabelKey } from './agent.ui'
import { AgentStatusIndicator } from './AgentStatusIndicator'

type AgentStatusPillProps = {
  status: LocalAgentRunStatus
  className?: string
}

export function AgentStatusPill({ status, className = '' }: AgentStatusPillProps) {
  const { t } = useI18n()
  return (
    <span className={`quiet-control inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium text-[color:var(--color-muted-foreground)] ${className}`}>
      <AgentStatusIndicator status={status} />
      {t(localAgentStatusLabelKey(status))}
    </span>
  )
}
