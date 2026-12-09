/**
 * 本地 Agent 的花费估算：单价 + 峰谷时段都挂在「模型配置」上，历史用量按当时的时段折算成金额。
 *
 * 口径来自 DeepSeek 官方定价页：每 1M tokens 两档价（忙时/闲时，闲时=忙时五折），
 * 忙时时段按 UTC 01:00-04:00、06:00-10:00，仅工作日（北京时间 09:00-12:00、14:00-18:00）。
 * 官方中英文页面各报一种币种，所以每套单价按币种分开存；显示时按界面语言挑一套，不做汇率换算。
 *
 * 这里只做「估算」：不做法定节假日日历，也不含搜索/文件解析等按次计费项，界面上要如实标注。
 */

export type LocalAgentPricingCurrency = 'USD' | 'CNY'

const PRICING_CURRENCIES: readonly LocalAgentPricingCurrency[] = ['USD', 'CNY']

export function isLocalAgentPricingCurrency(value: unknown): value is LocalAgentPricingCurrency {
  return typeof value === 'string' && (PRICING_CURRENCIES as readonly string[]).includes(value)
}

/**
 * 界面语言 → 显示币种：中文界面用人民币价（DeepSeek 中文定价页口径），其余用美元价。
 * 只是「看哪一套价」，不涉及汇率换算。
 */
export function localAgentPricingCurrencyForLocale(locale: string | undefined): LocalAgentPricingCurrency {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? 'CNY' : 'USD'
}

/** 单价：按 1M tokens 计价（与官方定价页同口径），界面上不必再做单位换算。 */
export interface LocalAgentTokenRate {
  /** 输入（未命中缓存）。 */
  input: number
  /** 输入（命中缓存）。 */
  cachedInput: number
  /** 输出（含推理）。 */
  output: number
}

/**
 * 忙时时段：一天内的分钟数，支持跨零点（startMinute > endMinute）。
 * 时段之外、以及周末（weekdaysOnly）、没有闲时价的情况，一律按闲时/忙时规则回落。
 */
export interface LocalAgentPricingWindow {
  /** 起（含），0..1439。 */
  startMinute: number
  /** 止（不含），1..1440。 */
  endMinute: number
}

/** 一种币种下的两档价。 */
export interface LocalAgentPricingTier {
  /** 忙时单价。 */
  peak: LocalAgentTokenRate
  /** 闲时单价；缺省表示这个币种没有闲时价（全时段按忙时算）。 */
  offPeak?: LocalAgentTokenRate
}

export interface LocalAgentModelPricing {
  /** 各币种单价：官方价同时给 $ 与 ¥ 两套，只填一套也能用。 */
  rates: Partial<Record<LocalAgentPricingCurrency, LocalAgentPricingTier>>
  /** 忙时时段；为空表示全时段忙时。 */
  peakWindows: LocalAgentPricingWindow[]
  /** 时段基准：utc=按 UTC 解释窗口（官方口径）；local=按本机时区。 */
  timeZone: 'utc' | 'local'
  /** 只把周一至周五算忙时（周末全闲时）；法定节假日不做日历判断。 */
  weekdaysOnly: boolean
}

export const MAX_LOCAL_AGENT_PRICING_WINDOWS = 8
export const MAX_LOCAL_AGENT_TOKEN_RATE = 10_000

export type LocalAgentPricingPhase = 'peak' | 'off-peak'

/** 一笔（或累计）花费：金额永远属于单一币种，不同币种之间不混算。 */
export interface LocalAgentCostSum {
  amount: number
  peakAmount: number
  offPeakAmount: number
}

export interface LocalAgentUsageLike {
  inputTokens: number
  outputTokens: number
  /** 命中缓存的输入 token（已包含在 inputTokens 里，按缓存单价单独算）。 */
  cachedInputTokens?: number
}

function clampRate(value: unknown): number | undefined {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return undefined
  return Math.min(MAX_LOCAL_AGENT_TOKEN_RATE, num)
}

