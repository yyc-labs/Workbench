import { Plus, Trash2 } from 'lucide-react'
import { DEEPSEEK_PRICING_SOURCE_URL, DEEPSEEK_PRICING_SOURCE_URL_CN, formatLocalAgentPricingWindow, LOCAL_AGENT_PRICING_PRESETS, localAgentCostCurrencySymbol, parseClockMinutes } from '../../../shared/localAgent/pricing'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { useI18n } from '../../i18n'
import { applyHalfOffPeak, applyPricingPreset, buildPricingWindow, draftCurrencyPriced, type PricingDraft, type PricingRateDraft, pricingFromDraft } from './localAgentPricing'

type LocalAgentPricingFieldsProps = {
  draft: PricingDraft
  onChange: (next: PricingDraft) => void
}

/** 模型编辑弹窗里的「计费」区：两套币种单价 + 峰谷时段，全部只用于界面上的花费估算。 */
export function LocalAgentPricingFields({ draft, onChange }: LocalAgentPricingFieldsProps) {
  const { t } = useI18n()
  // 草稿能解析出配置时，顺便把它按时段口径换算成本机时间，方便用户对照自己的作息。
  const parsed = pricingFromDraft(draft)
  const tier = draft.rates[draft.currency]
  const symbol = localAgentCostCurrencySymbol(draft.currency)

  const patch = (next: Partial<PricingDraft>) => onChange({ ...draft, ...next })
  const patchRate = (group: 'peak' | 'offPeak', field: keyof PricingRateDraft, value: string) => onChange({ ...draft, rates: { ...draft.rates, [draft.currency]: { ...tier, [group]: { ...tier[group], [field]: value } } } })

  /** 逐行换算本机时段：某一行还没填对时只影响它自己，不连带其它行错位。 */
  const windowLocalLabel = (row: { start: string; end: string }): string => {
    if (!parsed || parsed.timeZone !== 'utc') return ''
    const start = parseClockMinutes(row.start)
    const end = parseClockMinutes(row.end)
    if (start === null || end === null || start === end) return ''
    return formatLocalAgentPricingWindow({ startMinute: Math.min(1439, start), endMinute: Math.min(1440, end) }, parsed)
  }

  return (
    <div className="rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/50 px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.pricingTitle')}</h3>
          <p className="mt-1 text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingNote')}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {LOCAL_AGENT_PRICING_PRESETS.map((preset) => (
            <button key={preset.id} type="button" className="quiet-control inline-flex h-7 items-center rounded-full px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)]" onClick={() => onChange(applyPricingPreset(preset, draft.currency))}>
              {t('localAgent.settings.pricingPresetFill', { name: preset.label })}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="quiet-control inline-flex items-center gap-1 rounded-full p-1">
          {(['CNY', 'USD'] as const).map((currency) => (
            <button
              key={currency}
              type="button"
              className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium ${draft.currency === currency ? 'bg-[color:var(--color-card)] shadow-sm text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'}`}
              onClick={() => patch({ currency })}
            >
              {currency === 'CNY' ? t('localAgent.settings.pricingCurrencyCny') : t('localAgent.settings.pricingCurrencyUsd')}
              {draftCurrencyPriced(draft, currency) ? <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--color-success)]" aria-hidden /> : null}
            </button>
          ))}
        </div>
        <span className="text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingCurrencyHint')}</span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1 block text-[11px] font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.pricingTimeZone')}</span>
          <Select
            ariaLabel={t('localAgent.settings.pricingTimeZone')}
            value={draft.timeZone}
            options={[
              { value: 'utc', label: t('localAgent.settings.pricingTimeZoneUtc') },
              { value: 'local', label: t('localAgent.settings.pricingTimeZoneLocal') },
            ]}
            onChange={(value) => patch({ timeZone: value === 'local' ? 'local' : 'utc' })}
            textSize="xs"
            triggerClassName="h-8 w-full text-[11px]"
          />
        </label>
        <label className="flex items-start gap-2 pt-5 text-[11px] font-medium text-[color:var(--color-foreground)] sm:col-span-2">
          <Checkbox className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={draft.weekdaysOnly} onChange={() => patch({ weekdaysOnly: !draft.weekdaysOnly })} />
          <span>
            {t('localAgent.settings.pricingWeekdaysOnly')}
            <span className="block text-[10px] font-normal leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingWeekdaysOnlyHint')}</span>
          </span>
        </label>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="rounded-[14px] border border-[color:var(--color-border)] px-3 py-2.5">
          <div className="text-[11px] font-semibold text-[color:var(--color-foreground)]">
            {t('localAgent.settings.pricingPeak')} · {symbol}
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2">
            <label className="block">
              <span className="mb-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingInput')}</span>
              <Input type="number" min={0} step={0.001} value={tier.peak.input} onChange={(event) => patchRate('peak', 'input', event.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingCachedInput')}</span>
              <Input type="number" min={0} step={0.001} value={tier.peak.cachedInput} onChange={(event) => patchRate('peak', 'cachedInput', event.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingOutput')}</span>
              <Input type="number" min={0} step={0.001} value={tier.peak.output} onChange={(event) => patchRate('peak', 'output', event.target.value)} />
            </label>
          </div>
        </div>
        <div className="rounded-[14px] border border-[color:var(--color-border)] px-3 py-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="text-[11px] font-semibold text-[color:var(--color-foreground)]">
              {t('localAgent.settings.pricingOffPeak')} · {symbol}
            </div>
            <button type="button" className="inline-flex h-6 items-center rounded-full px-2 text-[10px] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={() => onChange(applyHalfOffPeak(draft))}>
              {t('localAgent.settings.pricingHalfOffPeak')}
            </button>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2">
            <label className="block">
              <span className="mb-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingInput')}</span>
              <Input type="number" min={0} step={0.001} value={tier.offPeak.input} onChange={(event) => patchRate('offPeak', 'input', event.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingCachedInput')}</span>
              <Input type="number" min={0} step={0.001} value={tier.offPeak.cachedInput} onChange={(event) => patchRate('offPeak', 'cachedInput', event.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingOutput')}</span>
              <Input type="number" min={0} step={0.001} value={tier.offPeak.output} onChange={(event) => patchRate('offPeak', 'output', event.target.value)} />
            </label>
          </div>
        </div>
      </div>

      <div className="mt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.pricingPeakWindows')}</span>
          <button type="button" className="quiet-control inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)]" onClick={() => patch({ peakWindows: [...draft.peakWindows, buildPricingWindow(draft.peakWindows.length)] })}>
            <Plus className="h-3 w-3" />
            {t('localAgent.settings.pricingAddWindow')}
          </button>
        </div>
        {draft.peakWindows.length === 0 ? (
          <p className="mt-1.5 text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingNoWindow')}</p>
        ) : (
          <div className="mt-1.5 flex flex-col gap-1.5">
            {draft.peakWindows.map((window) => {
              const localLabel = windowLocalLabel(window)
              return (
                <div key={window.id} className="flex flex-wrap items-center gap-1.5">
                  <Input
                    className="h-8 w-[92px] text-center tabular-nums"
                    value={window.start}
                    placeholder="01:00"
                    aria-label={t('localAgent.settings.pricingWindowStart')}
                    onChange={(event) => patch({ peakWindows: draft.peakWindows.map((item) => (item.id === window.id ? { ...item, start: event.target.value } : item)) })}
                  />
                  <span className="text-[11px] text-[color:var(--color-muted-foreground)]">–</span>
                  <Input className="h-8 w-[92px] text-center tabular-nums" value={window.end} placeholder="04:00" aria-label={t('localAgent.settings.pricingWindowEnd')} onChange={(event) => patch({ peakWindows: draft.peakWindows.map((item) => (item.id === window.id ? { ...item, end: event.target.value } : item)) })} />
                  {localLabel ? <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingWindowLocal', { range: localLabel })}</span> : null}
                  <button
                    type="button"
                    className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-destructive)]/10 hover:text-[color:var(--color-destructive)]"
                    onClick={() => patch({ peakWindows: draft.peakWindows.filter((item) => item.id !== window.id) })}
                    title={t('localAgent.settings.pricingRemoveWindow')}
                    aria-label={t('localAgent.settings.pricingRemoveWindow')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )
            })}
          </div>
        )}
        <p className="mt-1.5 text-[10px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.pricingWindowsHint', { url: DEEPSEEK_PRICING_SOURCE_URL, urlCn: DEEPSEEK_PRICING_SOURCE_URL_CN })}</p>
      </div>
    </div>
  )
}
