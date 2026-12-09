import { cloneLocalAgentModelPricing, formatClockMinutes, type LocalAgentModelPricing, type LocalAgentPricingCurrency, type LocalAgentPricingPreset, type LocalAgentPricingWindow, parseClockMinutes } from '../../../shared/localAgent/pricing'

/** 一套单价草稿（三档）；空串表示没填。 */
export interface PricingRateDraft {
  input: string
  cachedInput: string
  output: string
}

export interface PricingTierDraft {
  peak: PricingRateDraft
  /** 闲时三档全空 = 这个币种没有闲时价。 */
  offPeak: PricingRateDraft
}

/**
 * 编辑弹窗里的计费草稿：两种币种各自一套价（官方中英文页各报一种），
 * currency 只是「现在在编辑哪一套」，不影响已填的另一种。
 */
export interface PricingDraft {
  rates: Record<LocalAgentPricingCurrency, PricingTierDraft>
  currency: LocalAgentPricingCurrency
  peakWindows: Array<{ id: string; start: string; end: string }>
  timeZone: 'utc' | 'local'
  weekdaysOnly: boolean
}

let windowSeed = 0

function windowId(): string {
  windowSeed += 1
  return `w${windowSeed}`
}

function rateText(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? '' : String(value)
}

function rateDraft(rate: { input: number; cachedInput: number; output: number } | undefined): PricingRateDraft {
  return { input: rateText(rate?.input), cachedInput: rateText(rate?.cachedInput), output: rateText(rate?.output) }
}

function tierDraft(tier: { peak: { input: number; cachedInput: number; output: number }; offPeak?: { input: number; cachedInput: number; output: number } } | undefined): PricingTierDraft {
  return { peak: rateDraft(tier?.peak), offPeak: rateDraft(tier?.offPeak) }
}

/** currency 决定打开弹窗时先编辑哪套价（界面语言对应那套）。 */
export function createPricingDraft(pricing: LocalAgentModelPricing | undefined, currency: LocalAgentPricingCurrency = 'USD'): PricingDraft {
  return {
    rates: {
      USD: tierDraft(pricing?.rates.USD),
      CNY: tierDraft(pricing?.rates.CNY),
    },
    currency,
    peakWindows: (pricing?.peakWindows ?? []).map((window) => ({ id: windowId(), start: formatClockMinutes(window.startMinute), end: formatClockMinutes(window.endMinute) })),
    timeZone: pricing?.timeZone ?? 'utc',
    weekdaysOnly: pricing?.weekdaysOnly ?? false,
  }
}

/** 一键套官方价：两套币种的单价与时段一起换掉。 */
export function applyPricingPreset(preset: LocalAgentPricingPreset, currency: LocalAgentPricingCurrency = 'USD'): PricingDraft {
  return createPricingDraft(cloneLocalAgentModelPricing(preset.pricing), currency)
}

export function buildPricingWindow(index: number): { id: string; start: string; end: string } {
  // 新增一行默认给一个从整点开始的窗口，用户只改时间即可。
  const start = index * 60
  return { id: windowId(), start: formatClockMinutes(start), end: formatClockMinutes(start + 60) }
}

/** 闲时价按忙时五折（DeepSeek 官方口径），只作用于当前编辑的币种。 */
export function applyHalfOffPeak(draft: PricingDraft): PricingDraft {
  const half = (value: string): string => {
    const num = Number(value)
    if (!value.trim() || !Number.isFinite(num)) return ''
    return String(Math.round((num / 2) * 1_000_000) / 1_000_000)
  }
  const tier = draft.rates[draft.currency]
  return {
    ...draft,
    rates: {
      ...draft.rates,
      [draft.currency]: {
        peak: tier.peak,
        offPeak: { input: half(tier.peak.input), cachedInput: half(tier.peak.cachedInput), output: half(tier.peak.output) },
      },
    },
  }
}

function parseRate(value: string): number | undefined {
  if (!value.trim()) return undefined
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return undefined
  return num
}

function parseRateSet(rate: PricingRateDraft): { input: number; cachedInput: number; output: number } | undefined {
  const input = parseRate(rate.input)
  const cachedInput = parseRate(rate.cachedInput)
  const output = parseRate(rate.output)
  if (input === undefined && cachedInput === undefined && output === undefined) return undefined
  return { input: input ?? 0, cachedInput: cachedInput ?? 0, output: output ?? 0 }
}

function parseWindows(windows: PricingDraft['peakWindows']): LocalAgentPricingWindow[] {
  const out: LocalAgentPricingWindow[] = []
  for (const window of windows) {
    const start = parseClockMinutes(window.start)
    const end = parseClockMinutes(window.end)
    if (start === null || end === null) continue
    const startMinute = Math.min(1439, start)
    const endMinute = Math.min(1440, end)
    if (startMinute === endMinute) continue
    if (out.some((item) => item.startMinute === startMinute && item.endMinute === endMinute)) continue
    out.push({ startMinute, endMinute })
  }
  return out
}

/**
 * 草稿 → 配置。某个币种的忙时三档全空 = 那套价不保存；
 * 两个币种都空 = 这个模型不计费。闲时只填了一部分时，其余档位沿用忙时价。
 */
export function pricingFromDraft(draft: PricingDraft): LocalAgentModelPricing | undefined {
  const rates: LocalAgentModelPricing['rates'] = {}
  for (const currency of ['USD', 'CNY'] as LocalAgentPricingCurrency[]) {
    const tier = draft.rates[currency]
    const peak = parseRateSet(tier.peak)
    if (!peak) continue
    const offPeak = parseRateSet(tier.offPeak)
    rates[currency] = { peak, offPeak: offPeak ? { input: offPeak.input, cachedInput: offPeak.cachedInput, output: offPeak.output } : undefined }
  }
  if (!rates.USD && !rates.CNY) return undefined
  return {
    rates,
    peakWindows: parseWindows(draft.peakWindows),
    timeZone: draft.timeZone,
    weekdaysOnly: draft.weekdaysOnly,
  }
}

/** 当前编辑的这套价是否已经填了忙时价（界面上据此提示「这套价还没填」）。 */
export function draftCurrencyPriced(draft: PricingDraft, currency: LocalAgentPricingCurrency = draft.currency): boolean {
  return Boolean(parseRateSet(draft.rates[currency].peak))
}
