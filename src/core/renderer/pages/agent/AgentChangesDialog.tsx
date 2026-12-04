import { FilePenLine, FilePlus2, Trash2 } from 'lucide-react'
import type { LocalAgentRunChange } from '../../../shared/localAgent/types'
import { ModalShell } from '../../components/ModalShell'
import { useI18n } from '../../i18n'

type AgentChangesDialogProps = {
  open: boolean
  onClose: () => void
  changes: LocalAgentRunChange[]
}

export function AgentChangesDialog({ open, onClose, changes }: AgentChangesDialogProps) {
  const { t } = useI18n()
  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[680px]" ariaLabel={t('localAgent.changes')}>
      <div className="flex max-h-[min(72vh,680px)] flex-col">
        <div className="border-b border-[color:var(--color-border)] px-5 py-4">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.changesDialog.title')}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {changes.length === 0 ? (
            <p className="py-8 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.changesDialog.empty')}</p>
          ) : (
            <div className="space-y-1.5">
              {changes.map((change) => {
                const Icon = change.kind === 'create' ? FilePlus2 : change.kind === 'delete' ? Trash2 : FilePenLine
                return (
                  <div key={`${change.seq}-${change.path}`} className="flex items-center gap-3 rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/60 px-3 py-2.5">
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{change.path}</span>
                    {change.subagent ? (
                      <span className="shrink-0 rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]" title={change.subagent.goal}>
                        {t('localAgent.subagent.changeTag')}
                      </span>
                    ) : null}
                    <span className="shrink-0 text-[10px] text-[color:var(--color-success)]">{t('localAgent.changesDialog.added', { count: String(change.added) })}</span>
                    <span className="shrink-0 text-[10px] text-[color:var(--color-destructive)]">{t('localAgent.changesDialog.removed', { count: String(change.removed) })}</span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  )
}
