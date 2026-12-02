import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { LlmRequestError, requestChatCompletion } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')

const model = { id: 'm1', name: 'm1', protocol: 'openai_chat', baseUrl: 'https://example.test/v1', model: 'test-model' }

function stubFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

test('http failures surface as structured LlmRequestError with body excerpt', async () => {
  let attempts = 0
  const restore = stubFetch(async () => {
    attempts += 1
    return new Response(JSON.stringify({ error: { message: 'upstream boom' } }), { status: 500, headers: { 'content-type': 'application/json' } })
  })
  try {
    await assert.rejects(
      () => requestChatCompletion({ model, messages: [{ role: 'user', content: 'hi' }], tools: [], signal: new AbortController().signal }),
      (error) => {
        assert.ok(error instanceof LlmRequestError)
        assert.equal(error.kind, 'http')
        assert.equal(error.status, 500)
        // 5xx 在进入流式前会退避重试：初次 + 两次重试。
        assert.equal(error.retried, true)
        assert.equal(attempts, 3)
        assert.match(error.message, /upstream boom/)
        assert.match(error.bodyExcerpt, /upstream boom/)
        assert.ok(error.durationMs >= 0)
        return true
      },
    )
  } finally {
    restore()
  }
})

test('network failures keep the original message with kind=network', async () => {
  const restore = stubFetch(async () => {
    throw new TypeError('fetch failed')
  })
  try {
    await assert.rejects(
      () => requestChatCompletion({ model, messages: [{ role: 'user', content: 'hi' }], tools: [], signal: new AbortController().signal }),
      (error) => {
        assert.ok(error instanceof LlmRequestError)
        assert.equal(error.kind, 'network')
        assert.match(error.message, /fetch failed/)
        return true
      },
    )
  } finally {
    restore()
  }
})
