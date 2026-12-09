import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildRunStats, buildThreadUsage, formatCompactCount, formatRunStats } = loadTsModule('src/core/renderer/pages/agent/agent.runStats.ts')

function detail(overrides = {}) {
  return {
    summary: {
      id: 'r1',
      title: '继续修复',
      status: 'success',
      step: 3,
      startedAt: 1_000,
      endedAt: 61_000,
      usage: { inputTokens: 1_000, outputTokens: 200, cachedInputTokens: 500, reasoningTokens: 100, calls: 2 },
      contextTokens: 800,
      sentMessages: 10,
      totalMessages: 12,
      ...overrides.summary,
    },
    journal: overrides.journal ?? [
      { seq: 1, ts: 0, type: 'tool.call', callId: 'c1', name: 'run_command', argsPreview: '{"command":"npm test"}' },
      { seq: 2, ts: 0, type: 'tool.result', callId: 'c1', name: 'run_command', ok: true, durationMs: 92_000 },
      { seq: 3, ts: 0, type: 'tool.call', callId: 'c2', name: 'read_file', argsPreview: '{"path":"a.ts"}' },
      { seq: 4, ts: 0, type: 'tool.result', callId: 'c2', name: 'read_file', ok: true, durationMs: 5 },
      { seq: 5, ts: 0, type: 'model.response', step: 1, durationMs: 7_000 },
      { seq: 6, ts: 0, type: 'context.compress' },
    ],
    messages: [],
    changes: [],
  }
}

test('summarizes model time, tool time, tokens and context from the journal', () => {
  const stats = buildRunStats(detail())
  assert.equal(stats.durationMs, 60_000)
  assert.deepEqual(stats.model, { calls: 1, totalMs: 7_000, avgMs: 7_000, maxMs: 7_000 })
  assert.equal(stats.tools.calls, 2)
  assert.equal(stats.tools.totalMs, 92_005)
  assert.equal(stats.tools.slowest[0].name, 'run_command')
  assert.equal(stats.tools.slowest[0].ms, 92_000)
  assert.equal(stats.tools.slowest[0].args, 'npm test')
  assert.deepEqual(
    stats.tools.byType.map((item) => [item.name, item.count]),
    [
      ['run_command', 1],
      ['read_file', 1],
    ],
  )
  assert.equal(stats.tokens.cacheRate, 0.5)
  assert.deepEqual(stats.context, { tokens: 800, sent: 10, total: 12, compressions: 1 })
  assert.equal(stats.subagents, null)
})

test('sub-agent events are counted separately instead of disappearing from the stats', () => {
  const journal = [
    { seq: 1, ts: 0, type: 'tool.call', callId: 'p1', name: 'run_subagent', argsPreview: '{"goal":"check layout"}' },
    { seq: 2, ts: 0, type: 'tool.result', callId: 'p1', name: 'run_subagent', ok: true, durationMs: 730_000 },
    { seq: 3, ts: 0, type: 'model.response', step: 1, durationMs: 2_000 },
    // 子代理自己的模型/工具事件带 subagent. 前缀：以前这些整段被当成不存在。
    { seq: 4, ts: 0, type: 'subagent.start', callId: 's1', depth: 1 },
    { seq: 5, ts: 0, type: 'subagent.model.response', callId: 's1', depth: 1, durationMs: 3_000 },
    { seq: 6, ts: 0, type: 'subagent.model.response', callId: 's1', depth: 1, durationMs: 5_000 },
    { seq: 7, ts: 0, type: 'subagent.tool.result', callId: 's1', depth: 1, name: 'read_file', durationMs: 40 },
    { seq: 8, ts: 0, type: 'subagent.tool.result', callId: 's1', depth: 1, name: 'run_subagent', durationMs: 600_000 },
    { seq: 9, ts: 0, type: 'subagent.start', callId: 's2', depth: 2 },
    { seq: 10, ts: 0, type: 'subagent.model.response', callId: 's2', depth: 2, durationMs: 1_000 },
    { seq: 11, ts: 0, type: 'subagent.finish', callId: 's2', depth: 2, status: 'success', usage: { inputTokens: 9_000, outputTokens: 900, cachedInputTokens: 0, reasoningTokens: 10 } },
    { seq: 12, ts: 0, type: 'subagent.finish', callId: 's1', depth: 1, status: 'success', usage: { inputTokens: 100_000, outputTokens: 2_000, cachedInputTokens: 80_000, reasoningTokens: 500 } },
  ]
  const stats = buildRunStats(detail({ journal }))
  // 主 Agent 的统计不受子代理影响：run_subagent 本来就是一次工具调用。
  assert.equal(stats.model.calls, 1)
  assert.equal(stats.tools.calls, 1)
  assert.equal(stats.tools.totalMs, 730_000)
  // 子代理：3 次调用（含嵌套）、模型/工具各自计、run_subagent 的内层墙钟不重复累加。
  assert.equal(stats.subagents.calls, 2)
  assert.equal(stats.subagents.modelCalls, 3)
  assert.equal(stats.subagents.modelMs, 9_000)
  assert.equal(stats.subagents.toolCalls, 2)
  assert.equal(stats.subagents.toolMs, 40)
  // token 只按 depth=1 汇总（它已含 depth=2），避免重复计数。
  assert.deepEqual(stats.subagents.tokens, { input: 100_000, output: 2_000, cached: 80_000, reasoning: 500 })
  const text = formatRunStats(stats, (key) => key)
  assert.match(text, /localAgent\.stats\.subagents 2 · localAgent\.stats\.model 3/)
  assert.match(text, /localAgent\.stats\.tokens \(localAgent\.stats\.mainAgent\)/)
})

