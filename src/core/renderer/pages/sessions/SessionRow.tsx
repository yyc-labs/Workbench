import { ChevronRight } from 'lucide-react'
import type { AgentHistorySessionView } from '../../../shared/types/agentHistory'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import { useI18n } from '../../i18n'
import { sessionAgentIcon } from './sessionAgentMeta'

interface SessionRowProps {
  session: AgentHistorySessionView
  selected: boolean
  /** Full-text search hit snippets (rendered instead of the content preview). */
  snippets?: string[] | null
  providers?: readonly AgentHistoryProviderInfo[]
  onSelect: () => void
}

function singleLine(value: string, maxLength: number): string {
  const collapsed = value.replace(/\s+/g, ' ').trim()
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength)}…` : collapsed
}

export function SessionRow({ session, selected, snippets, providers, onSelect }: SessionRowProps) {
  const { t, formatDateTime } = useI18n()
  const title = session.title ?? session.sessionId ?? t('agentHistory.untitled')
  const AgentIcon = sessionAgentIcon(session.agent, providers)
  const preview = session.previewMessages.find((message) => message.role === 'user')?.text ?? session.previewMessages[0]?.text ?? ''

  return (
    <li>
      <button
        type="button"
        aria-current={selected}
        className={`group relative mx-2 my-1.5 flex w-[calc(100%-1rem)] items-start gap-3 rounded-[15px] px-3 py-3 text-left transition-all ${selected ? 'bg-[color:var(--color-card)] shadow-[0_4px_18px_rgb(15_23_42/0.08)] ring-1 ring-[color:var(--color-border)]' : 'hover:bg-[color:var(--color-card)]/70'}`}
        onClick={onSelect}
      >
        <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] ${selected ? 'bg-primary text-white' : 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]'}`}>
          <AgentIcon className="h-4 w-4" strokeWidth={1.8} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-[color:var(--color-foreground)]" title={title}>
            {title}
          </span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">
            <span className="shrink-0 font-medium">{session.agent}</span>
            <span aria-hidden>·</span>
            <span className="truncate">{formatDateTime(session.updatedAt)}</span>
            <span aria-hidden>·</span>
            <span className="shrink-0">{t('agentHistory.messageCount', { count: session.messageCount })}</span>
          </span>
          {snippets && snippets.length > 0 ? (
            <span className="mt-1.5 flex flex-col gap-0.5">
              {snippets.slice(0, 2).map((snippet, index) => (
                <span key={index} className="line-clamp-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]/90">
                  …{singleLine(snippet, 96)}
                </span>
              ))}
            </span>
          ) : (
            preview && <span className="mt-1.5 line-clamp-1 block text-[11px] leading-5 text-[color:var(--color-muted-foreground)]/90">{singleLine(preview, 110)}</span>
          )}
        </span>
        <ChevronRight className={`mt-1 h-4 w-4 shrink-0 transition-transform ${selected ? 'text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]/50 group-hover:translate-x-0.5'}`} />
      </button>
    </li>
  )
}
