import { useEffect, useState } from 'react'
import type { LocalAgentChatMessage, LocalAgentRunContextView, LocalAgentRunSummary } from '../../../shared/localAgent/types'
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

/** 骨架卡的行宽，模拟不同消息的正文字数。 */
const SKELETON_CARDS = [
  ['94%', '86%', '62%'],
  ['90%', '74%', '88%', '40%'],
  ['96%', '58%'],
  ['92%', '84%', '66%', '48%'],
] as const

function ContextMessagesSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2">
      {SKELETON_CARDS.map((lines, index) => (
        <div key={lines.join('-')} className="rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/20 px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="git-panel-skeleton h-3.5 w-12 rounded-full" />
            <span className="git-panel-skeleton h-3 w-16 rounded-full" />
            {index % 2 === 0 ? <span className="git-panel-skeleton h-3 w-24 rounded-full" /> : null}
          </div>
          <div className="mt-2.5 flex flex-col gap-1.5">
            {lines.map((width) => (
              <span key={width} className="git-panel-skeleton h-2.5 rounded-full" style={{ width }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export function AgentContextDialog({ open, onClose, summary }: AgentContextDialogProps) {
  const { t, formatDateTime } = useI18n()
  const [loaded, setLoaded] = useState<{ runId: string; view: LocalAgentRunContextView } | null>(null)
  const [loading, setLoading] = useState(false)
  const projectId = summary?.projectId
  const runId = summary?.id
  const status = summary?.status

  useEffect(() => {
    if (!open || !projectId || !runId) return
    let cancelled = false
    setLoading(true)
    window.electronAPI
      .getAgentRuntimeNativeRunContext(projectId, runId)
      .then((next) => {
        if (cancelled) return
        setLoaded({ runId, view: next })
      })
      .catch(() => {
        if (!cancelled) setLoaded({ runId, view: { messages: [], delivered: true, sourceRunId: null, sourceAt: null } })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // status 参与依赖：运行结束时会写入完整快照，这里跟着再取一次，把「上一次」换成真正的本轮快照。
  }, [open, projectId, runId, status])

  // 数据按 runId 认账：换了 run 就视为没数据，骨架只在真正还没有本次内容时铺。
  const view = loaded && loaded.runId === runId ? loaded.view : null
  const messages = view?.messages ?? []
  const delivered = view?.delivered ?? true
  // 状态变化引起的重取只静默替换内容，弹窗不该跟着闪一下。
  const firstLoad = loading && view === null
  const sent = summary?.sentMessages
  const total = summary?.totalMessages
  const active = status === 'running' || status === 'waiting-approval' || status === 'retrying' || status === 'queued'
  const fromPrevious = Boolean(view?.sourceRunId) && view?.sourceRunId !== runId
  // 本轮预写的快照：运行中看到的是首个请求那份，收尾后会被最终版覆盖，提示一句免得以为只有这么点。
  const showLiveNote = active && Boolean(view?.sourceRunId) && view?.sourceRunId === runId && messages.length > 0

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[860px]" ariaLabel={t('localAgent.contextView.title')}>
      <div className="flex h-[min(80vh,780px)] flex-col">
        <div className="border-b border-[color:var(--color-border)] px-5 py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.contextView.title')}</h2>
            {fromPrevious ? <span className="rounded-full border border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning)]/10 px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-warning)]">{t('localAgent.contextView.previousBadge')}</span> : null}
          </div>
          <p className="mt-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">
            {t('localAgent.contextView.hint')}
            {typeof sent === 'number' && typeof total === 'number' ? <span className={sent < total ? 'ml-1.5 text-[color:var(--color-warning)]' : 'ml-1.5'}>{t('localAgent.context.sentMessages', { sent: String(sent), total: String(total) })}</span> : null}
          </p>
          {fromPrevious && messages.length > 0 ? (
            <p className="mt-2 rounded-[10px] border border-[color:var(--color-warning)]/30 bg-[color:var(--color-warning)]/10 px-3 py-2 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">
              {active ? t('localAgent.contextView.previousRunning') : t('localAgent.contextView.previousMissing')}
              {typeof view?.sourceAt === 'number' ? <span className="ml-1.5 tabular-nums">{formatDateTime(view.sourceAt)}</span> : null}
            </p>
          ) : null}
          {showLiveNote ? <p className="mt-2 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.contextView.live')}</p> : null}
          {messages.length > 0 && !delivered && !active ? <p className="mt-2 rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/30 px-3 py-2 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.contextView.undelivered')}</p> : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {firstLoad ? (
            <ContextMessagesSkeleton label={t('common.loading')} />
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
