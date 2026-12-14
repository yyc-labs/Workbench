import { ArrowUpToLine, ChevronDown, ChevronUp, X } from 'lucide-react'
import { useState } from 'react'
import { AgentQueuedIndicator } from '../../../../../packages/agent-ui/src/AgentQueuedIndicator'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { type AgentQueueRailItem, splitQueueByThread } from './agentQueue'

type Props = {
  /** 当前会话：只有本会话的排队项直接列出来，别的会话收进折叠行。 */
  threadId: string | null
  /** 排队项：native 项目队列与 ACP 会话队列共用同一份展示结构。 */
  entries: readonly AgentQueueRailItem[]
  onSelectThread: (threadId: string) => void
}

/**
 * 排队面板（输入框上方）：真相在主进程，这里只渲染统一命名空间读出的排队项 + 撤回/置顶操作。
 *
 * native 排队项的实体是 LocalAgentService 的 run，ACP 排队项的实体是统一调度器的 Turn；
 * 两者都收敛成 AgentQueueRailItem，面板不再各画一套。
 *
 * 展示按会话分层：本会话的排队项直接列出来（就是这个会话后面还要跑哪几条），
 * 其他会话的收进「其他会话 N 条」折叠行——排队不该在别的会话里铺满输入框上方。
 * 折叠行仍可展开并跳转过去处理，能力一点没少，只是默认不打扰当前对话。
 */
export function AgentQueueRail({ threadId, entries, onSelectThread }: Props) {
  const { t } = useI18n()
  const removeQueued = useAppStore((s) => s.removeAgentRuntimeQueued)
  const promoteQueued = useAppStore((s) => s.promoteAgentRuntimeQueued)
  const resolveUnknown = useAppStore((s) => s.resolveAgentRuntimeUnknown)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [othersOpen, setOthersOpen] = useState(false)

  if (entries.length === 0) return null
  const { mine, others } = splitQueueByThread(entries, threadId)
  const removeQueuedItem = (item: AgentQueueRailItem) => {
    setBusyId(item.id)
    const action = item.state === 'delivery-unknown' ? resolveUnknown(item.ref, item.id) : removeQueued(item.ref, item.id)
    void action.finally(() => setBusyId(null))
  }

  const renderRow = (item: AgentQueueRailItem) => {
    const unknown = item.state === 'delivery-unknown'
    const detail = item.detail ?? (unknown ? t('agentRuntime.queue.deliveryUnknown') : '')
    const removeLabel = unknown ? t('agentRuntime.queue.discard') : t('localAgent.queue.remove')
    return (
      <div key={item.id} className="flex items-center gap-2 rounded-[12px] px-2 py-1.5 text-xs hover:bg-[color:var(--color-accent)]/50">
        <span className="shrink-0 tabular-nums text-[10px] text-[color:var(--color-muted-foreground)]">#{item.position + 1}</span>
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-[11.5px] text-[color:var(--color-foreground)] hover:underline"
          onClick={() => {
            if (item.threadId !== threadId) onSelectThread(item.threadId)
          }}
          title={item.title}
        >
          {item.title}
        </button>
        {detail ? <span className="max-w-[40%] shrink-0 truncate text-[10px] text-[color:var(--color-muted-foreground)]">{detail}</span> : null}
        <button
          type="button"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-40"
          disabled={busyId !== null || unknown || item.position === 0}
          onClick={() => {
            setBusyId(item.id)
            void promoteQueued(item.ref, item.id).finally(() => setBusyId(null))
          }}
          title={t('localAgent.queue.promote')}
          aria-label={t('localAgent.queue.promote')}
        >
          <ArrowUpToLine className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-destructive)]/10 hover:text-[color:var(--color-destructive)] disabled:opacity-40"
          disabled={busyId !== null}
          onClick={() => removeQueuedItem(item)}
          title={removeLabel}
          aria-label={removeLabel}
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>
      </div>
    )
  }

  return (
    <div className="w-full min-w-0">
      <div className="rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-3 py-2">
        {mine.length > 0 ? (
          <>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[color:var(--color-muted-foreground)]">
              <AgentQueuedIndicator count={mine.length} size={12} title={t('localAgent.queue.threadBadge', { count: String(mine.length) })} />
              {t('localAgent.queue.threadTitle', { count: String(mine.length) })}
            </div>
            <div className="mt-1.5 space-y-1">{mine.map(renderRow)}</div>
          </>
        ) : null}
        {others.length > 0 ? (
          <div className={mine.length > 0 ? 'mt-1 border-t border-[color:var(--color-border)]/70 pt-1' : ''}>
            <button
              type="button"
              className="flex w-full items-center gap-1.5 rounded-[12px] px-2 py-1.5 text-left text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]"
              aria-expanded={othersOpen}
              onClick={() => setOthersOpen((open) => !open)}
            >
              <AgentQueuedIndicator count={others.length} size={12} title={t('localAgent.queue.threadBadge', { count: String(others.length) })} />
              <span className="min-w-0 flex-1 truncate">{t('localAgent.queue.otherThreads', { count: String(others.length) })}</span>
              {/* 展开是为了处理别的会话的排队项：默认收起，当前对话不被别人的排队占位。 */}
              {othersOpen ? <ChevronUp className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />}
            </button>
            {othersOpen ? <div className="mt-1 space-y-1">{others.map(renderRow)}</div> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
