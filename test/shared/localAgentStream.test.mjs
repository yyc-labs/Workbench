import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { applyChatStreamPayload, createChatStreamState, createSseDataReader } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')

function collectReader() {
  const payloads = []
  const feed = createSseDataReader((payload) => {
    payloads.push(payload)
    return payload !== '[DONE]'
  })
  return { payloads, feed }
}

test('createSseDataReader reassembles data lines split across chunks', () => {
  const { payloads, feed } = collectReader()
  feed('data: {"a":')
  feed('1}\n\ndata: {"b":2}\n')
  feed('data: [DONE]\n')
  assert.deepEqual(payloads, ['{"a":1}', '{"b":2}', '[DONE]'])
})

test('createSseDataReader handles CRLF, comments and stops after [DONE]', () => {
  const { payloads, feed } = collectReader()
  feed(': keep-alive\r\nevent: message\r\ndata: {"x":1}\r\n\r\ndata: [DONE]\r\n')
  feed('data: {"late":true}\n')
  assert.deepEqual(payloads, ['{"x":1}', '[DONE]'])
})

test('createSseDataReader flushes a trailing line without newline', () => {
  const { payloads, feed } = collectReader()
  feed('data: {"tail":1}')
  feed('\n')
  assert.deepEqual(payloads, ['{"tail":1}'])
})

test('applyChatStreamPayload accumulates content and finish reason', () => {
  const state = createChatStreamState()
  applyChatStreamPayload(state, JSON.stringify({ choices: [{ delta: { role: 'assistant', content: '你' }, finish_reason: null }] }))
  applyChatStreamPayload(state, JSON.stringify({ choices: [{ delta: { content: '好' }, finish_reason: 'stop' }] }))
  assert.equal(state.content, '你好')
  assert.equal(state.finishReason, 'stop')
})

test('applyChatStreamPayload accumulates reasoning_content alongside content', () => {
  const state = createChatStreamState()
  applyChatStreamPayload(state, JSON.stringify({ choices: [{ delta: { reasoning_content: '先想' } }] }))
  applyChatStreamPayload(state, JSON.stringify({ choices: [{ delta: { reasoning_content: '一下', content: '答案' } }] }))
  assert.equal(state.reasoning, '先想一下')
  assert.equal(state.content, '答案')
})

test('applyChatStreamPayload accepts the reasoning alias used by some gateways', () => {
  const state = createChatStreamState()
  applyChatStreamPayload(state, JSON.stringify({ choices: [{ delta: { reasoning: '思考' } }] }))
  assert.equal(state.reasoning, '思考')
})

test('applyChatStreamPayload assembles split tool calls by index', () => {
  const state = createChatStreamState()
  const chunkA = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] } }] }
  const chunkB = {
    choices: [
      {
        delta: {
          tool_calls: [
            { index: 0, function: { arguments: 'th":"a.ts"}' } },
            { index: 1, id: 'call_b', function: { name: 'list_files', arguments: '{}' } },
          ],
        },
      },
    ],
  }
  applyChatStreamPayload(state, JSON.stringify(chunkA))
  applyChatStreamPayload(state, JSON.stringify(chunkB))
  assert.deepEqual(
    [...state.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call),
    [
      { id: 'call_a', name: 'read_file', arguments: '{"path":"a.ts"}' },
      { id: 'call_b', name: 'list_files', arguments: '{}' },
    ],
  )
})

test('applyChatStreamPayload captures usage and ignores non-JSON payloads', () => {
  const state = createChatStreamState()
  applyChatStreamPayload(state, 'not-json')
  applyChatStreamPayload(state, JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } }))
  assert.equal(state.content, '')
  assert.deepEqual(state.usage, { inputTokens: 120, outputTokens: 30 })
})

test('applyChatStreamPayload captures cached/reasoning tokens and response metadata', () => {
  const state = createChatStreamState()
  applyChatStreamPayload(
    state,
    JSON.stringify({
      id: 'chatcmpl-1',
      model: 'deepseek-chat',
      choices: [{ delta: { content: 'hi' }, finish_reason: null }],
      usage: { prompt_tokens: 200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 150 }, completion_tokens_details: { reasoning_tokens: 12 } },
    }),
  )
  assert.equal(state.responseId, 'chatcmpl-1')
  assert.equal(state.responseModel, 'deepseek-chat')
  assert.deepEqual(state.usage, { inputTokens: 200, outputTokens: 40, cachedInputTokens: 150, reasoningTokens: 12 })
})

test('applyChatStreamPayload keeps cache-write tokens and raw usage/metadata', () => {
  const state = createChatStreamState()
  const usage = { prompt_tokens: 309, completion_tokens: 82, prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 256 }, cost: 0.0012 }
  applyChatStreamPayload(state, JSON.stringify({ id: 'cmpl-2', model: 'kimi', created: 1700000000, system_fingerprint: 'fp_1', choices: [], usage }))
  assert.equal(state.usage.cacheWriteInputTokens, 256)
  assert.equal(state.responseCreated, 1700000000)
  assert.equal(state.systemFingerprint, 'fp_1')
  assert.deepEqual(state.rawUsage, usage)
})

test('applyChatStreamPayload reports DONE as stream end', () => {
  const state = createChatStreamState()
  assert.equal(applyChatStreamPayload(state, '[DONE]'), false)
})
