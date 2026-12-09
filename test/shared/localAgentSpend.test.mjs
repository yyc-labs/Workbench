import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { computeLocalAgentRunsSpend, createLocalAgentPricingResolver, createLocalAgentSpendEstimate, accumulateLocalAgentSpend, formatLocalAgentSpendEstimate, formatLocalAgentSpendPhases } = loadTsModule('src/core/shared/localAgent/spend.ts')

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

function usageOf(inputTokens, outputTokens = 0, cachedInputTokens = 0) {
  return { inputTokens, outputTokens, cachedInputTokens, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 1 }
}

test('runs spend sums every run in the requested currency', () => {
  const resolve = (modelId) => (modelId === 'm1' ? PRICING : undefined)
  const runs = [summary({ id: 'a', startedAt: PEAK_AT, usage: usageOf(1_000_000) }), summary({ id: 'b', startedAt: OFF_PEAK_AT, usage: usageOf(1_000_000) })]

  const cny = computeLocalAgentRunsSpend(runs, resolve, 'CNY')
  assert.equal(cny.currency, 'CNY')
  assert.equal(cny.pricedCalls, 2)
  // 忙时 2 元 + 闲时 1 元。
  assert.equal(Number(cny.amount.toFixed(4)), 3)
  assert.equal(formatLocalAgentSpendEstimate(cny), '¥3.000')
  assert.equal(formatLocalAgentSpendPhases(cny), '¥2.0000 / ¥1.0000')

  const usd = computeLocalAgentRunsSpend(runs, resolve, 'USD')
  assert.equal(Number(usd.amount.toFixed(4)), 0.45)
  assert.equal(formatLocalAgentSpendEstimate(usd), '$0.4500')
})

test('runs without usage or without the currency price are not billed', () => {
  const usdOnly = { ...PRICING, rates: { USD: PRICING.rates.USD } }
  const runs = [summary({ id: 'a', usage: usageOf(1_000_000) }), summary({ id: 'b' })]
  const spend = computeLocalAgentRunsSpend(runs, () => usdOnly, 'CNY')
  assert.equal(spend.pricedCalls, 0)
  assert.equal(spend.amount, 0)
  // 没有用量的轮次连「未计价」都不算，避免把排队中的空轮当成欠账。
  assert.equal(spend.unpricedCalls, 1)
  assert.equal(formatLocalAgentSpendEstimate(spend), '')
})

test('resolver picks prices by model id and ignores unknown models', () => {
  const resolve = createLocalAgentPricingResolver({ models: [{ id: 'm1', pricing: PRICING }] })
  assert.equal(resolve('m1'), PRICING)
  assert.equal(resolve('m2'), undefined)
  assert.equal(createLocalAgentPricingResolver(null)('m1'), undefined)
})

test('accumulate tracks cache hits and unpriced tokens separately', () => {
  let estimate = createLocalAgentSpendEstimate('CNY')
  estimate = accumulateLocalAgentSpend(estimate, { inputTokens: 1_000_000, cachedInputTokens: 500_000, outputTokens: 100_000 }, PRICING, PEAK_AT)
  // 0.5M×2 + 0.5M×0.04 + 0.1M×8
  assert.equal(Number(estimate.amount.toFixed(6)), 1.82)
  assert.equal(estimate.pricedCalls, 1)

  estimate = accumulateLocalAgentSpend(estimate, { inputTokens: 2_000, outputTokens: 500 }, undefined, PEAK_AT)
  assert.equal(estimate.pricedCalls, 1)
  assert.equal(estimate.unpricedCalls, 1)
  assert.equal(estimate.unpricedInputTokens, 2_000)
  assert.equal(estimate.unpricedOutputTokens, 500)
})
