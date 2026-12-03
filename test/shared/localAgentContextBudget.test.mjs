import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { resolveLocalAgentContextBudget } = loadTsModule('src/core/shared/localAgent/contextBudget.ts')

test('derives one effective budget from the nominal window', () => {
  assert.deepEqual(resolveLocalAgentContextBudget(1_000_000), { window: 1_000_000, usableTokens: 700_000, maxChars: 2_800_000 })
  assert.deepEqual(resolveLocalAgentContextBudget(32_000), { window: 32_000, usableTokens: 22_400, maxChars: 89_600 })
})

test('falls back to the default window and caps an absurd one', () => {
  assert.deepEqual(resolveLocalAgentContextBudget(undefined), { window: 200_000, usableTokens: 140_000, maxChars: 560_000 })
  assert.deepEqual(resolveLocalAgentContextBudget(0), { window: 200_000, usableTokens: 140_000, maxChars: 560_000 })
  assert.equal(resolveLocalAgentContextBudget(10_000_000).maxChars, 4_000_000)
})
