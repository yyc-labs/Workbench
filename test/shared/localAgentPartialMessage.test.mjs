import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { appendPartialAssistantMessage } = loadTsModule('src/core/electron/main/local-agent/partial-message.ts')

test('cancelled partial output is appended so the context snapshot matches what the user saw', () => {
  const messages = [{ role: 'user', content: 'hi' }]
  assert.equal(appendPartialAssistantMessage(messages, { content: '', reasoning: '  ' }), false)
  assert.equal(messages.length, 1)

  assert.equal(appendPartialAssistantMessage(messages, { content: '', reasoning: '想一想' }), true)
  assert.deepEqual(messages.at(-1), { role: 'assistant', content: '', reasoning: '想一想' })

  assert.equal(appendPartialAssistantMessage(messages, { content: '部分正文', reasoning: '  ' }), true)
  assert.deepEqual(messages.at(-1), { role: 'assistant', content: '部分正文' })

  assert.equal(appendPartialAssistantMessage(messages, { content: '正文', reasoning: '推理' }), true)
  assert.deepEqual(messages.at(-1), { role: 'assistant', content: '正文', reasoning: '推理' })
})
