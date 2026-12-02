import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { COMPRESSION_SUMMARY_PREFIX, buildCompressionRequest, buildSummaryMessage, planContextCompression, rescaleUsageAfterCompression } = loadTsModule('src/core/electron/main/local-agent/context-compression.ts')

const longText = 'a'.repeat(100)

function conversation() {
  return [
    { role: 'user', content: longText },
    { role: 'assistant', content: longText, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: longText },
    { role: 'assistant', content: longText },
    { role: 'user', content: longText },
    { role: 'assistant', content: longText },
  ]
}

test('plan splits at a user boundary and keeps the recent tail', () => {
  const plan = planContextCompression(conversation(), { contextWindow: 1_000, keepPercent: 5 })
  assert.ok(plan)
  assert.equal(plan.tail[0].role, 'user')
  assert.equal(plan.tail.length, 2)
  assert.equal(plan.head.length, 4)
  // 工具调用组完整落在被压缩的 head 里，不会被拆开。
  assert.deepEqual(
    plan.head.map((message) => message.role),
    ['user', 'assistant', 'tool', 'assistant'],
  )
})

function singleTurnConversation() {
  return [
    { role: 'user', content: longText },
    { role: 'assistant', content: longText, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: longText },
    { role: 'assistant', content: longText },
    { role: 'assistant', content: longText, tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{"path":"b.ts"}' } }] },
    { role: 'tool', tool_call_id: 'call_2', content: longText },
    { role: 'assistant', content: longText },
  ]
}

test('plan compresses inside a single overflowing turn when manual compression allows it', () => {
  const plan = planContextCompression(singleTurnConversation(), { contextWindow: 200, keepPercent: 20, allowWithinTurn: true })
  assert.ok(plan)
  assert.equal(plan.head[0].role, 'user')
  assert.ok(plan.head.length >= 4)
  // 轮内切分的尾部不能以孤立的 tool 结果开头。
  assert.notEqual(plan.tail[0].role, 'tool')
  assert.equal(plan.head.length + plan.tail.length, 7)
})

test('automatic compression keeps the turn-boundary rule', () => {
  assert.equal(planContextCompression(singleTurnConversation(), { contextWindow: 200, keepPercent: 20 }), null)
})

test('manual compression can summarize a short conversation with a huge tool result', () => {
  const messages = singleTurnConversation().slice(0, 4)
  const plan = planContextCompression(messages, { contextWindow: 200, keepPercent: 20, allowWithinTurn: true })
  assert.ok(plan)
  assert.equal(plan.head.length, 3)
  assert.equal(plan.tail[0].role, 'assistant')
})

test('plan returns null when the whole conversation fits the keep window', () => {
  assert.equal(planContextCompression(singleTurnConversation(), { contextWindow: 1_000_000, keepPercent: 50, allowWithinTurn: true }), null)
})

test('plan returns null when history or head is too short', () => {
  assert.equal(planContextCompression(conversation().slice(0, 4), { contextWindow: 100, keepPercent: 20 }), null)
  // 窗口极大时整段都算“最近上下文”，没有可压缩的头部。
  assert.equal(planContextCompression(conversation(), { contextWindow: 10_000_000, keepPercent: 50 }), null)
})

test('plan keeps only the latest turn when a single big message fills the keep window', () => {
  const messages = [
    { role: 'system', content: 'a'.repeat(2_820) },
    { role: 'assistant', content: 'a'.repeat(11_800) },
    { role: 'tool', tool_call_id: 'call_1', content: 'b'.repeat(132) },
    { role: 'assistant', content: 'c'.repeat(1_430) },
    { role: 'user', content: 'go on' },
    { role: 'assistant', content: 'done' },
  ]
  const plan = planContextCompression(messages, { contextWindow: 8_000, keepPercent: 20 })
  assert.ok(plan)
  assert.equal(plan.tail[0].role, 'user')
  assert.equal(plan.tail.length, 2)
  assert.deepEqual(
    plan.head.map((message) => message.role),
    ['system', 'assistant', 'tool', 'assistant'],
  )
})

test('usage is rescaled proportionally after compression', () => {
  const breakdown = { inputTokens: 8_000, systemPrompt: 1_000, tools: 2_000, messages: 4_000, currentInput: 900, other: 100 }
  const scaled = rescaleUsageAfterCompression(breakdown, 8_600, 7_000, 2_000)
  assert.equal(scaled.contextBreakdown.messages, 1_143)
  assert.equal(scaled.contextBreakdown.inputTokens, 5_143)
  assert.equal(scaled.contextTokens, 5_743)
  assert.equal(scaled.contextBreakdown.systemPrompt, 1_000)
  assert.equal(scaled.contextBreakdown.tools, 2_000)
  // 没有节省时保持原值。
  assert.deepEqual(rescaleUsageAfterCompression(breakdown, 8_600, 100, 100), { contextTokens: 8_600, contextBreakdown: breakdown })
})

test('summary message carries a stable prefix', () => {
  const message = buildSummaryMessage('  summary text  ')
  assert.equal(message.role, 'system')
  assert.ok(message.content.startsWith(COMPRESSION_SUMMARY_PREFIX))
  assert.ok(message.content.includes('summary text'))
})

test('compression request serializes head messages for the summarizer', () => {
  const request = buildCompressionRequest(conversation().slice(0, 2))
  assert.equal(request.length, 2)
  assert.equal(request[0].role, 'system')
  assert.equal(request[1].role, 'user')
  assert.match(request[1].content, /read_file/)
})
