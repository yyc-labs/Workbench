import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const {
  addLocalAgentCost,
  computeLocalAgentUsageCost,
  EMPTY_LOCAL_AGENT_COST_SUM,
  findLocalAgentPricingPreset,
  formatClockMinutes,
  formatLocalAgentCost,
  localAgentPricingCurrencyForLocale,
  LOCAL_AGENT_PRICING_PRESETS,
  normalizeLocalAgentModelPricing,
  parseClockMinutes,
  resolveLocalAgentPricingPhase,
  resolveLocalAgentTokenRate,
} = loadTsModule('src/core/shared/localAgent/pricing.ts')

const USD_PEAK = { input: 0.3, cachedInput: 0.006, output: 1.2 }
const USD_OFF_PEAK = { input: 0.15, cachedInput: 0.003, output: 0.6 }
const CNY_PEAK = { input: 2, cachedInput: 0.04, output: 8 }
const CNY_OFF_PEAK = { input: 1, cachedInput: 0.02, output: 4 }

function utcPricing(overrides = {}) {
  return {
    rates: {
      USD: { peak: { ...USD_PEAK }, offPeak: { ...USD_OFF_PEAK } },
      CNY: { peak: { ...CNY_PEAK }, offPeak: { ...CNY_OFF_PEAK } },
    },
    peakWindows: [
      { startMinute: 60, endMinute: 240 },
      { startMinute: 360, endMinute: 600 },
    ],
    timeZone: 'utc',
    weekdaysOnly: true,
    ...overrides,
  }
}

/** 2026-01-05 是周一；用它做「同一天的几点」构造器，避免测试依赖本机时区。 */
function utcMondayAt(hour, minute = 0, dayOffset = 0) {
  return Date.UTC(2026, 0, 5 + dayOffset, hour, minute, 0, 0)
}

test('normalizeLocalAgentModelPricing keeps both currencies and drops junk', () => {
  assert.equal(normalizeLocalAgentModelPricing(undefined), undefined)
  assert.equal(normalizeLocalAgentModelPricing({ peakWindows: [] }), undefined)

  const pricing = normalizeLocalAgentModelPricing({
    rates: {
      CNY: { peak: { input: 2, cachedInput: 0.04, output: 8 }, offPeak: { input: 1, cachedInput: 0.02, output: 4 } },
      USD: { peak: { input: 0.3 } },
      EUR: { peak: { input: 9 } },
    },
    peakWindows: [
      { startMinute: 30, endMinute: 510 },
      { startMinute: 900, endMinute: 900 },
      { startMinute: 'x', endMinute: 10 },
    ],
    timeZone: 'local',
    weekdaysOnly: true,
  })
  assert.deepEqual(pricing.rates.CNY, { peak: { input: 2, cachedInput: 0.04, output: 8 }, offPeak: { input: 1, cachedInput: 0.02, output: 4 } })
  assert.deepEqual(pricing.rates.USD, { peak: { input: 0.3, cachedInput: 0, output: 0 }, offPeak: undefined })
  assert.equal('EUR' in pricing.rates, false)
  assert.equal(pricing.timeZone, 'local')
  assert.equal(pricing.weekdaysOnly, true)
  // 起止相同的窗口没有意义，直接丢掉。
  assert.deepEqual(pricing.peakWindows, [{ startMinute: 30, endMinute: 510 }])
})

test('normalizeLocalAgentModelPricing migrates the legacy single-currency shape', () => {
  const pricing = normalizeLocalAgentModelPricing({ currency: 'CNY', peak: { input: 2, cachedInput: 0.04, output: 8 }, offPeak: { input: 1, cachedInput: 0.02, output: 4 } })
  assert.deepEqual(Object.keys(pricing.rates), ['CNY'])
  assert.deepEqual(pricing.rates.CNY.peak, { input: 2, cachedInput: 0.04, output: 8 })
  assert.equal(pricing.timeZone, 'utc')
  assert.equal(pricing.weekdaysOnly, false)
})

