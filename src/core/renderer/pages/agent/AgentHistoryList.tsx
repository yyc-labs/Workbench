import type { LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { AgentQueuedIndicator } from '../../../../../packages/agent-ui/src/AgentQueuedIndicator'
import { useI18n } from '../../i18n'
import { localAgentStatusLabelKey } from './agent.ui'
import { AgentStatusIndicator } from './AgentStatusIndicator'

type AgentHistoryListProps = {
  threads: LocalAgentThreadSummary[]
  selectedThreadId: string | null
  onSelectThread: (thread: LocalAgentThreadSummary) => void
  emptyText?: string
  compact?: boolean
  /** 跨项目列表传入项目名后缀；同项目列表不传。 */
  projectNameOf?: (thread: LocalAgentThreadSummary) => string | null
  /**
   * 该会话排队中的条数：大于 0 时在元信息里挂一枚「有排队消息」图标。
   * 由列表外部按会话算好传入，列表本身不碰队列真相，也不把别的会话的排队算进来。
   */
  queuedCountOf?: (thread: LocalAgentThreadSummary) => number
  /** 右键会话行：打开该会话所属项目的右键卡片。 */
  onThreadContextMenu?: (thread: LocalAgentThreadSummary, position: { x: number; y: number }, anchor?: HTMLElement | null) => void
}

export function AgentHistoryList({ threads, selectedThreadId, onSelectThread, emptyText, compact = false, projectNameOf, queuedCountOf, onThreadContextMenu }: AgentHistoryListProps) {
  const { t, formatDateTime } = useI18n()
  if (threads.length === 0) {
    return <div className="px-3 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{emptyText ?? t('localAgent.noChats')}</div>
  }
  return (
    <div className="flex flex-col gap-0.5">
      {threads.map((thread) => {
        const selected = thread.id === selectedThreadId
        const queued = queuedCountOf?.(thread) ?? 0
        return (
          <button
            key={thread.id}
            type="button"
            aria-current={selected ? 'true' : undefined}
            onClick={() => onSelectThread(thread)}
            onContextMenu={
              onThreadContextMenu
                ? (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    onThreadContextMenu(thread, { x: event.clientX, y: event.clientY }, event.currentTarget)
                  }
                : undefined
            }
            className={`group flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left transition-colors ${selected ? 'bg-[color:var(--color-accent)]/70' : 'hover:bg-[color:var(--color-accent)]/50'}`}
          >
            <span className="flex h-4 w-4 shrink-0 items-center justify-center" title={t(localAgentStatusLabelKey(thread.status))}>
              <AgentStatusIndicator status={thread.status} />
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-[color:var(--color-foreground)]">{thread.title || t('localAgent.runTitleFallback')}</span>
            {queued > 0 ? <AgentQueuedIndicator count={queued} size={12} showCount title={t('localAgent.queue.threadBadge', { count: String(queued) })} className="text-[color:var(--color-muted-foreground)]" /> : null}
            {projectNameOf ? <span className="max-w-[88px] shrink-0 truncate text-[10px] text-[color:var(--color-muted-foreground)]">{projectNameOf(thread)}</span> : null}
            {compact ? null : <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{formatDateTime(thread.updatedAt, { hour: '2-digit', minute: '2-digit' })}</span>}
          </button>
        )
      })}
    </div>
  )
}
