import { ClipboardCopy } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { localAgentPricingCurrencyForLocale } from '../../../shared/localAgent/pricing'
import type { LocalAgentRunDetail, LocalAgentRunSummary } from '../../../shared/localAgent/types'
import { ModalShell } from '../../components/ModalShell'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { buildRunStats, buildThreadUsage, formatCompactCount, formatRunStats } from './agent.runStats'
import { computeRunSpend, computeRunsSpend, computeThreadSpend, createLocalAgentPricingResolver, formatSpendEstimate, formatSpendPhases } from './agent.spend'

type AgentRunStatsDialogProps = {
  open: boolean
  onClose: () => void
  detail: LocalAgentRunDetail | null
  /** 当前会话的全部运行，用于累计消耗。 */
  turns: LocalAgentRunDetail[]
}

function seconds(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
}

/** 一次运行的耗时画像：上方看总账，中间看工具花在哪，下方看 token 与上下文。 */
export function AgentRunStatsDialog({ open, onClose, detail, turns }: AgentRunStatsDialogProps) {
  const { t, locale } = useI18n()
  // 金额币种跟随界面语言（中文→人民币价、英文→美元价），不按汇率换算。
  const currency = localAgentPricingCurrencyForLocale(locale)
  const config = useAppStore((state) => state.localAgentConfig)
  const stats = useMemo(() => (detail ? buildRunStats(detail) : null), [detail])
  const threadUsage = useMemo(() => buildThreadUsage(turns), [turns])
  // 花费按「每次调用发生的那一刻」折算：跨忙时/闲时分界的运行不会被一刀切。
  const pricingResolver = useMemo(() => createLocalAgentPricingResolver(config), [config])
  const runSpend = useMemo(() => (detail ? computeRunSpend(detail, pricingResolver, currency) : null), [detail, pricingResolver, currency])
  const threadSpend = useMemo(() => computeThreadSpend(turns, pricingResolver, currency), [turns, pricingResolver, currency])
  const [allRuns, setAllRuns] = useState<LocalAgentRunSummary[] | null>(null)

  // 累计总消费要扫所有项目的轮次摘要：只在弹窗打开时拉一次，不在渲染期反复跑。
  useEffect(() => {
    if (!open) return
    let cancelled = false
    window.electronAPI
      .listAgentRuntimeNativeRuns()
      .then((runs) => {
        if (!cancelled) setAllRuns(runs)
      })
      .catch(() => {
        if (!cancelled) setAllRuns([])
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const totalSpend = useMemo(() => (allRuns ? computeRunsSpend(allRuns, pricingResolver, currency) : null), [allRuns, pricingResolver, currency])
  const runAmount = runSpend ? formatSpendEstimate(runSpend) : ''
  const threadAmount = formatSpendEstimate(threadSpend)
  const totalAmount = totalSpend ? formatSpendEstimate(totalSpend) : ''
  const phases = runSpend ? formatSpendPhases(runSpend) : ''
  const text = useMemo(() => {
    if (!stats) return ''
    const lines = [formatRunStats(stats, t, threadUsage)]
    lines.push(`${t('localAgent.stats.spend')}${t('localAgent.stats.spendRun')} ${runAmount || '—'} · ${t('localAgent.stats.spendThread')} ${threadAmount || '—'} · ${t('localAgent.stats.spendTotal')} ${totalAmount || '—'}`)
    if (phases) lines.push(`${t('localAgent.stats.spendPhases')} ${phases}`)
    return lines.join('\n')
  }, [stats, t, threadUsage, runAmount, threadAmount, totalAmount, phases])

  const copy = async () => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('localAgent.stats.copied'))
    } catch {
      toast.error(t('localAgent.stats.copyFailed'))
    }
  }

  const duration = stats?.durationMs ?? null
  const modelShare = duration && duration > 0 && stats ? stats.model.totalMs / duration : 0
  const toolShare = duration && duration > 0 && stats ? stats.tools.totalMs / duration : 0
  const otherShare = Math.max(0, 1 - modelShare - toolShare)

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[820px]" ariaLabel={t('localAgent.stats.title')}>
      <div className="flex max-h-[min(80vh,760px)] flex-col">
        <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.stats.title')}</h2>
            {stats ? <p className="mt-0.5 truncate text-[11px] text-[color:var(--color-muted-foreground)]">{stats.title}</p> : null}
          </div>
          <button
            type="button"
            className="ml-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
            onClick={() => {
              void copy()
            }}
            disabled={!text}
          >
            <ClipboardCopy className="h-3.5 w-3.5" strokeWidth={1.8} />
            {t('localAgent.stats.copy')}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {stats ? (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Tile label={t('localAgent.stats.duration')} value={seconds(stats.durationMs)} hint={`${t('localAgent.stats.steps')} ${stats.steps}`} />
                <Tile label={t('localAgent.stats.model')} value={seconds(stats.model.totalMs)} hint={`${stats.model.calls} · ${t('localAgent.stats.avg')} ${seconds(stats.model.avgMs)}`} />
                <Tile label={t('localAgent.stats.tools')} value={seconds(stats.tools.totalMs)} hint={`${stats.tools.calls} · ${t('localAgent.stats.max')} ${seconds(stats.tools.slowest[0]?.ms ?? 0)}`} />
                <Tile label={t('localAgent.stats.context')} value={stats.context.tokens !== null ? formatCompactCount(stats.context.tokens) : '—'} hint={`${t('localAgent.stats.sent')} ${stats.context.sent ?? '—'}/${stats.context.total ?? '—'}`} />
              </div>

              <div>
                <div className="flex h-2 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
                  {modelShare > 0 ? <span className="h-full bg-[color:var(--color-primary)]/55" style={{ width: `${modelShare * 100}%` }} /> : null}
                  {toolShare > 0 ? <span className="h-full bg-[color:var(--color-warning)]/60" style={{ width: `${toolShare * 100}%` }} /> : null}
                  {otherShare > 0 ? <span className="h-full bg-[color:var(--color-muted-foreground)]/25" style={{ width: `${otherShare * 100}%` }} /> : null}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-[color:var(--color-muted-foreground)]">
                  <Legend tone="bg-[color:var(--color-primary)]/55" label={`${t('localAgent.stats.model')} ${(modelShare * 100).toFixed(0)}%`} />
                  <Legend tone="bg-[color:var(--color-warning)]/60" label={`${t('localAgent.stats.tools')} ${(toolShare * 100).toFixed(0)}%`} />
                  <Legend tone="bg-[color:var(--color-muted-foreground)]/25" label={`${t('localAgent.stats.other')} ${(otherShare * 100).toFixed(0)}%`} />
                </div>
                <p className="mt-1 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.mainAgentNote')}</p>
              </div>

              <Section title={t('localAgent.stats.tools')}>
                <table className="w-full text-[11px] tabular-nums">
                  <thead>
                    <tr className="text-[10px] text-[color:var(--color-muted-foreground)]">
                      <th className="pb-1 text-left font-medium">{t('localAgent.stats.tool')}</th>
                      <th className="pb-1 text-right font-medium">{t('localAgent.stats.calls')}</th>
                      <th className="pb-1 text-right font-medium">{t('localAgent.stats.total')}</th>
                      <th className="pb-1 text-right font-medium">{t('localAgent.stats.share')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.tools.byType.map((item) => {
                      const share = stats.tools.totalMs > 0 ? item.totalMs / stats.tools.totalMs : 0
                      return (
                        <tr key={item.name} className="border-t border-[color:var(--color-border)]">
                          <td className="py-1.5 pr-2 text-[color:var(--color-foreground)]">{t(`localAgent.tools.${item.name}.title`)}</td>
                          <td className="py-1.5 text-right text-[color:var(--color-muted-foreground)]">{item.count}</td>
                          <td className="py-1.5 text-right text-[color:var(--color-foreground)]">{seconds(item.totalMs)}</td>
                          <td className="py-1.5 text-right text-[color:var(--color-muted-foreground)]">{(share * 100).toFixed(0)}%</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {stats.tools.slowest.length > 0 ? (
                  <div className="mt-3">
                    <div className="text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.slowestCalls')}</div>
                    <div className="mt-1 flex flex-col gap-1">
                      {stats.tools.slowest.map((item, index) => (
                        <div key={`${item.name}-${index}`} className="flex items-baseline gap-2 rounded-[8px] bg-[color:var(--color-accent)]/30 px-2 py-1">
                          <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t(`localAgent.tools.${item.name}.title`)}</span>
                          <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-foreground)]">{seconds(item.ms)}</span>
                          <span className="min-w-0 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]" title={item.args}>
                            {item.args}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </Section>

              {stats.subagents ? (
                <Section title={`${t('localAgent.stats.subagents')} · ${stats.subagents.calls}`}>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                    <Row label={t('localAgent.stats.model')} value={`${stats.subagents.modelCalls} · ${seconds(stats.subagents.modelMs)}`} />
                    <Row label={t('localAgent.stats.tools')} value={`${stats.subagents.toolCalls} · ${seconds(stats.subagents.toolMs)}`} />
                    <Row label={t('localAgent.stats.input')} value={stats.subagents.tokens ? formatCompactCount(stats.subagents.tokens.input) : '—'} />
                    <Row label={t('localAgent.stats.output')} value={stats.subagents.tokens ? formatCompactCount(stats.subagents.tokens.output) : '—'} />
                    <Row label={t('localAgent.stats.cached')} value={stats.subagents.tokens ? formatCompactCount(stats.subagents.tokens.cached) : '—'} />
                    <Row label={t('localAgent.stats.reasoning')} value={stats.subagents.tokens ? formatCompactCount(stats.subagents.tokens.reasoning) : '—'} />
                  </div>
                  <p className="mt-2 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.subagentNote')}</p>
                </Section>
              ) : null}

              {stats.tokens ? (
                <Section title={stats.subagents ? `${t('localAgent.stats.tokens')} · ${t('localAgent.stats.mainAgent')}` : t('localAgent.stats.tokens')}>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                    <Row label={t('localAgent.stats.input')} value={formatCompactCount(stats.tokens.input)} />
                    <Row label={t('localAgent.stats.output')} value={formatCompactCount(stats.tokens.output)} />
                    <Row label={t('localAgent.stats.cached')} value={`${formatCompactCount(stats.tokens.cached)} · ${(stats.tokens.cacheRate * 100).toFixed(1)}%`} />
                    <Row label={t('localAgent.stats.reasoning')} value={formatCompactCount(stats.tokens.reasoning)} />
                  </div>
                </Section>
              ) : null}

              <Section title={t('localAgent.stats.spend')}>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                  <Row label={t('localAgent.stats.spendRun')} value={runAmount || '—'} />
                  <Row label={t('localAgent.stats.spendThread')} value={threadAmount || '—'} />
                  <Row label={t('localAgent.stats.spendTotal')} value={totalSpend ? totalAmount || '—' : t('localAgent.stats.spendLoading')} />
                  {phases ? <Row label={t('localAgent.stats.spendPhases')} value={phases} /> : null}
                </div>
                {totalSpend && totalSpend.unpricedCalls > 0 ? <p className="mt-2 text-[10px] leading-4 text-[color:var(--color-warning)]">{t('localAgent.stats.spendUnpriced', { calls: String(totalSpend.unpricedCalls) })}</p> : null}
                {!runAmount && !threadAmount && (!totalSpend || !totalAmount) ? <p className="mt-2 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.spendNotConfigured')}</p> : null}
                <p className="mt-2 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.spendNote')}</p>
              </Section>

              <Section title={t('localAgent.stats.context')}>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                  <Row label={t('localAgent.stats.context')} value={stats.context.tokens !== null ? formatCompactCount(stats.context.tokens) : '—'} />
                  <Row label={t('localAgent.stats.sent')} value={stats.context.sent !== null && stats.context.total !== null ? `${stats.context.sent}/${stats.context.total}` : '—'} />
                  <Row label={t('localAgent.stats.compressions')} value={String(stats.context.compressions)} />
                  <Row label={t('localAgent.stats.status')} value={stats.status} />
                </div>
              </Section>

              <Section title={t('localAgent.stats.thread')}>
                {threadUsage.tokens ? (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                    <Row label={t('localAgent.stats.runs')} value={String(threadUsage.runs)} />
                    <Row label={t('localAgent.stats.model')} value={String(threadUsage.tokens.calls)} />
                    <Row label={t('localAgent.stats.input')} value={formatCompactCount(threadUsage.tokens.input)} />
                    <Row label={t('localAgent.stats.duration')} value={seconds(threadUsage.durationMs)} />
                    <Row label={t('localAgent.stats.cached')} value={`${formatCompactCount(threadUsage.tokens.cached)} · ${(threadUsage.tokens.cacheRate * 100).toFixed(1)}%`} />
                    <Row label={t('localAgent.stats.output')} value={formatCompactCount(threadUsage.tokens.output)} />
                    <Row label={t('localAgent.stats.reasoning')} value={formatCompactCount(threadUsage.tokens.reasoning)} />
                  </div>
                ) : (
                  <p className="text-[11px] text-[color:var(--color-muted-foreground)]">—</p>
                )}
              </Section>
            </div>
          ) : (
            <p className="py-8 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.stats.empty')}</p>
          )}
        </div>
      </div>
    </ModalShell>
  )
}

function Tile({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/60 px-3 py-2.5">
      <div className="text-[10px] text-[color:var(--color-muted-foreground)]">{label}</div>
      <div className="mt-0.5 text-base font-semibold tabular-nums text-[color:var(--color-foreground)]">{value}</div>
      <div className="mt-0.5 truncate text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{hint}</div>
    </div>
  )
}

function Legend({ tone, label }: { tone: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`h-1.5 w-1.5 rounded-full ${tone}`} />
      {label}
    </span>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/60 px-3 py-2.5">
      <div className="mb-2 text-[11px] font-semibold text-[color:var(--color-foreground)]">{title}</div>
      {children}
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-[color:var(--color-muted-foreground)]">{label}</span>
      <span className="text-[color:var(--color-foreground)]">{value}</span>
    </div>
  )
}