test('resolveLocalAgentPricingPhase follows UTC windows, weekends and off-peak gaps', () => {
  const pricing = utcPricing()
  assert.equal(resolveLocalAgentPricingPhase(pricing, utcMondayAt(2)), 'peak')
  assert.equal(resolveLocalAgentPricingPhase(pricing, utcMondayAt(3, 59)), 'peak')
  assert.equal(resolveLocalAgentPricingPhase(pricing, utcMondayAt(4)), 'off-peak')
  assert.equal(resolveLocalAgentPricingPhase(pricing, utcMondayAt(8)), 'peak')
  assert.equal(resolveLocalAgentPricingPhase(pricing, utcMondayAt(12)), 'off-peak')
  // 周六 02:00 本来在忙时窗口里，weekdaysOnly 会把它整段降成闲时。
  assert.equal(resolveLocalAgentPricingPhase(pricing, utcMondayAt(2, 0, 5)), 'off-peak')
  assert.equal(resolveLocalAgentPricingPhase(utcPricing({ weekdaysOnly: false }), utcMondayAt(2, 0, 5)), 'peak')
})

test('resolveLocalAgentPricingPhase handles windows crossing midnight and missing off-peak prices', () => {
  const crossing = utcPricing({ peakWindows: [{ startMinute: 22 * 60, endMinute: 2 * 60 }] })
  assert.equal(resolveLocalAgentPricingPhase(crossing, utcMondayAt(23)), 'peak')
  assert.equal(resolveLocalAgentPricingPhase(crossing, utcMondayAt(1)), 'peak')
  assert.equal(resolveLocalAgentPricingPhase(crossing, utcMondayAt(3)), 'off-peak')
  assert.equal(resolveLocalAgentPricingPhase(crossing, utcMondayAt(21)), 'off-peak')

  // 没有任何币种配闲时价、或没有忙时窗口：任何时刻都按忙时算。
  const flat = utcPricing({ rates: { CNY: { peak: { ...CNY_PEAK } } } })
  assert.equal(resolveLocalAgentPricingPhase(flat, utcMondayAt(12)), 'peak')
  assert.equal(resolveLocalAgentPricingPhase(utcPricing({ peakWindows: [] }), utcMondayAt(12)), 'peak')
})

test('computeLocalAgentUsageCost prices in the requested currency and splits cache hits', () => {
  const pricing = utcPricing()
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 }

  const usdPeak = computeLocalAgentUsageCost(usage, pricing, utcMondayAt(2), 'USD')
  // 0.6M×0.3 + 0.4M×0.006 + 0.1M×1.2
  assert.equal(Number(usdPeak.amount.toFixed(6)), 0.3024)
  assert.equal(usdPeak.offPeakAmount, 0)
  assert.equal(Number(usdPeak.peakAmount.toFixed(6)), 0.3024)

  // 人民币口径走另一套价，不做汇率换算（0.6M×2 + 0.4M×0.04 + 0.1M×8）。
  const cnyPeak = computeLocalAgentUsageCost(usage, pricing, utcMondayAt(2), 'CNY')
  assert.equal(Number(cnyPeak.amount.toFixed(6)), 2.016)
  const cnyOffPeak = computeLocalAgentUsageCost(usage, pricing, utcMondayAt(12), 'CNY')
  assert.equal(Number(cnyOffPeak.amount.toFixed(6)), 1.008)

  // 只配了美元价的模型，在中文界面上不显示金额（返回 null），绝不按 0 元记。
  const usdOnly = utcPricing({ rates: { USD: { peak: { ...USD_PEAK }, offPeak: { ...USD_OFF_PEAK } } } })
  assert.equal(computeLocalAgentUsageCost(usage, usdOnly, utcMondayAt(2), 'CNY'), null)

  // 缓存 token 超过输入总量时按输入总量封顶，不会出现负数金额。
  const clamped = computeLocalAgentUsageCost({ inputTokens: 10, cachedInputTokens: 999, outputTokens: 0 }, pricing, utcMondayAt(2), 'USD')
  assert.ok(Math.abs(clamped.amount - 6e-8) < 1e-12, `clamped amount ${clamped.amount}`)
  assert.deepEqual(resolveLocalAgentTokenRate(pricing, utcMondayAt(2), 'USD'), USD_PEAK)
  assert.equal(resolveLocalAgentTokenRate(usdOnly, utcMondayAt(2), 'CNY'), null)
})

