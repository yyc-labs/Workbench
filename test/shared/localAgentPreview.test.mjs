import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { requestChatCompletion } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')

const model = { id: 'm1', name: 'm1', protocol: 'openai_chat', baseUrl: 'https://example.test/v1', model: 'test-model' }

function sseResponse(chunks) {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

test('streaming pushes reasoning/content/tool snapshots and timing stats', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () =>
    sseResponse([
      'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"想一下"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"再想","content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ])
  try {
    const snapshots = []
    const result = await requestChatCompletion({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      onStreamSnapshot: (snapshot) => snapshots.push(snapshot),
    })

    assert.equal(result.reasoning, '想一下再想')
    assert.equal(result.content, '你好')
    assert.equal(result.toolCalls.length, 1)
    assert.deepEqual(result.toolCalls[0], { id: 'c1', name: 'read_file', arguments: '{"path":"a"}' })
    assert.ok(result.streamChunks >= 4)
    assert.equal(typeof result.streamMaxGapMs, 'number')
    assert.notEqual(result.firstContentMs, null)
    assert.notEqual(result.firstReasoningMs, null)

    assert.ok(snapshots.some((snapshot) => snapshot.reasoning === '想一下'))
    const withTool = snapshots.find((snapshot) => snapshot.toolCalls.some((call) => call.name === 'read_file' && call.arguments > 0))
    assert.ok(withTool)
    // 参数还没闭合时先不猜目标；闭合后从流式 JSON 里抠出 path 供卡片预览。
    const withTarget = snapshots.find((snapshot) => snapshot.toolCalls.some((call) => call.target === 'a'))
    assert.ok(withTarget)
    assert.equal(snapshots.at(-1).content, '你好')
  } finally {
    globalThis.fetch = original
  }
})

test('non-stream JSON responses still emit one snapshot', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '答案', reasoning_content: '理由' }, finish_reason: 'stop' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  try {
    const snapshots = []
    const result = await requestChatCompletion({
      model,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      onStreamSnapshot: (snapshot) => snapshots.push(snapshot),
    })
    assert.equal(result.reasoning, '理由')
    assert.deepEqual(snapshots, [{ content: '答案', reasoning: '理由', toolCalls: [] }])
  } finally {
    globalThis.fetch = original
  }
})
