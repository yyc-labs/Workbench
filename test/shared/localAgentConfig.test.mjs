import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeLocalAgentConfig } = loadTsModule('src/core/shared/localAgent/types.ts')
const { normalizeLocalAgentBrowserConfig } = loadTsModule('src/core/shared/browserAgent/types.ts')

test('subagent depth defaults to 2 and clamps to 0-6', () => {
  assert.equal(normalizeLocalAgentConfig({}).maxSubagentDepth, 2)
  assert.equal(normalizeLocalAgentConfig({ maxSubagentDepth: -5 }).maxSubagentDepth, 0)
  assert.equal(normalizeLocalAgentConfig({ maxSubagentDepth: 99 }).maxSubagentDepth, 6)
  assert.equal(normalizeLocalAgentConfig({ maxSubagentDepth: 3 }).maxSubagentDepth, 3)
})

test('subagent model id must reference an existing model', () => {
  const model = { id: 'm1', name: 'm1', protocol: 'openai_chat', baseUrl: 'https://example.test/v1', model: 'test' }
  assert.equal(normalizeLocalAgentConfig({ models: [model], subagentModelId: 'm1' }).subagentModelId, 'm1')
  assert.equal(normalizeLocalAgentConfig({ models: [model], subagentModelId: 'missing' }).subagentModelId, undefined)
})

test('subagent timeout defaults to 10 minutes and clamps to 1-60 minutes', () => {
  assert.equal(normalizeLocalAgentConfig({}).subagentTimeoutMs, 600_000)
  assert.equal(normalizeLocalAgentConfig({ subagentTimeoutMs: 1 }).subagentTimeoutMs, 60_000)
  assert.equal(normalizeLocalAgentConfig({ subagentTimeoutMs: 99_999_999 }).subagentTimeoutMs, 3_600_000)
  assert.equal(normalizeLocalAgentConfig({ subagentTimeoutMs: 120_000 }).subagentTimeoutMs, 120_000)
})

test('subagent max steps defaults to 60, allows 0 for unlimited and clamps to 200', () => {
  assert.equal(normalizeLocalAgentConfig({}).subagentMaxSteps, 60)
  assert.equal(normalizeLocalAgentConfig({ subagentMaxSteps: 0 }).subagentMaxSteps, 0)
  assert.equal(normalizeLocalAgentConfig({ subagentMaxSteps: -5 }).subagentMaxSteps, 0)
  assert.equal(normalizeLocalAgentConfig({ subagentMaxSteps: 99_999 }).subagentMaxSteps, 200)
  assert.equal(normalizeLocalAgentConfig({ subagentMaxSteps: 12.7 }).subagentMaxSteps, 12)
  assert.equal(normalizeLocalAgentConfig({ subagentMaxSteps: 'x' }).subagentMaxSteps, 60)
})

test('image limits default to 4 per message and 6 per run, allow 0 = unlimited per run and clamp to 100', () => {
  assert.equal(normalizeLocalAgentConfig({}).maxImagesPerMessage, 4)
  assert.equal(normalizeLocalAgentConfig({}).maxImagesPerRun, 6)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerMessage: 0 }).maxImagesPerMessage, 1)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerMessage: 99 }).maxImagesPerMessage, 10)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerMessage: 7 }).maxImagesPerMessage, 7)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerRun: 0 }).maxImagesPerRun, 0)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerRun: -3 }).maxImagesPerRun, 0)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerRun: 99 }).maxImagesPerRun, 99)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerRun: 100 }).maxImagesPerRun, 100)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerRun: 1000 }).maxImagesPerRun, 100)
  assert.equal(normalizeLocalAgentConfig({ maxImagesPerRun: 'x' }).maxImagesPerRun, 6)
})

test('context snapshot retention defaults to 12, uses -1 for unlimited and clamps', () => {
  assert.equal(normalizeLocalAgentConfig({}).maxContextsPerThread, 12)
  assert.equal(normalizeLocalAgentConfig({ maxContextsPerThread: -1 }).maxContextsPerThread, -1)
  assert.equal(normalizeLocalAgentConfig({ maxContextsPerThread: -3 }).maxContextsPerThread, -1)
  assert.equal(normalizeLocalAgentConfig({ maxContextsPerThread: 30 }).maxContextsPerThread, 30)
  assert.equal(normalizeLocalAgentConfig({ maxContextsPerThread: 9999 }).maxContextsPerThread, 200)
  assert.equal(normalizeLocalAgentConfig({ maxContextsPerThread: 'x' }).maxContextsPerThread, 12)
})

test('agent background process is disabled unless explicitly enabled', () => {
  assert.equal(normalizeLocalAgentConfig({}).enabled, false)
  assert.equal(normalizeLocalAgentConfig({ enabled: true }).enabled, true)
  assert.equal(normalizeLocalAgentConfig({ enabled: false }).enabled, false)
})

test('browser is enabled by default and only an explicit false disables it', () => {
  assert.equal(normalizeLocalAgentBrowserConfig(undefined).enabled, true)
  assert.equal(normalizeLocalAgentBrowserConfig({}).enabled, true)
  assert.equal(normalizeLocalAgentBrowserConfig({ enabled: false }).enabled, false)
  assert.equal(normalizeLocalAgentConfig({}).browser.enabled, true)
})
