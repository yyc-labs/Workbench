import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { listThreadSummaries } = loadTsModule('src/core/electron/main/remote-gateway/agent-threads.ts')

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

function run(overrides = {}) {
  return {
    id: 'run-1',
    threadId: 'thread-1',
    projectId: 'p1',
    projectPath: '',
    title: '会话',
    status: 'success',
    modelId: 'm1',
    modelName: 'model',
    model: 'model',
    step: 1,
    startedAt: PEAK_AT,
    endedAt: PEAK_AT + 1000,
    error: null,
    changeCount: 0,
    commandCount: 0,
    ...overrides,
  }
}

function usageOf(inputTokens, outputTokens = 0, cachedInputTokens = 0) {
  return { inputTokens, outputTokens, cachedInputTokens, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 1 }
}

const service = (runs) => ({ listRuns: async () => runs, listArchivedThreads: async () => [] })
const config = { models: [{ id: 'm1', pricing: PRICING }] }

test('thread summaries carry the estimated spend in both currencies', async () => {
  const threads = await listThreadSummaries(service([run({ id: 'a', startedAt: PEAK_AT, usage: usageOf(1_000_000) }), run({ id: 'b', startedAt: OFF_PEAK_AT, usage: usageOf(1_000_000) })]), undefined, config)
  assert.equal(threads.length, 1)
  // 忙时 2 元 + 闲时 1 元；美元那套 0.3 + 0.15。
  assert.deepEqual(threads[0].spend, { CNY: 3, USD: 0.45 })
})

test('spend rounds to four decimals so the frame stays small', async () => {
  const threads = await listThreadSummaries(service([run({ usage: usageOf(33_333) })]), undefined, config)
  // 33333 × 2 元 / 1M = 0.066666 → 0.0667
  assert.equal(threads[0].spend.CNY, 0.0667)
})

test('threads are listed without spend when no prices are configured', async () => {
  const noConfig = await listThreadSummaries(service([run({ usage: usageOf(1_000_000) })]), undefined, undefined)
  assert.equal(noConfig.length, 1)
  assert.equal('spend' in noConfig[0], false)

  // 模型没配单价：目录照常下发，只是没有金额字段。
  const unpriced = await listThreadSummaries(service([run({ modelId: 'unknown', usage: usageOf(1_000_000) })]), undefined, config)
  assert.equal('spend' in unpriced[0], false)
})

test('archived flag and pending approval count still ride along with spend', async () => {
  const threads = await listThreadSummaries(service([run({ usage: usageOf(1_000_000), pendingApproval: { id: 'ap-1' } })]), undefined, config)
  assert.equal(threads[0].pendingApprovalCount, 1)
  assert.equal(threads[0].archivedAt, null)
  assert.equal(threads[0].spend.CNY, 2)
})
