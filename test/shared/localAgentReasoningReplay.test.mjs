import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { requestChatCompletion } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')

/**
 * 历史思考的回传方式：默认按 reasoning_content 字段单独发，正文不受污染；
 * auto 被端点拒收时才降级成合并，并把降级记在这个端点上（同一进程内不再重复 400）。
 */

function sseResponse(payloads) {
  const body = `${payloads.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('')}data: [DONE]\n\n`
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function finalAnswer(text = 'done') {
  return sseResponse([{ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }])
}

function refusal(message = 'reasoning_content is not supported by this endpoint') {
  return new Response(JSON.stringify({ error: { message } }), { status: 400, headers: { 'content-type': 'application/json' } })
}

function modelConfig(overrides) {
  return { id: 'm1', name: 'm1', protocol: 'openai_chat', baseUrl: 'https://example.test/v1', model: 'test-model', apiKey: 'k', ...overrides }
}

/** 历史里有一条带思考的 assistant 回合：思考不进正文，只作为字段回传。 */
const HISTORY = [
  { role: 'user', content: 'check the listener' },
  { role: 'assistant', content: '', reasoning: 'I already read the drop listener.' },
]

function withFetch(handler, run) {
  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push({ url, body })
    return handler(body, requests.length)
  }
  return run(requests).finally(() => {
    globalThis.fetch = original
  })
}

const input = (model, extra = {}) => ({ model, messages: HISTORY, tools: [], signal: new AbortController().signal, ...extra })

test('the default replays earlier thinking in its own field and leaves the text clean', async () => {
  await withFetch(finalAnswer, async (requests) => {
    const result = await requestChatCompletion(input(modelConfig({})))
    assert.equal(result.reasoningWire, 'field')
    const assistant = requests[0].body.messages[1]
    assert.equal(assistant.reasoning_content, 'I already read the drop listener.')
    assert.equal(assistant.content, '')
  })
})

test('merge mode still folds earlier thinking into the text for gateways that reject the field', async () => {
  await withFetch(finalAnswer, async (requests) => {
    const result = await requestChatCompletion(input(modelConfig({ reasoningReplay: 'merge' })))
    assert.equal(result.reasoningWire, 'merge')
    const assistant = requests[0].body.messages[1]
    assert.equal(assistant.reasoning_content, undefined)
    assert.equal(assistant.content, 'I already read the drop listener.')
  })
})

test('drop mode sends no thinking at all', async () => {
  await withFetch(finalAnswer, async (requests) => {
    const result = await requestChatCompletion(input(modelConfig({ reasoningReplay: 'drop' })))
    assert.equal(result.reasoningWire, 'drop')
    assert.ok(!JSON.stringify(requests[0].body.messages).includes('drop listener'))
  })
})

test('auto falls back to merging once and remembers the endpoint', async () => {
  let downgrades = 0
  const model = modelConfig({ id: 'auto-1', model: 'auto-model', baseUrl: 'https://auto.test/v1', reasoningReplay: 'auto' })
  const handler = (body) => {
    if (body.messages.some((message) => 'reasoning_content' in message)) return refusal()
    return finalAnswer()
  }
  await withFetch(handler, async (requests) => {
    const first = await requestChatCompletion(
      input(model, {
        onReasoningReplayDowngrade: (info) => {
          downgrades += 1
          assert.equal(info.modelId, 'auto-1')
        },
      }),
    )
    assert.equal(first.reasoningWire, 'merge')
    assert.equal(downgrades, 1)
    // 第一次发字段被拒，第二次改成合并后成功。
    assert.equal(requests.length, 2)
    assert.equal(requests[0].body.messages[1].reasoning_content, 'I already read the drop listener.')
    assert.equal(requests[1].body.messages[1].reasoning_content, undefined)
    assert.equal(requests[1].body.messages[1].content, 'I already read the drop listener.')
    assert.equal(requests[0].body.stream_options?.include_usage, true)

    // 同一端点的下一个请求直接走合并，不再先吃一次 400。
    const second = await requestChatCompletion(input(model, { onReasoningReplayDowngrade: () => assert.fail('no second downgrade expected') }))
    assert.equal(second.reasoningWire, 'merge')
    assert.equal(requests.length, 3)
    assert.equal(requests[2].body.messages[1].reasoning_content, undefined)
  })
})

test('an explicit field choice reports the refusal instead of silently rewriting it', async () => {
  const model = modelConfig({ id: 'field-1', model: 'field-model', baseUrl: 'https://field.test/v1', reasoningReplay: 'field' })
  await withFetch(
    () => refusal(),
    async (requests) => {
      await assert.rejects(
        () =>
          requestChatCompletion(
            input(model, {
              onReasoningReplayDowngrade: () => assert.fail('an explicit field choice must not downgrade'),
            }),
          ),
        /reasoning_content is not supported/,
      )
      // 不自动重发：一次请求就失败，交给用户去设置里改。
      assert.equal(requests.length, 1)
    },
  )
})
