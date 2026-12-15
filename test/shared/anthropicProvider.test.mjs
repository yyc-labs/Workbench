import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildAnthropicRequest, requestAnthropicCompletion } = loadTsModule('src/core/electron/main/local-agent/providers/anthropicMessages.ts')

const model = { id: 'claude', name: 'Claude', protocol: 'anthropic_messages', baseUrl: 'https://api.example.test', model: 'claude-test', extendedThinking: 'enabled' }

function stubFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

function sseResponse(events) {
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function input(overrides = {}) {
  return {
    model,
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    signal: new AbortController().signal,
    ...overrides,
  }
}

test('buildAnthropicRequest lifts system, merges tool results and replays signed thinking', () => {
  const { system, messages } = buildAnthropicRequest(
    input({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'find it' },
        { role: 'assistant', content: '', reasoning: 'think', thinkingBlocks: [{ thinking: 'think', signature: 'sig-1' }], tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] },
        { role: 'tool', tool_call_id: 't1', content: 'file body' },
        { role: 'user', content: 'continue' },
      ],
    }),
  )
  assert.equal(system, 'sys')
  assert.equal(messages.length, 3)
  assert.deepEqual(messages[0], { role: 'user', content: [{ type: 'text', text: 'find it' }] })
  assert.equal(messages[1].role, 'assistant')
  assert.deepEqual(messages[1].content, [
    { type: 'thinking', thinking: 'think', signature: 'sig-1' },
    { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.ts' } },
  ])
  // tool 结果与后续 user 合并成同一条 user turn，anthropic 不接受相邻同角色。
  assert.deepEqual(messages[2], {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 't1', content: 'file body' },
      { type: 'text', text: 'continue' },
    ],
  })
})

test('user images map to anthropic image blocks ahead of text', () => {
  const { messages } = buildAnthropicRequest(
    input({
      messages: [{ role: 'user', content: 'see this', imageData: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAA' }] }],
    }),
  )
  assert.deepEqual(messages[0].content, [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
    { type: 'text', text: 'see this' },
  ])
})

test('mid-conversation system reminders stay in place as user text instead of hoisting to top-level system', () => {
  const { system, messages } = buildAnthropicRequest(
    input({
      messages: [
        { role: 'system', content: 'main system' },
        { role: 'user', content: 'first' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: 'file' },
        { role: 'system', content: 'mid reminder' },
        { role: 'user', content: 'next' },
      ],
    }),
  )
  assert.equal(system, 'main system')
  assert.equal(messages.length, 3)
  assert.deepEqual(messages[0], { role: 'user', content: [{ type: 'text', text: 'first' }] })
  assert.equal(messages[1].role, 'assistant')
  assert.deepEqual(messages[2], {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'c1', content: 'file' },
      { type: 'text', text: 'mid reminder' },
      { type: 'text', text: 'next' },
    ],
  })
})

test('signed thinking blocks lead assistant content and are not duplicated as text reasoning', () => {
  const { messages } = buildAnthropicRequest(
    input({
      messages: [
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: '',
          reasoning: 'secret reasoning',
          thinkingBlocks: [{ thinking: 'secret reasoning', signature: 'sig' }],
          tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
        },
        { role: 'tool', tool_call_id: 't1', content: 'ok' },
      ],
    }),
  )
  assert.deepEqual(messages[1].content, [
    { type: 'thinking', thinking: 'secret reasoning', signature: 'sig' },
    { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'a.ts' } },
  ])
})