function normalizeRate(value: unknown): LocalAgentTokenRate | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const input = clampRate(record.input)
  const cachedInput = clampRate(record.cachedInput)
  const output = clampRate(record.output)
  if (input === undefined && cachedInput === undefined && output === undefined) return undefined
  return { input: input ?? 0, cachedInput: cachedInput ?? 0, output: output ?? 0 }
}

function normalizeTier(value: unknown): LocalAgentPricingTier | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const peak = normalizeRate(record.peak)
  if (!peak) return undefined
  return { peak, offPeak: normalizeRate(record.offPeak) }
}

export function normalizeLocalAgentPricingWindow(value: unknown): LocalAgentPricingWindow | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const start = Number(record.startMinute)
  const end = Number(record.endMinute)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const startMinute = Math.min(1439, Math.max(0, Math.trunc(start)))
  const endMinute = Math.min(1440, Math.max(1, Math.trunc(end)))
  if (startMinute === endMinute) return null
  return { startMinute, endMinute }
}

/**
 * 未知值一律丢弃（缺省表示「不计费」），避免配置写错却静默按 0 元算账。
 * 兼容旧版单币种结构 `{ currency, peak, offPeak }`：迁移成 `rates[currency]`。
 */
export function normalizeLocalAgentModelPricing(value: unknown): LocalAgentModelPricing | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const rates: Partial<Record<LocalAgentPricingCurrency, LocalAgentPricingTier>> = {}
  if (record.rates && typeof record.rates === 'object') {
    const rawRates = record.rates as Record<string, unknown>
    for (const currency of PRICING_CURRENCIES) {
      const tier = normalizeTier(rawRates[currency])
      if (tier) rates[currency] = tier
    }
  }
  // 旧配置只有一套价 + 一个 currency 字段：按那个币种迁移进来。
  const legacyTier = normalizeTier(record)
  if (legacyTier) {
    const legacyCurrency = isLocalAgentPricingCurrency(record.currency) ? record.currency : 'USD'
    if (!rates[legacyCurrency]) rates[legacyCurrency] = legacyTier
  }
  if (!rates.USD && !rates.CNY) return undefined
  const windows: LocalAgentPricingWindow[] = []
  if (Array.isArray(record.peakWindows)) {
    for (const entry of record.peakWindows) {
      const window = normalizeLocalAgentPricingWindow(entry)
      if (!window) continue
      windows.push(window)
      if (windows.length >= MAX_LOCAL_AGENT_PRICING_WINDOWS) break
    }
  }
  return {
    rates,
    peakWindows: windows,
    timeZone: record.timeZone === 'local' ? 'local' : 'utc',
    weekdaysOnly: record.weekdaysOnly === true,
  }
}

export function cloneLocalAgentModelPricing(pricing: LocalAgentModelPricing): LocalAgentModelPricing {
  const rates: Partial<Record<LocalAgentPricingCurrency, LocalAgentPricingTier>> = {}
  for (const currency of PRICING_CURRENCIES) {
    const tier = pricing.rates[currency]
    if (tier) rates[currency] = { peak: { ...tier.peak }, offPeak: tier.offPeak ? { ...tier.offPeak } : undefined }
  }
  return {
    rates,
    peakWindows: pricing.peakWindows.map((window) => ({ ...window })),
    timeZone: pricing.timeZone,
    weekdaysOnly: pricing.weekdaysOnly,
  }
}

/** 该模型是否配了某种币种的价：没配的币种在界面上不显示金额（也不瞎换算）。 */
export function hasLocalAgentPricingRate(pricing: LocalAgentModelPricing | undefined, currency: LocalAgentPricingCurrency): boolean {
  return Boolean(pricing?.rates[currency])
}

/** 该模型实际配了哪些币种：按语言选的币种没填时，可以回退到另一套。 */
export function listLocalAgentPricingCurrencies(pricing: LocalAgentModelPricing | undefined): LocalAgentPricingCurrency[] {
  if (!pricing) return []
  return PRICING_CURRENCIES.filter((currency) => Boolean(pricing.rates[currency]))
}

/** 0..1439 分钟 ↔ "HH:MM"：配置与展示共用同一套解析，避免时区换算时口径跑偏。 */
export function parseClockMinutes(value: string): number | null {
  const match = /^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*$/.exec(value)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null
  if (hours === 24 && minutes === 0) return 1440
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return hours * 60 + minutes
}