test('main-agent tokens come from the journal so they stay comparable with the sub-agent block', () => {
  const journal = [
    { seq: 1, ts: 0, type: 'model.response', step: 1, durationMs: 1_000, usage: { inputTokens: 500, outputTokens: 50, cachedInputTokens: 100, reasoningTokens: 5 } },
    { seq: 2, ts: 0, type: 'model.response', step: 2, durationMs: 1_000, usage: { inputTokens: 700, outputTokens: 70, cachedInputTokens: 300, reasoningTokens: 7 } },
  ]
  // summary.usage 是本轮记录值（这里故意写成只含部分调用），日志才是逐次真值。
  const stats = buildRunStats(detail({ summary: { usage: { inputTokens: 500, outputTokens: 50, cachedInputTokens: 100, reasoningTokens: 5, calls: 1 } }, journal }))
  assert.deepEqual({ ...stats.tokens, cacheRate: Number(stats.tokens.cacheRate.toFixed(3)) }, { input: 1_200, output: 120, cached: 400, reasoning: 12, cacheRate: 0.333 })
})

test('falls back to the recorded sub-agent count when the journal has no start events', () => {
  const stats = buildRunStats(detail({ summary: { subagentCount: 4 }, journal: [{ seq: 1, ts: 0, type: 'model.response', step: 1, durationMs: 1_000 }] }))
  assert.equal(stats.subagents.calls, 4)
  assert.equal(stats.subagents.modelCalls, 0)
  assert.equal(stats.subagents.tokens, null)
})

test('formats a copyable report with the slowest tool and token split', () => {
  const text = formatRunStats(buildRunStats(detail()), (key) => key)
  assert.match(text, /localAgent\.stats\.title · 继续修复/)
  assert.match(text, /localAgent\.stats\.duration 1m 0\.0s|localAgent\.stats\.duration 60\.0s/)
  assert.match(text, /run_command 92\.0s: npm test/)
  assert.match(text, /50\.0%/)
  assert.match(text, /localAgent\.stats\.sent 10\/12/)
})

test('tolerates runs without usage or timestamps', () => {
  const stats = buildRunStats(detail({ summary: { endedAt: null, usage: undefined, contextTokens: null, sentMessages: undefined, totalMessages: undefined }, journal: [] }))
  assert.equal(stats.durationMs, null)
  assert.equal(stats.tokens, null)
  assert.equal(stats.model.calls, 0)
  assert.equal(stats.tools.calls, 0)
  const text = formatRunStats(stats, (key) => key)
  assert.match(text, /localAgent\.stats\.duration —/)
  assert.match(text, /localAgent\.stats\.sent —/)
})

test('conversation usage sums every run of the thread', () => {
  const first = detail()
  const second = detail({ summary: { id: 'r2', startedAt: 1_000, endedAt: 4_000, usage: { inputTokens: 2_000, outputTokens: 300, cachedInputTokens: 1_900, reasoningTokens: 50, calls: 3 } } })
  const usage = buildThreadUsage([first, second])
  assert.equal(usage.runs, 2)
  assert.equal(usage.durationMs, 63_000)
  assert.deepEqual(usage.tokens, { input: 3_000, output: 500, cached: 2_400, reasoning: 150, calls: 5, cacheRate: 0.8 })
})

test('formatted report appends the conversation total when provided', () => {
  const text = formatRunStats(buildRunStats(detail()), (key) => key, buildThreadUsage([detail()]))
  assert.match(text, /localAgent\.stats\.thread 1 localAgent\.stats\.runs/)
  assert.match(text, /localAgent\.stats\.input 1k/)
  assert.match(text, /localAgent\.stats\.cached 500 · 50\.0%/)
})

test('formats token counts as compact k/m units', () => {
  assert.equal(formatCompactCount(999), '999')
  assert.equal(formatCompactCount(1_000), '1k')
  assert.equal(formatCompactCount(10_000), '10k')
  assert.equal(formatCompactCount(82_438), '82.4k')
  assert.equal(formatCompactCount(700_000), '700k')
  assert.equal(formatCompactCount(1_050_000), '1.05M')
  assert.equal(formatCompactCount(3_282_956), '3.28M')
})
