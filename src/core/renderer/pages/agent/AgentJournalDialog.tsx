import type { LocalAgentJournalEntry } from '../../../shared/localAgent/types'
import { ModalShell } from '../../components/ModalShell'
import { useI18n } from '../../i18n'

type AgentJournalDialogProps = {
  open: boolean
  onClose: () => void
  entries: LocalAgentJournalEntry[]
}

function entrySummary(entry: LocalAgentJournalEntry): string {
  const data = entry as Record<string, unknown>
  switch (entry.type) {
    case 'run.started':
      return `${String(data.model ?? '')} · ${String(data.title ?? '')}`
    case 'user.message':
      return `${String(data.contentLength ?? 0)} chars`
    case 'model.request':
      return `step ${String(data.step ?? '')} · ${String(data.model ?? '')}`
    case 'model.response':
      return `step ${String(data.step ?? '')} · tools ${Array.isArray(data.toolCalls) ? data.toolCalls.length : 0}`
    case 'assistant.message':
      return `${String(data.contentLength ?? 0)} chars`
    case 'tool.call':
      return `${String(data.name ?? '')} ${String(data.argsPreview ?? '').slice(0, 160)}`
    case 'tool.result':
      return `${String(data.name ?? '')} · ${data.ok ? 'ok' : 'failed'}${data.code ? ` · ${String(data.code)}` : ''}`
    case 'write.applied':
      return `${String(data.path ?? '')} (+${String(data.added ?? 0)}/-${String(data.removed ?? 0)})`
    case 'approval.request':
      return String(data.command ?? '')
    case 'approval.result':
      return `${data.approved ? 'approved' : 'rejected'}${data.remember ? ' · remember' : ''}`
    case 'approval.auto':
      return `auto · ${String(data.command ?? '')}`
    case 'model.retry':
      return `step ${String(data.step ?? '')} · retry ${String(data.attempt ?? '')}/${String(data.maxRetries ?? '')}${data.errorCode ? ` · ${String(data.errorCode)}` : ''}`
    case 'model.fallback':
      return `step ${String(data.step ?? '')} · ${String(data.from ?? '')} -> ${String(data.to ?? '')}`
    case 'model.error':
      return `step ${String(data.step ?? '')} · ${String(data.kind ?? '')}${data.status ? ` · ${String(data.status)}` : ''}`
    case 'checkpoint.failed':
      return `${String(data.reason ?? '')} · ${String(data.error ?? '')}`
    case 'run.persist-failed':
    case 'message.persist-failed':
      return `${String(data.file ?? '')} ${String(data.message ?? '')}`.trim()
    case 'run.finished':
      return `${String(data.status ?? '')}${data.error ? ` · ${String(data.error)}` : ''}`
    case 'run.interrupted':
      return `${String(data.kind ?? '')}${typeof data.code === 'number' ? ` · code ${data.code}` : ''}`
    case 'run.undo':
      return `${Array.isArray(data.reverted) ? data.reverted.length : 0} reverted`
    default:
      return ''
  }
}

export function AgentJournalDialog({ open, onClose, entries }: AgentJournalDialogProps) {
  const { t, formatDateTime } = useI18n()
  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[820px]" ariaLabel={t('localAgent.journal')}>
      <div className="flex max-h-[min(78vh,760px)] flex-col">
        <div className="border-b border-[color:var(--color-border)] px-5 py-4">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.journalDialog.title')}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {entries.length === 0 ? (
            <p className="py-8 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.journalDialog.empty')}</p>
          ) : (
            <div className="space-y-1.5">
              {entries.map((entry) => (
                <details key={entry.seq} className="group rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/60 px-3 py-2">
                  <summary className="flex cursor-pointer list-none items-center gap-2 text-[11px]">
                    <span className="w-9 shrink-0 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">#{entry.seq}</span>
                    <span className="shrink-0 font-medium text-[color:var(--color-foreground)]">{entry.type}</span>
                    <span className="min-w-0 flex-1 truncate text-[color:var(--color-muted-foreground)]">{entrySummary(entry)}</span>
                    <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{formatDateTime(entry.ts, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                  </summary>
                  <pre className="mt-2 max-h-72 overflow-auto rounded-[10px] bg-[color:var(--color-accent)]/30 p-2 font-mono text-[10px] leading-4 text-[color:var(--color-foreground)] whitespace-pre-wrap">{JSON.stringify(entry, null, 2)}</pre>
                </details>
              ))}
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  )
}