test('streaming parses thinking signature, text, tool calls and usage', async () => {
  const restore = stubFetch(async () =>
    sseResponse([
      { type: 'message_start', message: { id: 'msg_1', model: 'claude-test', usage: { input_tokens: 12 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'done' } },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_1', name: 'read_file' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"a.ts"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
    ]),
  )
  try {
    const result = await requestAnthropicCompletion(input())
    assert.equal(result.content, 'done')
    assert.equal(result.reasoning, 'plan')
    assert.deepEqual(result.thinkingBlocks, [{ thinking: 'plan', signature: 'sig' }])
    assert.deepEqual(result.toolCalls, [{ id: 'tu_1', name: 'read_file', arguments: '{"path":"a.ts"}' }])
    assert.equal(result.finishReason, 'tool_calls')
    assert.equal(result.usage.inputTokens, 12)
    assert.equal(result.usage.outputTokens, 7)
    assert.equal(result.responseId, 'msg_1')
  } finally {
    restore()
  }
})

test('extended thinking request carries adaptive temperature and budget', async () => {
  let sent
  const restore = stubFetch(async (_url, init) => {
    sent = JSON.parse(init.body)
    return sseResponse([
      { type: 'message_start', message: { id: 'm' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    ])
  })
  try {
    await requestAnthropicCompletion(input())
    assert.equal(sent.thinking.type, 'enabled')
    assert.equal(sent.temperature, 1)
    assert.equal(sent.stream, true)
    assert.equal(sent.system, undefined)
  } finally {
    restore()
  }
})

test('upstream tools append web_search and web_fetch with the client header when local tools are present', async () => {
  let sent
  const restore = stubFetch(async (_url, init) => {
    sent = JSON.parse(init.body)
    return sseResponse([
      { type: 'message_start', message: { id: 'm' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    ])
  })
  try {
    await requestAnthropicCompletion(
      input({
        model: { ...model, extendedThinking: undefined, upstreamTools: true },
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hi' },
        ],
        tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }],
      }),
    )
    assert.deepEqual(
      sent.tools.map((tool) => tool.name),
      ['read_file', 'web_search', 'web_fetch'],
    )
    assert.deepEqual(sent.tools[1], { type: 'web_search_20250305', name: 'web_search', max_uses: 5 })
    assert.deepEqual(sent.tools[2], { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 5 })
    assert.deepEqual(sent.tool_choice, { type: 'auto' })
    assert.match(sent.system, /sys/)
    assert.match(sent.system, /x-anthropic-billing-header: cc_entrypoint=cli;/)
  } finally {
    restore()
  }
})

test('upstream tools stay out of tool-less requests and disabled configs', async () => {
  const sent = []
  const restore = stubFetch(async (_url, init) => {
    sent.push(JSON.parse(init.body))
    return sseResponse([
      { type: 'message_start', message: { id: 'm' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    ])
  })
  try {
    await requestAnthropicCompletion(input({ model: { ...model, upstreamTools: true }, tools: [] }))
    await requestAnthropicCompletion(
      input({
        model: { ...model, upstreamTools: false },
        tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }],
      }),
    )
    assert.equal(sent[0].tools, undefined)
    assert.equal(sent[0].system, undefined)
    assert.deepEqual(
      sent[1].tools.map((tool) => tool.name),
      ['read_file'],
    )
    assert.equal(sent[1].system, undefined)
  } finally {
    restore()
  }
})

test('streaming ignores server tool blocks and keeps the final answer text', async () => {
  const restore = stubFetch(async () =>
    sseResponse([
      { type: 'message_start', message: { id: 'msg_web', model: 'claude-test', usage: { input_tokens: 20 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"docs"}' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [] } },
      { type: 'content_block_start', index: 2, content_block: { type: 'text' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'final answer' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    ]),
  )
  try {
    const result = await requestAnthropicCompletion(input({ model: { ...model, upstreamTools: true } }))
    assert.equal(result.content, 'final answer')
    assert.deepEqual(result.toolCalls, [])
    assert.equal(result.finishReason, 'stop')
  } finally {
    restore()
  }
})

test('non-retryable 400 surfaces once without retry', async () => {
  let attempts = 0
  const restore = stubFetch(async () => {
    attempts += 1
    return new Response(JSON.stringify({ type: 'error', error: { message: 'bad request' } }), { status: 400, headers: { 'content-type': 'application/json' } })
  })
  try {
    await assert.rejects(
      () => requestAnthropicCompletion(input()),
      (error) => {
        assert.equal(error.kind, 'http')
        assert.equal(error.status, 400)
        assert.equal(error.retried, false)
        assert.match(error.message, /bad request/)
        return true
      },
    )
    assert.equal(attempts, 1)
  } finally {
    restore()
  }
})

test('retryable 500 is retried once before succeeding', async () => {
  let attempts = 0
  const restore = stubFetch(async () => {
    attempts += 1
    if (attempts === 1) return new Response(JSON.stringify({ error: { message: 'upstream boom' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    return sseResponse([
      { type: 'message_start', message: { id: 'm' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    ])
  })
  try {
    await requestAnthropicCompletion(input())
    assert.equal(attempts, 2)
  } finally {
    restore()
  }
})
