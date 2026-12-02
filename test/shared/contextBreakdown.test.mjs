import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { distributeContextTokens, estimateTextTokens } = loadTsModule('src/core/electron/main/local-agent/context-breakdown.ts')

test('estimateTextTokens treats CJK as one token and ASCII as a quarter', () => {
  assert.equal(estimateTextTokens('abcd'), 1)
  assert.equal(estimateTextTokens('中文'), 2)
  assert.equal(estimateTextTokens('a b'), 0.5)
})

test('distribution normalizes estimates to the real input tokens', () => {
  const result = distributeContextTokens({ systemPrompt: 100, tools: 50, messages: 800, currentInput: 50 }, 2000)
  assert.deepEqual(result, { inputTokens: 2000, systemPrompt: 200, tools: 100, messages: 1600, currentInput: 100, other: 0 })
})

test('rounding leftovers are folded into other so the sum never exceeds input tokens', () => {
  const result = distributeContextTokens({ systemPrompt: 1, tools: 1, messages: 1, currentInput: 1 }, 10)
  assert.equal(result.systemPrompt + result.tools + result.messages + result.currentInput + result.other, 10)
  assert.equal(result.other, 2)
})

test('zero usage or zero estimates produce an empty breakdown', () => {
  assert.deepEqual(distributeContextTokens({ systemPrompt: 10, tools: 10, messages: 10, currentInput: 10 }, 0), {
    inputTokens: 0,
    systemPrompt: 0,
    tools: 0,
    messages: 0,
    currentInput: 0,
    other: 0,
  })
})