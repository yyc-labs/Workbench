import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeLocalAgentModel } = loadTsModule('src/core/shared/localAgent/types.ts')

test('supportsVision defaults to false for legacy model configs', () => {
  const model = normalizeLocalAgentModel({ id: 'm1', name: 'legacy', protocol: 'openai_chat', baseUrl: 'https://x', model: 'deepseek-chat' })
  assert.equal(model.supportsVision, false)
})

test('supportsVision is only enabled when explicitly true', () => {
  assert.equal(normalizeLocalAgentModel({ id: 'm2', protocol: 'openai_chat', baseUrl: 'https://x', model: 'vlm', supportsVision: true }).supportsVision, true)
  assert.equal(normalizeLocalAgentModel({ id: 'm3', protocol: 'openai_chat', baseUrl: 'https://x', model: 'vlm', supportsVision: 'yes' }).supportsVision, false)
})
