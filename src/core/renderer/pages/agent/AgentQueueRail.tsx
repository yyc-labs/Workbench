import { ArrowUpToLine, ChevronDown, ChevronUp, X } from 'lucide-react'
import { useState } from 'react'
import { AgentQueuedIndicator } from '../../../../../packages/agent-ui/src/AgentQueuedIndicator'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { localAgentThreadKey } from '../../stores/appStore.localAgentSlice'
import { type AgentQueueEntry, splitQueueByThread } from './agentQueue'

type Props = {
  projectId: string
  /** 当前会话：只有本会话的排队项直接列出来，别的会话收进折叠行。 */
  threadId: string | null
  /** 已按 run 列表 join 好的排队项：面板可见性与空态由外层面板区判定。 */
  entries: AgentQueueEntry[]
  onSelectThread: (threadId: string) => void
}

/**
 * 项目排队面板：真相在主进程磁盘队列，这里渲染 store 的事件镜像 + 撤回/置顶操作。
 *
 * 展示按会话分层：本会话的排队项直接列出来（就是这个会话后面还要跑哪几条），
 * 其他会话的收进「其他会话 N 条」折叠行——排队不该在别的会话里铺满输入框上方。
 * 折叠行仍可展开并跳转过去处理，能力一点没少，只是默认不打扰当前对话。
 */
export function AgentQueueRail({ projectId, threadId, entries, onSelectThread }: Props) {
  const { t } = useI18n()
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const removeQueued = useAppStore((s) => s.removeQueuedLocalAgentRun)
  const promoteQueued = useAppStore((s) => s.promoteQueuedLocalAgentRun)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [othersOpen, setOthersOpen] = useState(false)

  if (entries.length === 0) return null
  const currentKey = threadKey ? localAgentThreadKey(projectId, threadKey.split(':')[1] ?? '') : null
  const { mine, others } = splitQueueByThread(entries, threadId)

  const renderRow = (item: AgentQueueEntry) => (
    <div key={item.runId} className="flex items-center gap-2 rounded-[12px] px-2 py-1.5 text-xs hover:bg-[color:var(--color-accent)]/50">
      <span className="shrink-0 tabular-nums text-[10px] text-[color:var(--color-muted-foreground)]">#{item.position + 1}</span>
      <button
        type="button"
        className="min-w-0 flex-1 truncate text-left text-[11.5px] text-[color:var(--color-foreground)] hover:underline"
        onClick={() => {
          const targetThreadId = item.run.threadId ?? item.run.id
          if (currentKey !== localAgentThreadKey(projectId, targetThreadId)) onSelectThread(targetThreadId)
        }}
        title={item.run.title}
      >
        {item.run.title}
      </button>
      <span className="max-w-[40%] shrink-0 truncate text-[10px] text-[color:var(--color-muted-foreground)]">{item.run.modelName || item.run.model}</span>
      <button
        type="button"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-40"
        disabled={busyId !== null || item.position === 0}
        onClick={() => {
          setBusyId(item.runId)
          void promoteQueued(projectId, item.runId).finally(() => setBusyId(null))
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
        onClick={() => {
          setBusyId(item.runId)
          void removeQueued(projectId, item.runId).finally(() => setBusyId(null))
        }}
        title={t('localAgent.queue.remove')}
        aria-label={t('localAgent.queue.remove')}
      >
        <X className="h-3.5 w-3.5" strokeWidth={1.8} />
      </button>
    </div>
  )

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
