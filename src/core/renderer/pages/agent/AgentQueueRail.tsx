import { ArrowUpToLine, ListOrdered, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { localAgentThreadKey } from '../../stores/appStore.localAgentSlice'

type Props = {
  projectId: string
  onSelectThread: (threadId: string) => void
}

/** 项目排队面板：真相在主进程磁盘队列，这里渲染 store 的事件镜像 + 撤回/置顶操作。 */
export function AgentQueueRail({ projectId, onSelectThread }: Props) {
  const { t } = useI18n()
  const queue = useAppStore((s) => s.localAgentQueueByProjectId[projectId])
  const runs = useAppStore((s) => s.localAgentRunsByProjectId[projectId])
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const refreshQueue = useAppStore((s) => s.refreshLocalAgentQueue)
  const removeQueued = useAppStore((s) => s.removeQueuedLocalAgentRun)
  const promoteQueued = useAppStore((s) => s.promoteQueuedLocalAgentRun)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    if (projectId) void refreshQueue(projectId)
  }, [projectId, refreshQueue])

  const items = useMemo(() => {
    if (!queue?.length) return []
    const byId = new Map((runs ?? []).map((run) => [run.id, run]))
    return queue.map((runId, position) => ({ run: byId.get(runId), runId, position })).filter((item) => item.run)
  }, [queue, runs])

  if (items.length === 0) return null
  const currentKey = threadKey ? localAgentThreadKey(projectId, threadKey.split(':')[1] ?? '') : null

  return (
    <div className="mx-auto w-full max-w-[720px] px-1 pb-2">
      <div className="rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-3 py-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[color:var(--color-muted-foreground)]">
          <ListOrdered className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('localAgent.queue.title', { count: String(items.length) })}
        </div>
        <div className="mt-1.5 space-y-1">
          {items.map((item) => (
            <div key={item.runId} className="flex items-center gap-2 rounded-[12px] px-2 py-1.5 text-xs hover:bg-[color:var(--color-accent)]/50">
              <span className="shrink-0 tabular-nums text-[10px] text-[color:var(--color-muted-foreground)]">#{item.position + 1}</span>
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left text-[11.5px] text-[color:var(--color-foreground)] hover:underline"
                onClick={() => {
                  const threadId = item.run!.threadId ?? item.run!.id
                  if (currentKey !== localAgentThreadKey(projectId, threadId)) onSelectThread(threadId)
                }}
                title={item.run!.title}
              >
                {item.run!.title}
              </button>
              <span className="shrink-0 truncate text-[10px] text-[color:var(--color-muted-foreground)]">{item.run!.modelName || item.run!.model}</span>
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
          ))}
        </div>
      </div>
    </div>
  )
}
