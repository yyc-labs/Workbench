import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { agentSlotProcessKey, parseAgentSlotProcessKey } = loadTsModule('src/core/shared/shellPool.ts')

test('agent slot keys round-trip', () => {
  assert.equal(agentSlotProcessKey('proj-1', 3), 'proj-1::agent::3')
  assert.deepEqual(parseAgentSlotProcessKey('proj-1::agent::3'), { projectId: 'proj-1', slotId: 3 })
  assert.deepEqual(parseAgentSlotProcessKey('my.proj::agent::12'), { projectId: 'my.proj', slotId: 12 })
})

test('agent slot parser rejects malformed keys', () => {
  assert.equal(parseAgentSlotProcessKey(''), null)
  assert.equal(parseAgentSlotProcessKey('proj-1'), null)
  assert.equal(parseAgentSlotProcessKey('::agent::1'), null)
  assert.equal(parseAgentSlotProcessKey('proj-1::agent::'), null)
  assert.equal(parseAgentSlotProcessKey('proj-1::agent::0'), null)
  assert.equal(parseAgentSlotProcessKey('proj-1::agent::1.5'), null)
  assert.equal(parseAgentSlotProcessKey('proj-1::float::1'), null)
})
