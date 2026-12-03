import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildWireMessages } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')
const { buildAnthropicRequest } = loadTsModule('src/core/electron/main/local-agent/providers/anthropicMessages.ts')

function syntheticImageMessage() {
  return {
    role: 'user',
    content: '[Image read via read_image: logo.png (8×6)]',
    images: [{ path: 'C:/thread/attachments/img-1.png', mimeType: 'image/png', width: 8, height: 6 }],
    imageData: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }],
    synthetic: 'read_image',
  }
}

test('openai wire messages turn the synthetic image message into content blocks without leaking ui markers', () => {
  const wire = buildWireMessages([syntheticImageMessage()])
  assert.equal(wire.length, 1)
  assert.equal(wire[0].role, 'user')
  assert.ok(Array.isArray(wire[0].content))
  assert.equal(wire[0].content[0].type, 'text')
  assert.equal(wire[0].content[1].type, 'image_url')
  assert.equal(wire[0].content[1].image_url.url, 'data:image/png;base64,AAAA')
  assert.equal(wire[0].synthetic, undefined)
  assert.equal(wire[0].images, undefined)
  assert.equal(wire[0].imageData, undefined)
})

test('anthropic keeps tool_result then merges the synthetic image into the same user turn', () => {
  const messages = [{ role: 'user', content: 'look at the logo' }, { role: 'assistant', content: ' ', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_image', arguments: '{"path":"logo.png"}' } }] }, { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' }, syntheticImageMessage()]
  const body = buildAnthropicRequest({ model: { id: 'm', name: 'm', protocol: 'anthropic_messages', baseUrl: '.', model: 'm' }, messages, tools: [], signal: new AbortController().signal })
  assert.equal(body.messages.length, 3)
  const last = body.messages[2]
  assert.equal(last.role, 'user')
  const types = last.content.map((item) => item.type)
  assert.ok(types.includes('tool_result'))
  assert.ok(types.includes('image'))
  const image = last.content.find((item) => item.type === 'image')
  assert.equal(image.source.type, 'base64')
  assert.equal(image.source.data, 'AAAA')
  assert.ok(!JSON.stringify(body).includes('synthetic'))
})
