import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { requestChatCompletion } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')

const model = { id: 'qwen', name: 'Qwen', protocol: 'openai_responses', baseUrl: 'https://example.test/compatible-mode/v1', model: 'qwen4-max', apiKey: 'k' }

function sseResponse(events) {
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function stubFetch(handler) {
  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body), headers: init.headers })
    return handler(requests[requests.length - 1])
  }
  return { requests, restore: () => (globalThis.fetch = original) }
}

const input = (overrides = {}) => ({
  model,
  messages: [{ role: 'user', content: 'hi' }],
  tools: [],
  signal: new AbortController().signal,
  ...overrides,
})

test('openai_responses request maps tools, images and upstream server tools', async () => {
  const { requests, restore } = stubFetch(async () =>
    sseResponse([
      { type: 'response.created', response: { id: 'resp_1', model: 'qwen4-max', status: 'in_progress' } },
      { type: 'response.output_text.delta', delta: 'ok' },
      { type: 'response.completed', response: { id: 'resp_1', model: 'qwen4-max', status: 'completed', output: [], usage: { input_tokens: 10, output_tokens: 2 } } },
    ]),
  )
  try {
    const result = await requestChatCompletion(
      input({
        model: { ...model, upstreamTools: true, maxTokens: 4096 },
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'find docs', imageData: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAA' }] },
          {
            role: 'assistant',
            content: 'working',
            reasoning: 'hidden thinking',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'file body' },
          { role: 'system', content: 'mid reminder' },
          { role: 'user', content: 'next' },
        ],
        tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }],
      }),
    )
    const request = requests[0]
    assert.equal(request.url, 'https://example.test/compatible-mode/v1/responses')
    assert.equal(request.headers.authorization, 'Bearer k')
    assert.equal(request.body.instructions, 'sys')
    assert.equal(request.body.enable_thinking, true)
    assert.equal(request.body.max_output_tokens, 4096)
    assert.equal(request.body.tool_choice, 'auto')
    assert.deepEqual(
      request.body.tools.map((tool) => tool.type),
      ['function', 'web_search', 'web_extractor', 'code_interpreter'],
    )
    assert.equal(request.body.tools[0].name, 'read_file')
    assert.deepEqual(request.body.input, [
      {
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
          { type: 'input_text', text: 'find docs' },
        ],
      },
      { role: 'assistant', content: 'working' },
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'file body' },
      { role: 'system', content: 'mid reminder' },
      { role: 'user', content: 'next' },
    ])
    assert.ok(!JSON.stringify(request.body).includes('hidden thinking'))
    assert.equal(result.content, 'ok')
    assert.equal(result.usage.inputTokens, 10)
    assert.equal(result.usage.outputTokens, 2)
    assert.equal(result.responseId, 'resp_1')
  } finally {
    restore()
  }
})

test('openai_responses omits web tools and thinking for disabled or tool-less requests', async () => {
  const { requests, restore } = stubFetch(async () =>
    sseResponse([
      { type: 'response.created', response: { id: 'resp_2', model: 'qwen4-max', status: 'in_progress' } },
      { type: 'response.output_text.delta', delta: 'done' },
      { type: 'response.completed', response: { id: 'resp_2', model: 'qwen4-max', status: 'completed', output: [] } },
    ]),
  )
  try {
    await requestChatCompletion(input({ model: { ...model, upstreamTools: true }, tools: [] }))
    await requestChatCompletion(
      input({
        model: { ...model, upstreamTools: false },
        tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }],
      }),
    )
    assert.equal(requests[0].body.tools, undefined)
    assert.equal(requests[0].body.enable_thinking, undefined)
    assert.equal(requests[1].body.enable_thinking, undefined)
    assert.deepEqual(
      requests[1].body.tools.map((tool) => tool.name),
      ['read_file'],
    )
  } finally {
    restore()
  }
})

test('openai_responses streaming parses reasoning, function calls and ignores server tool calls', async () => {
  const { restore } = stubFetch(async () =>
    sseResponse([
      { type: 'response.created', response: { id: 'resp_3', model: 'qwen4-max', status: 'in_progress' } },
      { type: 'response.reasoning_text.delta', delta: 'plan' },
      { type: 'response.output_item.added', output_index: 1, item: { id: 'fc_1', type: 'function_call', call_id: 'call_9', name: 'read_file' } },
      { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '{"path":' },
      { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '"a.ts"}' },
      { type: 'response.output_item.done', output_index: 1, item: { id: 'fc_1', type: 'function_call', call_id: 'call_9', name: 'read_file', arguments: '{"path":"a.ts"}' } },
      { type: 'response.output_item.done', output_index: 2, item: { type: 'web_extractor_call', goal: 'fetch', output: 'page' } },
      { type: 'response.output_text.delta', delta: 'done' },
      { type: 'response.completed', response: { id: 'resp_3', model: 'qwen4-max', status: 'completed', output: [], usage: { input_tokens: 21, output_tokens: 5, tool_usage: { web_extractor: { num_requests: 1 } } } } },
    ]),
  )
  try {
    const result = await requestChatCompletion(input({ model: { ...model, upstreamTools: true } }))
    assert.equal(result.content, 'done')
    assert.equal(result.reasoning, 'plan')
    assert.deepEqual(result.toolCalls, [{ id: 'call_9', name: 'read_file', arguments: '{"path":"a.ts"}' }])
    assert.equal(result.finishReason, 'tool_calls')
    assert.equal(result.usage.inputTokens, 21)
    assert.equal(result.usage.outputTokens, 5)
    assert.equal(result.responseId, 'resp_3')
  } finally {
    restore()
  }
})

test('openai_responses parses non-streaming JSON responses', async () => {
  const { restore } = stubFetch(
    async () =>
      new Response(
        JSON.stringify({
          id: 'resp_json',
          model: 'qwen4-max',
          status: 'completed',
          output: [
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'final' }] },
            { type: 'function_call', call_id: 'call_j', name: 'read_file', arguments: '{"path":"b.ts"}' },
          ],
          usage: { input_tokens: 7, output_tokens: 3 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  )
  try {
    const result = await requestChatCompletion(input())
    assert.equal(result.content, 'final')
    assert.deepEqual(result.toolCalls, [{ id: 'call_j', name: 'read_file', arguments: '{"path":"b.ts"}' }])
    assert.equal(result.finishReason, 'tool_calls')
    assert.equal(result.usage.inputTokens, 7)
  } finally {
    restore()
  }
})
