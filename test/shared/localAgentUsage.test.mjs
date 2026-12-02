import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { accumulateLocalAgentUsage } = loadTsModule('src/core/shared/localAgent/types.ts')

test('accumulateLocalAgentUsage sums tokens across calls', () => {
  const first = accumulateLocalAgentUsage(undefined, { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60, reasoningTokens: 5, cacheWriteInputTokens: 30 })
  assert.deepEqual(first, { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60, reasoningTokens: 5, cacheWriteInputTokens: 30, calls: 1 })

  const second = accumulateLocalAgentUsage(first, { inputTokens: 300, outputTokens: 40 })
  assert.deepEqual(second, { inputTokens: 400, outputTokens: 60, cachedInputTokens: 60, reasoningTokens: 5, cacheWriteInputTokens: 30, calls: 2 })
})