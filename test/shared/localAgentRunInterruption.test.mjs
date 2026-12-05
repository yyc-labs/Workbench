import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { parseLocalAgentRunInterruption, serializeLocalAgentRunInterruption } = loadTsModule('src/core/shared/localAgent/runLifecycle.ts')

test('round-trips serialized interruption reasons', () => {
  const appRestart = serializeLocalAgentRunInterruption({ kind: 'app-restart' })
  assert.deepEqual(parseLocalAgentRunInterruption(appRestart), { kind: 'app-restart' })

  const workerExit = serializeLocalAgentRunInterruption({ kind: 'worker-exit', code: 1 })
  assert.deepEqual(parseLocalAgentRunInterruption(workerExit), { kind: 'worker-exit', code: 1 })

  const agentDisabled = serializeLocalAgentRunInterruption({ kind: 'agent-disabled' })
  assert.deepEqual(parseLocalAgentRunInterruption(agentDisabled), { kind: 'agent-disabled' })
})

test('still recognizes legacy english messages in stored runs', () => {
  assert.deepEqual(parseLocalAgentRunInterruption('Interrupted by app restart.'), { kind: 'app-restart' })
  assert.deepEqual(parseLocalAgentRunInterruption('Agent worker exited unexpectedly (code 3221225477).'), { kind: 'worker-exit', code: 3221225477 })
})

test('leaves unrelated failures untouched', () => {
  assert.equal(parseLocalAgentRunInterruption(null), null)
  assert.equal(parseLocalAgentRunInterruption('Upstream returned 500.'), null)
})
