import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { computeRunSpend, computeRunsSpend, computeThreadSpend, createLocalAgentPricingResolver, formatSpendEstimate, formatSpendPhases } = loadTsModule('src/core/renderer/pages/agent/agent.spend.ts')
const { applyHalfOffPeak, applyPricingPreset, buildPricingWindow, createPricingDraft, draftCurrencyPriced, pricingFromDraft } = loadTsModule('src/core/renderer/pages/settings/localAgentPricing.ts')
const { LOCAL_AGENT_PRICING_PRESETS } = loadTsModule('src/core/shared/localAgent/pricing.ts')

const PRICING = {
  rates: {
    USD: { peak: { input: 0.3, cachedInput: 0.006, output: 1.2 }, offPeak: { input: 0.15, cachedInput: 0.003, output: 0.6 } },
    CNY: { peak: { input: 2, cachedInput: 0.04, output: 8 }, offPeak: { input: 1, cachedInput: 0.02, output: 4 } },
  },
  peakWindows: [
    { startMinute: 60, endMinute: 240 },
    { startMinute: 360, endMinute: 600 },
  ],
  timeZone: 'utc',
  weekdaysOnly: true,
}

/** 2026-01-05 是周一：02:00 UTC 忙时，12:00 UTC 闲时。 */
const PEAK_AT = Date.UTC(2026, 0, 5, 2, 0, 0)
const OFF_PEAK_AT = Date.UTC(2026, 0, 5, 12, 0, 0)

function summary(overrides = {}) {
  return {
    id: 'run-1',
    projectId: 'p1',
    projectPath: '',
    title: 'run',
    status: 'success',
    modelId: 'm1',
    modelName: 'model',
    model: 'model',
    step: 1,
    startedAt: PEAK_AT,
    endedAt: null,
    error: null,
    changeCount: 0,
    commandCount: 0,
    ...overrides,
  }
}

function detail(journal = [], overrides = {}) {
  return { summary: summary(overrides), messages: [], changes: [], journal }
}

const resolve = (modelId) => (modelId === 'm1' ? PRICING : undefined)

