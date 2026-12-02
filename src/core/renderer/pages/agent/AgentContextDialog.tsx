import { useEffect, useState } from 'react'
import type { LocalAgentChatMessage, LocalAgentRunSummary } from '../../../shared/localAgent/types'
import { ModalShell } from '../../components/ModalShell'
import { useI18n } from '../../i18n'

type AgentContextDialogProps = {
  open: boolean
  onClose: () => void
  summary: LocalAgentRunSummary | null
}

function roleKey(role: LocalAgentChatMessage['role']): string {
  return `localAgent.contextView.roles.${role}`
}

export function AgentContextDialog({ open, onClose, summary }: AgentContextDialogProps) {
  const { t } = useI18n()
  const [messages, setMessages] = useState<LocalAgentChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const projectId = summary?.projectId
  const runId = summary?.id

  useEffect(() => {
    if (!open || !projectId || !runId) return
    let cancelled = false
    setLoading(true)
    window.electronAPI
      .getLocalAgentRunContext(projectId, runId)
      .then((list) => {
        if (!cancelled) setMessages(list)
      })
      .catch(() => {
        if (!cancelled) setMessages([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, projectId, runId])

  const sent = summary?.sentMessages
  const total = summary?.totalMessages
  const active = summary?.status === 'running' || summary?.status === 'waiting-approval'

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[860px]" ariaLabel={t('localAgent.contextView.title')}>
      <div className="flex max-h-[min(80vh,780px)] flex-col">
        <div className="border-b border-[color:var(--color-border)] px-5 py-4">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.contextView.title')}</h2>
          <p className="mt-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">
            {t('localAgent.contextView.hint')}
            {typeof sent === 'number' && typeof total === 'number' ? <span className={sent < total ? 'ml-1.5 text-[color:var(--color-warning)]' : 'ml-1.5'}>{t('localAgent.context.sentMessages', { sent: String(sent), total: String(total) })}</span> : null}
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <p className="py-8 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
          ) : messages.length === 0 ? (
            <p className="py-8 text-center text-xs text-[color:var(--color-muted-foreground)]">{active ? t('localAgent.contextView.pending') : t('localAgent.contextView.empty')}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {messages.map((message, index) => {
                const reasoning = message.reasoning?.trim()
                return (
                  <div key={`${message.role}-${index}`} className="rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/20 px-3 py-2">
                    <div className="flex items-center gap-2 text-[10px] text-[color:var(--color-muted-foreground)]">
                      <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 font-medium text-[color:var(--color-foreground)]">{t(roleKey(message.role))}</span>
                      <span className="tabular-nums">{t('localAgent.contextView.chars', { count: String((message.content?.length ?? 0) + (reasoning?.length ?? 0)) })}</span>
                      {message.tool_calls?.length ? <span className="truncate font-mono">{message.tool_calls.map((call) => call.function.name).join(', ')}</span> : null}
                      {message.tool_call_id ? <span className="truncate font-mono">{message.tool_call_id}</span> : null}
                    </div>
                    {reasoning ? (
                      <div className="mt-1.5 rounded-[8px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-2 py-1.5">
                        <div className="text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.contextView.reasoning')}</div>
                        <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans text-[11px] leading-5 text-[color:var(--color-foreground)]">{reasoning}</pre>
                      </div>
                    ) : null}
                    {message.content?.trim() ? <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-[color:var(--color-foreground)]">{message.content}</pre> : null}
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
