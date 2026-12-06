import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeLocalAgentModel, resolveLocalAgentReasoningReplay } = loadTsModule('src/core/shared/localAgent/types.ts')

function model(overrides) {
  return { id: 'm1', protocol: 'openai_chat', baseUrl: 'https://x', model: 'deepseek-chat', ...overrides }
}

test('reasoningReplay falls back to the field mode for configs that never set it', () => {
  const legacy = normalizeLocalAgentModel(model({}))
  assert.equal(legacy.reasoningReplay, undefined)
  assert.equal(resolveLocalAgentReasoningReplay(legacy), 'field')
})

test('reasoningReplay keeps only the four known values', () => {
  for (const value of ['field', 'merge', 'auto', 'drop']) {
    assert.equal(normalizeLocalAgentModel(model({ reasoningReplay: value })).reasoningReplay, value)
    assert.equal(resolveLocalAgentReasoningReplay({ reasoningReplay: value }), value)
  }
  // 拼错的值不静默生效：丢掉后按默认的 field 处理。
  assert.equal(normalizeLocalAgentModel(model({ reasoningReplay: 'merged' })).reasoningReplay, undefined)
  assert.equal(normalizeLocalAgentModel(model({ reasoningReplay: true })).reasoningReplay, undefined)
})
