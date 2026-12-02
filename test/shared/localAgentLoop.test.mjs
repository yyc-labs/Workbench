import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { runLocalAgentLoop } = loadTsModule('src/core/electron/main/local-agent/react-loop.ts')

function baseOptions(overrides) {
  const journaled = []
  return {
    journaled,
    options: {
      projectId: 'p1',
      runId: 'r1',
      projectPath: '.',
      locale: 'en-US',
      model: { id: 'm1', name: 'm1', protocol: 'openai_chat', baseUrl: 'https://example.test/v1', model: 'test-model' },
      getMaxSteps: () => 10,
      maxFileWriteBytes: 1024,
      commandPolicy: 'ask',
      exclusions: { directories: [], files: [] },
      wslDistro: 'Ubuntu',
      systemPrompt: 'system',
      userPrompt: 'user',
      signal: new AbortController().signal,
      emitMessage: async () => undefined,
      updateMessage: async () => undefined,
      emitMessagePreview: () => undefined,
      setStatus: async () => undefined,
      journal: async (type, data) => {
        journaled.push({ type, data })
      },
      requestApproval: async () => false,
      callAppTool: async () => ({ ok: true, summary: '' }),
      recordChange: async () => undefined,
      ...overrides,
    },
  }
}

test('reaching the step limit soft-stops with max-steps instead of failing', async () => {
  const { journaled, options } = baseOptions({ getMaxSteps: () => 0 })
  assert.equal(await runLocalAgentLoop(options), 'max-steps')
  assert.equal(journaled.at(-1).type, 'run.max-steps')
  assert.deepEqual(journaled.at(-1).data, { step: 0, maxSteps: 0 })
})

test('an aborted signal stops as cancelled before calling the model', async () => {
  const controller = new AbortController()
  controller.abort()
  const { options } = baseOptions({ signal: controller.signal })
  assert.equal(await runLocalAgentLoop(options), 'cancelled')
})