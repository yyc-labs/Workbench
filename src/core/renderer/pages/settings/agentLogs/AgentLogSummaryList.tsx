import { Bot, RadioTower } from 'lucide-react'
import { memo, useRef } from 'react'
import type { AgentLogSummary } from '../../../../shared/types'
import { useVirtualRows, VirtualRows } from '../../../components/VirtualRows'
import { useI18n } from '../../../i18n'
import { agentLogKey } from './agentLogs.helpers'

type AgentLogSummaryListProps = {
  items: AgentLogSummary[]
  selectedKey: string | null
  emptyReason: 'none' | 'filtered'
  onSelect: (item: AgentLogSummary) => void
  onOpenItem?: (item: AgentLogSummary) => void
}

function levelClassName(level: AgentLogSummary['level']): string {
  if (level === 'error') return 'text-[color:var(--color-destructive)]'
  if (level === 'warn') return 'text-amber-600 dark:text-amber-400'
  return 'text-[color:var(--color-muted-foreground)]'
}

function MetaBadge({ value }: { value: string | number }) {
  return (
    <span className="max-w-full truncate rounded-full bg-[color:var(--color-background-sunken)]/55 px-2.5 py-1" title={String(value)}>
      {value}
    </span>
  )
}

type AgentLogSummaryRowProps = {
  item: AgentLogSummary
  active: boolean
  onSelect: (item: AgentLogSummary) => void
  onOpenItem?: (item: AgentLogSummary) => void
}

/** 单条日志摘要：抽出来是为了 `memo` 生效——日志每 3.5s 轮询换数组，未变化的行不该重渲染。 */
const AgentLogSummaryRow = memo(function AgentLogSummaryRow({ item, active, onSelect, onOpenItem }: AgentLogSummaryRowProps) {
  const { t, formatDateTime } = useI18n()
  const Icon = item.source === 'ai-gateway' ? Bot : RadioTower

  return (
    <button type="button" onClick={() => onSelect(item)} onDoubleClick={() => onOpenItem?.(item)} className={`button-interactive w-full rounded-[18px] px-3.5 py-3 text-left transition-colors ${active ? 'bg-[color:var(--color-card)] shadow-sm' : 'hover:bg-[color:var(--color-accent)]/70'}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className={`shrink-0 text-[10px] font-semibold uppercase tracking-[0.14em] ${levelClassName(item.level)}`}>{item.level}</div>
          <div className="truncate text-sm font-semibold text-[color:var(--color-foreground)]">{item.title}</div>
        </div>
        <div className="shrink-0 text-right text-xs text-[color:var(--color-muted-foreground)]">
          {formatDateTime(item.timestamp, {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}
        </div>
      </div>

      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[color:var(--color-background-sunken)]/70 px-2.5 py-1">
          <Icon className="h-3.5 w-3.5" strokeWidth={1.8} />
          {item.source === 'ai-gateway' ? t('settings.agentLogs.sourceGateway') : t('settings.agentLogs.sourceHooks')}
        </span>
        {item.route && <MetaBadge value={item.route} />}
        {item.providerName && <MetaBadge value={item.providerName} />}
        {item.providerEvent && <MetaBadge value={item.providerEvent} />}
        {item.canonicalEvent && <MetaBadge value={item.canonicalEvent} />}
        {item.model && <MetaBadge value={item.model} />}
        {typeof item.statusCode === 'number' && <MetaBadge value={item.statusCode} />}
        {typeof item.durationMs === 'number' && <MetaBadge value={`${item.durationMs}ms`} />}
        {item.source === 'ai-gateway' && typeof item.streamRetryAttempt === 'number' && typeof item.maxStreamRetryAttempts === 'number' && <MetaBadge value={`${t('settings.agentLogs.streamRetryAttempt')}: ${item.streamRetryAttempt}/${item.maxStreamRetryAttempts}`} />}
        {item.source === 'ai-gateway' && typeof item.timeoutRetryAttempt === 'number' && typeof item.maxTimeoutRetryAttempts === 'number' && <MetaBadge value={`${t('settings.agentLogs.timeoutRetryAttempt')}: ${item.timeoutRetryAttempt}/${item.maxTimeoutRetryAttempts}`} />}
        {item.stream && <MetaBadge value={t('settings.agentLogs.requestedStream')} />}
        {item.truncated && <MetaBadge value={t('settings.agentLogs.truncated')} />}
      </div>
    </button>
  )
})

export function AgentLogSummaryList({ items, selectedKey, emptyReason, onSelect, onOpenItem }: AgentLogSummaryListProps) {
  const { t } = useI18n()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 日志条数没有上限且每 3.5s 整体刷新：只挂载视口内的条目。
  // key 必须用 agentLogKey（轮询会换数组引用，用 index 会错位闪烁）。
  const virtualRows = useVirtualRows({
    scrollRef,
    items,
    getItemKey: (item) => agentLogKey(item),
    estimateSize: () => 88,
    gap: 8,
  })

  return (
    <div className="quiet-control min-h-[460px] rounded-[24px] p-3">
      <div className="flex items-center justify-between gap-3 px-2 py-2">
        <div className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('settings.agentLogs.listTitle')}</div>
        <span className="rounded-full bg-[color:var(--color-card)] px-3 py-1 text-xs text-[color:var(--color-muted-foreground)]">{items.length}</span>
      </div>

      {items.length === 0 ? (
        <div className="mt-2 rounded-[18px] bg-[color:var(--color-card)] px-4 py-10 text-center text-sm text-[color:var(--color-muted-foreground)]">{emptyReason === 'filtered' ? t('settings.agentLogs.noFilteredLogs') : t('settings.agentLogs.noLogs')}</div>
      ) : (
        <div ref={scrollRef} className="mt-2 max-h-[640px] overflow-y-auto pr-1 lg:max-h-[calc(100vh-360px)]">
          <VirtualRows state={virtualRows} renderItem={(item) => <AgentLogSummaryRow item={item} active={agentLogKey(item) === selectedKey} onSelect={onSelect} onOpenItem={onOpenItem} />} />
        </div>
      )}
    </div>
  )
}
