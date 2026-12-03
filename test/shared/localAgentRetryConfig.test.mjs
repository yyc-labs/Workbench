import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { DEFAULT_LOCAL_AGENT_RETRY_CONFIG, normalizeLocalAgentConfig, normalizeLocalAgentRetryConfig } = loadTsModule('src/core/shared/localAgent/types.ts')
const { resolveRetryPolicy } = loadTsModule('src/core/electron/main/local-agent/providers/shared.ts')

test('retry config defaults and clamps', () => {
  assert.deepEqual(DEFAULT_LOCAL_AGENT_RETRY_CONFIG, { maxRetries: 2, intervalMs: 3000 })
  assert.deepEqual(normalizeLocalAgentConfig({}).retry, DEFAULT_LOCAL_AGENT_RETRY_CONFIG)
  assert.deepEqual(normalizeLocalAgentRetryConfig({ maxRetries: 99, intervalMs: 1 }), { maxRetries: 10, intervalMs: 1000 })
  assert.deepEqual(normalizeLocalAgentRetryConfig({ maxRetries: -3, intervalMs: 999999 }), { maxRetries: 0, intervalMs: 30000 })
  assert.deepEqual(normalizeLocalAgentRetryConfig({ maxRetries: 5, intervalMs: 8000 }), { maxRetries: 5, intervalMs: 8000 })
})

test('provider retry policy falls back to defaults and clamps', () => {
  assert.deepEqual(resolveRetryPolicy(undefined), { maxRetries: 2, intervalMs: 3000 })
  assert.deepEqual(resolveRetryPolicy({ maxRetries: 0, intervalMs: 1000 }), { maxRetries: 0, intervalMs: 1000 })
  assert.deepEqual(resolveRetryPolicy({ maxRetries: 50, intervalMs: 10 }), { maxRetries: 10, intervalMs: 1000 })
})