test('computeRunSpend prices each call at the moment it happened', () => {
  const spend = computeRunSpend(
    detail([
      { seq: 1, ts: PEAK_AT, type: 'model.response', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      { seq: 2, ts: OFF_PEAK_AT, type: 'model.response', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      // depth=1 的子代理用量已含它派生的层；depth=2 再算一次就重复了。
      { seq: 3, ts: PEAK_AT, type: 'subagent.finish', depth: 1, usage: { inputTokens: 1_000_000, outputTokens: 0 } },
      { seq: 4, ts: PEAK_AT, type: 'subagent.finish', depth: 2, usage: { inputTokens: 1_000_000, outputTokens: 0 } },
    ]),
    resolve,
    'USD',
  )
  assert.equal(spend.currency, 'USD')
  assert.equal(spend.pricedCalls, 3)
  assert.equal(spend.unpricedCalls, 0)
  assert.equal(Number(spend.amount.toFixed(4)), 0.75)
  assert.equal(Number(spend.peakAmount.toFixed(4)), 0.6)
  assert.equal(Number(spend.offPeakAmount.toFixed(4)), 0.15)
})

test('the same usage is billed in CNY when the UI is Chinese', () => {
  const spend = computeRunSpend(detail([{ seq: 1, ts: PEAK_AT, type: 'model.response', usage: { inputTokens: 1_000_000, outputTokens: 0 } }]), resolve, 'CNY')
  assert.equal(spend.currency, 'CNY')
  // 1M 输入未命中：忙时 2 元 / 1M。
  assert.equal(Number(spend.amount.toFixed(4)), 2)
  assert.equal(formatSpendEstimate(spend), '¥2.000')
})

test('computeRunSpend falls back to the run summary when the journal has no usage', () => {
  const spend = computeRunSpend(detail([], { usage: { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 2 } }), resolve, 'USD')
  assert.equal(spend.pricedCalls, 1)
  // 摘要只记了启动时刻：整轮按 02:00 UTC 的忙时价折算。
  assert.equal(Number(spend.amount.toFixed(4)), 0.3)
})

test('models without the display currency are counted but never billed at zero', () => {
  const usdOnly = { ...PRICING, rates: { USD: PRICING.rates.USD } }
  const spend = computeRunSpend(detail([{ seq: 1, ts: PEAK_AT, type: 'model.response', usage: { inputTokens: 5_000, outputTokens: 1_000 } }]), () => usdOnly, 'CNY')
  assert.equal(spend.currency, 'CNY')
  assert.equal(spend.pricedCalls, 0)
  assert.equal(spend.amount, 0)
  assert.equal(spend.unpricedCalls, 1)
  assert.equal(spend.unpricedInputTokens, 5_000)
  assert.equal(spend.unpricedOutputTokens, 1_000)
  assert.equal(formatSpendEstimate(spend), '')
})

test('thread and all-run totals add up and format in one currency', () => {
  const turns = [detail([{ seq: 1, ts: PEAK_AT, type: 'model.response', usage: { inputTokens: 1_000_000, outputTokens: 0 } }], { id: 'run-1' }), detail([{ seq: 1, ts: OFF_PEAK_AT, type: 'model.response', usage: { inputTokens: 1_000_000, outputTokens: 0 } }], { id: 'run-2' })]
  const thread = computeThreadSpend(turns, resolve, 'USD')
  assert.equal(Number(thread.amount.toFixed(4)), 0.45)
  assert.equal(formatSpendEstimate(thread), '$0.4500')
  assert.equal(formatSpendPhases(thread), '$0.3000 / $0.1500')

  const all = computeRunsSpend(
    [
      summary({ id: 'run-1', startedAt: PEAK_AT, usage: { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 1 } }),
      summary({ id: 'run-2', startedAt: OFF_PEAK_AT, usage: { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 1 } }),
      // 没有用量的历史轮次（排队中/失败）不产生金额。
      summary({ id: 'run-3', startedAt: PEAK_AT }),
    ],
    createLocalAgentPricingResolver({ models: [{ id: 'm1', pricing: PRICING }] }),
    'CNY',
  )
  assert.equal(all.currency, 'CNY')
  assert.equal(Number(all.amount.toFixed(4)), 3)
  assert.equal(all.pricedCalls, 2)
})

test('pricing draft keeps the two currencies apart and round-trips', () => {
  const empty = createPricingDraft(undefined, 'CNY')
  assert.equal(empty.currency, 'CNY')
  assert.equal(pricingFromDraft(empty), undefined)
  assert.equal(draftCurrencyPriced(empty), false)

  const preset = LOCAL_AGENT_PRICING_PRESETS[0]
  const fromPreset = applyPricingPreset(preset, 'CNY')
  assert.equal(fromPreset.currency, 'CNY')
  assert.equal(fromPreset.rates.CNY.peak.input, '2')
  assert.equal(fromPreset.rates.USD.peak.input, '0.3')
  assert.deepEqual(pricingFromDraft(fromPreset), preset.pricing)

  // 只改人民币那套：美元价原样保留。
  const cnyOnlyEdited = { ...fromPreset, rates: { ...fromPreset.rates, CNY: { peak: { input: '3', cachedInput: '', output: '' }, offPeak: { input: '', cachedInput: '', output: '' } } } }
  const parsed = pricingFromDraft(cnyOnlyEdited)
  assert.deepEqual(parsed.rates.CNY, { peak: { input: 3, cachedInput: 0, output: 0 }, offPeak: undefined })
  assert.deepEqual(parsed.rates.USD, preset.pricing.rates.USD)

  // 闲时=五折只作用于当前编辑的币种。
  const half = applyHalfOffPeak(cnyOnlyEdited)
  assert.equal(half.rates.CNY.offPeak.input, '1.5')
  assert.equal(half.rates.USD.offPeak.input, '0.15')

  // 非法时段的处理：坏行丢弃、跨零点保留、重复行去重。
  const windows = {
    ...cnyOnlyEdited,
    peakWindows: [
      { id: 'a', start: '01:00', end: '04:00' },
      { id: 'b', start: '22:00', end: '02:00' },
      { id: 'c', start: 'oops', end: '02:00' },
      { id: 'd', start: '01:00', end: '04:00' },
    ],
  }
  assert.deepEqual(pricingFromDraft(windows).peakWindows, [
    { startMinute: 60, endMinute: 240 },
    { startMinute: 1320, endMinute: 120 },
  ])

  const firstWindow = buildPricingWindow(0)
  assert.equal(firstWindow.start, '00:00')
  assert.equal(firstWindow.end, '01:00')
  assert.equal(buildPricingWindow(1).start, '01:00')
})

const { localAgentMessages } = loadTsModule('src/core/renderer/i18n/messages/localAgent.ts')

/** 计费/消费相关的新文案必须两种语言都有：MessageKey 是 string，漏译不会被类型检查拦住。 */
const PRICING_SPEND_KEYS = [
  'settings.pricingTitle',
  'settings.pricingNote',
  'settings.pricingPresetFill',
  'settings.pricingCurrencyCny',
  'settings.pricingCurrencyUsd',
  'settings.pricingCurrencyHint',
  'settings.pricingTimeZone',
  'settings.pricingTimeZoneUtc',
  'settings.pricingTimeZoneLocal',
  'settings.pricingWeekdaysOnly',
  'settings.pricingWeekdaysOnlyHint',
  'settings.pricingPeak',
  'settings.pricingOffPeak',
  'settings.pricingInput',
  'settings.pricingCachedInput',
  'settings.pricingOutput',
  'settings.pricingHalfOffPeak',
  'settings.pricingPeakWindows',
  'settings.pricingAddWindow',
  'settings.pricingRemoveWindow',
  'settings.pricingNoWindow',
  'settings.pricingWindowStart',
  'settings.pricingWindowEnd',
  'settings.pricingWindowLocal',
  'settings.pricingWindowsHint',
  'settings.priceBadge',
  'settings.priceBadgeFlat',
  'settings.spendTitle',
  'settings.spendNote',
  'settings.spendTotal',
  'settings.spendRuns',
  'settings.spendPricedCalls',
  'settings.spendPricedModels',
  'settings.spendUnpriced',
  'settings.spendEmpty',
  'settings.spendRefresh',
  'spend.session',
  'spend.sessionHint',
  'stats.spend',
  'stats.spendRun',
  'stats.spendThread',
  'stats.spendTotal',
  'stats.spendPhases',
  'stats.spendUnpriced',
  'stats.spendNotConfigured',
  'stats.spendNote',
  'stats.spendLoading',
]

test('pricing and spend messages exist in both locales', () => {
  for (const locale of ['en-US', 'zh-CN']) {
    const tree = localAgentMessages[locale].localAgent
    for (const path of PRICING_SPEND_KEYS) {
      const value = path.split('.').reduce((node, segment) => node?.[segment], tree)
      assert.equal(typeof value, 'string', `${locale} is missing ${path}`)
      assert.ok(value.trim().length > 0, `${locale} has an empty message for ${path}`)
    }
  }
})