test('cost sums add up and format with the right symbol', () => {
  const pricing = utcPricing()
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }
  let total = EMPTY_LOCAL_AGENT_COST_SUM
  total = addLocalAgentCost(total, computeLocalAgentUsageCost(usage, pricing, utcMondayAt(2), 'CNY'))
  total = addLocalAgentCost(total, computeLocalAgentUsageCost(usage, pricing, utcMondayAt(12), 'CNY'))
  assert.equal(Number(total.amount.toFixed(4)), 3)
  assert.equal(Number(total.peakAmount.toFixed(4)), 2)
  assert.equal(Number(total.offPeakAmount.toFixed(4)), 1)
  assert.equal(formatLocalAgentCost(total.amount, 'CNY'), '¥3.000')
  assert.equal(formatLocalAgentCost(0.001234, 'USD'), '$0.0012')
  assert.equal(formatLocalAgentCost(1234.5678, 'CNY'), '¥1234.57')
})

test('deepseek presets carry the official USD and CNY numbers', () => {
  const flash = findLocalAgentPricingPreset('deepseek-flash')
  assert.equal(flash.id, 'deepseek-flash')
  assert.deepEqual(flash.pricing.rates.USD, { peak: { input: 0.3, cachedInput: 0.006, output: 1.2 }, offPeak: { input: 0.15, cachedInput: 0.003, output: 0.6 } })
  assert.deepEqual(flash.pricing.rates.CNY, { peak: { input: 2, cachedInput: 0.04, output: 8 }, offPeak: { input: 1, cachedInput: 0.02, output: 4 } })
  assert.deepEqual(flash.pricing.peakWindows, [
    { startMinute: 60, endMinute: 240 },
    { startMinute: 360, endMinute: 600 },
  ])
  assert.equal(flash.pricing.timeZone, 'utc')
  assert.equal(flash.pricing.weekdaysOnly, true)

  const pro = findLocalAgentPricingPreset('deepseek-v4-pro')
  assert.equal(pro.id, 'deepseek-v4-pro')
  assert.deepEqual(pro.pricing.rates.USD.peak, { input: 1.32, cachedInput: 0.044, output: 3.96 })
  assert.deepEqual(pro.pricing.rates.CNY.peak, { input: 9, cachedInput: 0.3, output: 27 })
  assert.deepEqual(pro.pricing.rates.CNY.offPeak, { input: 4.5, cachedInput: 0.15, output: 13.5 })
  // 认不出来的模型名退回 Flash 价，不让用户面对一个空单价。
  assert.equal(findLocalAgentPricingPreset('some-other-model').id, LOCAL_AGENT_PRICING_PRESETS[0].id)
})

test('display currency follows the UI locale', () => {
  assert.equal(localAgentPricingCurrencyForLocale('zh-CN'), 'CNY')
  assert.equal(localAgentPricingCurrencyForLocale('zh'), 'CNY')
  assert.equal(localAgentPricingCurrencyForLocale('en-US'), 'USD')
  assert.equal(localAgentPricingCurrencyForLocale(undefined), 'USD')
})

test('clock helpers round-trip and reject malformed input', () => {
  assert.equal(parseClockMinutes('01:30'), 90)
  assert.equal(parseClockMinutes('1：30'), 90)
  assert.equal(parseClockMinutes('24:00'), 1440)
  assert.equal(parseClockMinutes('25:00'), null)
  assert.equal(parseClockMinutes('01:75'), null)
  assert.equal(parseClockMinutes(''), null)
  assert.equal(formatClockMinutes(90), '01:30')
  assert.equal(formatClockMinutes(1440), '24:00')
})
