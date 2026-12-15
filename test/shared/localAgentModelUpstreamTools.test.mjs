import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeLocalAgentModel } = loadTsModule('src/core/shared/localAgent/types.ts')

test('upstreamTools defaults to false for legacy model configs', () => {
  const model = normalizeLocalAgentModel({ id: 'm1', name: 'legacy', protocol: 'anthropic_messages', baseUrl: 'https://x', model: 'qwen4-max' })
  assert.equal(model.upstreamTools, false)
})

test('upstreamTools is only enabled when explicitly true', () => {
  assert.equal(normalizeLocalAgentModel({ id: 'm2', protocol: 'anthropic_messages', baseUrl: 'https://x', model: 'qwen4-max', upstreamTools: true }).upstreamTools, true)
  assert.equal(normalizeLocalAgentModel({ id: 'm3', protocol: 'anthropic_messages', baseUrl: 'https://x', model: 'qwen4-max', upstreamTools: 'yes' }).upstreamTools, false)
})

test('openai_responses protocol is preserved and unknown protocols fall back to openai_chat', () => {
  assert.equal(normalizeLocalAgentModel({ id: 'm4', protocol: 'openai_responses', baseUrl: 'https://x', model: 'qwen4-max' }).protocol, 'openai_responses')
  assert.equal(normalizeLocalAgentModel({ id: 'm5', protocol: 'unknown', baseUrl: 'https://x', model: 'qwen4-max' }).protocol, 'openai_chat')
})
