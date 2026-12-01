import { ShieldAlert } from 'lucide-react'
import type { LocalAgentApprovalRequest } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'

type AgentApprovalCardProps = {
  approval: LocalAgentApprovalRequest
  onDecision: (approved: boolean) => void
}

export function AgentApprovalCard({ approval, onDecision }: AgentApprovalCardProps) {
  const { t } = useI18n()
  return (
    <div className="rounded-[18px] border border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning-background)]/50 p-3">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]">
          <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.8} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.approval.title')}</span>
            <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.timeout', { seconds: approval.timeoutSec })}</span>
          </div>
          <p className="mt-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.approval.description', { cwd: approval.cwd })}</p>
          <pre className="mt-2 max-h-40 overflow-auto rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] whitespace-pre-wrap">{approval.command}</pre>
          <div className="mt-2 flex items-center justify-end gap-2">
            <button type="button" className="inline-flex h-7 items-center rounded-full border border-[color:var(--color-border)] px-3 text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onDecision(false)}>
              {t('localAgent.approval.reject')}
            </button>
            <button type="button" className="inline-flex h-7 items-center rounded-full bg-primary px-3 text-[11px] font-medium text-white transition-colors hover:bg-primary-hover" onClick={() => onDecision(true)}>
              {t('localAgent.approval.run')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
