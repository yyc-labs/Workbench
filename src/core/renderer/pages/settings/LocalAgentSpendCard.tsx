import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { localAgentPricingCurrencyForLocale } from '../../../shared/localAgent/pricing'
import type { LocalAgentRunSummary } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { formatCompactCount } from '../agent/agent.runStats'
import { computeRunsSpend, createLocalAgentPricingResolver, formatSpendEstimate, type LocalAgentSpendEstimate } from '../agent/agent.spend'

/**
 * 设置页的消费卡片：把「所有项目、所有会话」的用量按当前模型单价折算成累计总消费。
 * 只读统计，不写任何数据；模型单价改了以后点一次刷新就会按新价重算。
 */
export function LocalAgentSpendCard() {
  const { t, locale } = useI18n()
  // 金额币种跟随界面语言：中文界面看人民币价，英文界面看美元价（不做汇率换算）。
  const currency = localAgentPricingCurrencyForLocale(locale)
  const config = useAppStore((state) => state.localAgentConfig)
  const [runs, setRuns] = useState<LocalAgentRunSummary[] | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const next = await window.electronAPI.listAgentRuntimeNativeRuns()
      setRuns(next)
    } catch {
      setRuns([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const resolver = useMemo(() => createLocalAgentPricingResolver(config), [config])
  const spend = useMemo<LocalAgentSpendEstimate | null>(() => (runs ? computeRunsSpend(runs, resolver, currency) : null), [runs, resolver, currency])
  const amount = spend ? formatSpendEstimate(spend) : ''
  const pricedModels = config.models.filter((model) => model.pricing?.rates[currency]).length

  return (
    <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.spendTitle')}</h3>
          <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.spendNote')}</p>
        </div>
        <button
          type="button"
          className="quiet-control inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[color:var(--color-foreground)] disabled:opacity-50"
          onClick={() => {
            void refresh()
          }}
          disabled={loading}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('localAgent.settings.spendRefresh')}
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-x-8 gap-y-3">
        <div>
          <div className="text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.spendTotal')}</div>
          <div className="mt-0.5 text-[26px] font-semibold tabular-nums leading-8 text-[color:var(--color-foreground)]">{amount || '—'}</div>
        </div>
        <div className="grid gap-x-6 gap-y-1 text-[11px] tabular-nums">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.spendRuns')}</span>
            <span className="text-[color:var(--color-foreground)]">{runs ? runs.length : '—'}</span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.spendPricedCalls')}</span>
            <span className="text-[color:var(--color-foreground)]">{spend ? spend.pricedCalls : '—'}</span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.spendPricedModels')}</span>
            <span className="text-[color:var(--color-foreground)]">{pricedModels}</span>
          </div>
        </div>
      </div>

      {spend && spend.unpricedCalls > 0 ? <p className="mt-3 text-[10px] leading-5 text-[color:var(--color-warning)]">{t('localAgent.settings.spendUnpriced', { calls: String(spend.unpricedCalls), input: formatCompactCount(spend.unpricedInputTokens), output: formatCompactCount(spend.unpricedOutputTokens) })}</p> : null}
      {runs && runs.length === 0 ? <p className="mt-3 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.spendEmpty')}</p> : null}
    </section>
  )
}
