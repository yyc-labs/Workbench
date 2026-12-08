import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { COMPRESSION_SUMMARY_PREFIX, buildCompressionRequest, buildSummaryMessage, estimateHandoffUsage, planContextHandoff } = loadTsModule('src/core/electron/main/local-agent/context-compression.ts')

const longText = 'a'.repeat(100)

function conversation(length = 12) {
  return Array.from({ length }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `${longText} ${index}`,
    ...(index % 4 === 1 ? { tool_calls: [{ id: `call_${index}`, type: 'function', function: { name: 'read_file', arguments: `{"path":"f${index}.ts"}` } }] } : {}),
    ...(index % 4 === 2 ? { tool_call_id: `call_${index - 1}` } : {}),
  }))
}

test('handoff plan summarizes the whole history and keeps nothing back', () => {
  const messages = conversation(12)
  const plan = planContextHandoff(messages)
  assert.ok(plan)
  assert.equal(plan.head.length, 12)
  // 交接式压缩没有 tail：旧历史一条都不进新上下文。
  assert.equal('tail' in plan, false)
})

test('handoff plan refuses history that is too short to be worth a model call', () => {
  assert.equal(planContextHandoff([]), null)
  assert.equal(planContextHandoff(conversation(3)), null)
  assert.ok(planContextHandoff(conversation(4)))
})

test('compression request serializes history into one summarizer prompt', () => {
  const request = buildCompressionRequest(conversation(8))
  assert.equal(request.length, 2)
  assert.equal(request[0].role, 'system')
  assert.equal(request[1].role, 'user')
  assert.match(request[1].content, /#1 user/)
  assert.match(request[1].content, /read_file/)
  assert.doesNotMatch(request[1].content, /earlier messages omitted/)
})

test('compression request keeps the most recent transcript when it overflows the budget', () => {
  // 每条约 2KB，400k 字符预算装不下全部 900 条；标记放在正文开头，截断不会把它切掉。
  const messages = Array.from({ length: 900 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', content: `marker-${index} ${'x'.repeat(2_000)}` }))
  const request = buildCompressionRequest(messages)
  const transcript = request[1].content
  assert.ok(transcript.length < 420_000)
  assert.match(transcript, /earlier messages omitted/)
  // 保留的是最近那段：最后一条必须在，最早那条不在。
  assert.match(transcript, /marker-899 /)
  assert.doesNotMatch(transcript, /marker-0 /)
})

test('summary message carries a stable prefix', () => {
  const message = buildSummaryMessage('  summary text  ')
  assert.equal(message.role, 'system')
  assert.ok(message.content.startsWith(COMPRESSION_SUMMARY_PREFIX))
  assert.ok(message.content.includes('summary text'))
})

test('handoff usage is rebuilt from system, tools and the summary only', () => {
  const breakdown = { inputTokens: 460_000, systemPrompt: 5_000, tools: 8_000, messages: 446_000, currentInput: 900, other: 100 }
  const usage = estimateHandoffUsage(breakdown, 'handoff brief body '.repeat(200))
  // 摘要之后上下文只剩固定分区 + 摘要本体，与历史长度无关。
  assert.ok(usage.contextBreakdown.messages > 0)
  assert.ok(usage.contextBreakdown.messages < 2_000)
  assert.equal(usage.contextBreakdown.systemPrompt, 5_000)
  assert.equal(usage.contextBreakdown.tools, 8_000)
  assert.equal(usage.contextBreakdown.currentInput, 0)
  assert.equal(usage.contextBreakdown.inputTokens, 5_000 + 8_000 + usage.contextBreakdown.messages)
  assert.equal(usage.contextTokens, usage.contextBreakdown.inputTokens)
  assert.ok(usage.contextTokens < 16_000)
})