export function formatClockMinutes(minutes: number): string {
  const safe = Math.min(1440, Math.max(0, Math.trunc(minutes)))
  const hours = Math.floor(safe / 60)
  const mins = safe % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

/**
 * 某个时刻落在哪个时段：只看「是不是在忙时窗口里」。
 * 没有任何闲时价时永远返回忙时；没有窗口时表示全天忙时。
 */
export function resolveLocalAgentPricingPhase(pricing: LocalAgentModelPricing, at: number): LocalAgentPricingPhase {
  if (!hasAnyOffPeakRate(pricing)) return 'peak'
  if (pricing.peakWindows.length === 0) return 'peak'
  const date = new Date(Number.isFinite(at) ? at : Date.now())
  const weekday = pricing.timeZone === 'utc' ? date.getUTCDay() : date.getDay()
  const minutes = pricing.timeZone === 'utc' ? date.getUTCHours() * 60 + date.getUTCMinutes() : date.getHours() * 60 + date.getMinutes()
  if (pricing.weekdaysOnly && (weekday === 0 || weekday === 6)) return 'off-peak'
  const inPeak = pricing.peakWindows.some((window) => (window.startMinute < window.endMinute ? minutes >= window.startMinute && minutes < window.endMinute : minutes >= window.startMinute || minutes < window.endMinute))
  return inPeak ? 'peak' : 'off-peak'
}

function hasAnyOffPeakRate(pricing: LocalAgentModelPricing): boolean {
  return Boolean(pricing.rates.USD?.offPeak || pricing.rates.CNY?.offPeak)
}

/** 该时刻、该币种生效的单价；这个币种没配价时返回 null。 */
export function resolveLocalAgentTokenRate(pricing: LocalAgentModelPricing, at: number, currency: LocalAgentPricingCurrency): LocalAgentTokenRate | null {
  const tier = pricing.rates[currency]
  if (!tier) return null
  return resolveLocalAgentPricingPhase(pricing, at) === 'off-peak' ? (tier.offPeak ?? tier.peak) : tier.peak
}

/** 单次调用的金额：缓存命中部分按缓存价，其余输入按输入价，输出按输出价。 */
export function computeLocalAgentUsageCost(usage: LocalAgentUsageLike, pricing: LocalAgentModelPricing, at: number, currency: LocalAgentPricingCurrency): LocalAgentCostSum | null {
  const rate = resolveLocalAgentTokenRate(pricing, at, currency)
  if (!rate) return null
  const inputTokens = Math.max(0, usage.inputTokens)
  const cachedTokens = Math.min(inputTokens, Math.max(0, usage.cachedInputTokens ?? 0))
  const freshTokens = inputTokens - cachedTokens
  const outputTokens = Math.max(0, usage.outputTokens)
  const amount = (freshTokens * rate.input + cachedTokens * rate.cachedInput + outputTokens * rate.output) / 1_000_000
  const phase = resolveLocalAgentPricingPhase(pricing, at)
  return { amount, peakAmount: phase === 'peak' ? amount : 0, offPeakAmount: phase === 'off-peak' ? amount : 0 }
}

export const EMPTY_LOCAL_AGENT_COST_SUM: LocalAgentCostSum = { amount: 0, peakAmount: 0, offPeakAmount: 0 }

export function addLocalAgentCost(total: LocalAgentCostSum, sum: LocalAgentCostSum): LocalAgentCostSum {
  return {
    amount: total.amount + sum.amount,
    peakAmount: total.peakAmount + sum.peakAmount,
    offPeakAmount: total.offPeakAmount + sum.offPeakAmount,
  }
}

export function localAgentCostCurrencySymbol(currency: LocalAgentPricingCurrency): string {
  return currency === 'CNY' ? '¥' : '$'
}

/** 金额很小（单次调用常在分位以下），固定给到能看出差别的小数位。 */
export function formatLocalAgentCost(amount: number, currency: LocalAgentPricingCurrency): string {
  const symbol = localAgentCostCurrencySymbol(currency)
  const abs = Math.abs(amount)
  const digits = abs >= 100 ? 2 : abs >= 1 ? 3 : 4
  return `${symbol}${amount.toFixed(digits)}`
}

/**
 * 官方价预设：中英文定价页各报一种币种，这里两套都收，显示时按界面语言挑。
 * 忙时 01:00-04:00、06:00-10:00 UTC（北京时间 09:00-12:00、14:00-18:00），周一到周五；
 * 其余时间（含周末与节假日）闲时，闲时价=忙时五折。
 */
export interface LocalAgentPricingPreset {
  id: string
  label: string
  /** 匹配模型名用的正则；命中的预设作为「一键填官方价」的默认项。 */
  modelPattern: RegExp
  pricing: LocalAgentModelPricing
}

export const DEEPSEEK_PRICING_SOURCE_URL = 'https://api-docs.deepseek.com/quick_start/pricing'
export const DEEPSEEK_PRICING_SOURCE_URL_CN = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'

const DEEPSEEK_PEAK_WINDOWS: LocalAgentPricingWindow[] = [
  { startMinute: 1 * 60, endMinute: 4 * 60 },
  { startMinute: 6 * 60, endMinute: 10 * 60 },
]

function deepseekPeakWindows(): LocalAgentPricingWindow[] {
  return DEEPSEEK_PEAK_WINDOWS.map((window) => ({ ...window }))
}

export const LOCAL_AGENT_PRICING_PRESETS: readonly LocalAgentPricingPreset[] = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    modelPattern: /flash|chat|reasoner/i,
    pricing: {
      rates: {
        // 官方英文页（美元）：忙时 $0.3 / $0.006 / $1.2，闲时五折。
        USD: { peak: { input: 0.3, cachedInput: 0.006, output: 1.2 }, offPeak: { input: 0.15, cachedInput: 0.003, output: 0.6 } },
        // 官方中文页（人民币）：忙时 2 元 / 0.04 元 / 8 元，闲时五折。
        CNY: { peak: { input: 2, cachedInput: 0.04, output: 8 }, offPeak: { input: 1, cachedInput: 0.02, output: 4 } },
      },
      peakWindows: deepseekPeakWindows(),
      timeZone: 'utc',
      weekdaysOnly: true,
    },
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    modelPattern: /pro/i,
    pricing: {
      rates: {
        USD: { peak: { input: 1.32, cachedInput: 0.044, output: 3.96 }, offPeak: { input: 0.66, cachedInput: 0.022, output: 1.98 } },
        CNY: { peak: { input: 9, cachedInput: 0.3, output: 27 }, offPeak: { input: 4.5, cachedInput: 0.15, output: 13.5 } },
      },
      peakWindows: deepseekPeakWindows(),
      timeZone: 'utc',
      weekdaysOnly: true,
    },
  },
]

/** 按模型名挑一个最贴近的官方价预设；认不出来时退回第一个（Flash 价）。 */
export function findLocalAgentPricingPreset(modelName: string): LocalAgentPricingPreset {
  const name = modelName.trim()
  if (name) {
    const hit = LOCAL_AGENT_PRICING_PRESETS.find((preset) => preset.modelPattern.test(name))
    if (hit) return hit
  }
  return LOCAL_AGENT_PRICING_PRESETS[0]
}

/**
 * 把窗口按本机时区展示：窗口本身按 pricing.timeZone 解释，
 * 这里用「今天」的日期换算成时钟字符串，方便用户对照自己的作息。
 */
export function formatLocalAgentPricingWindow(window: LocalAgentPricingWindow, pricing: LocalAgentModelPricing, at: number = Date.now()): string {
  if (pricing.timeZone === 'local') return `${formatClockMinutes(window.startMinute)}–${formatClockMinutes(window.endMinute)}`
  const base = new Date(at)
  const dayStart = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate())
  const toLocal = (minuteOfDay: number): string => {
    const date = new Date(dayStart + minuteOfDay * 60_000)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  return `${toLocal(window.startMinute)}–${toLocal(window.endMinute)}`
}
