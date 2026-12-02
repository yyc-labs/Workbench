import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const lifecycle = loadTsModule('src/core/shared/localAgent/runLifecycle.ts')
const { canLocalAgentTransition, assertLocalAgentTransition, isTerminalLocalAgentStatus, isActiveLocalAgentStatus, shouldAdvanceQueueOnTransition, canSteerLocalAgentRun, canCancelLocalAgentRun, LocalAgentTransitionError } = lifecycle

test('terminal and active status sets never overlap and queued belongs to neither', () => {
  const all = ['queued', 'running', 'waiting-approval', 'retrying', 'success', 'failed', 'cancelled', 'undone', 'stalled']
  for (const status of all) {
    assert.equal(isTerminalLocalAgentStatus(status) && isActiveLocalAgentStatus(status), false, `status ${status} cannot be both terminal and active`)
  }
  assert.equal(isTerminalLocalAgentStatus('queued'), false)
  assert.equal(isActiveLocalAgentStatus('queued'), false)
  assert.equal(isActiveLocalAgentStatus('waiting-approval'), true, 'waiting-approval must occupy a slot')
  assert.equal(isActiveLocalAgentStatus('retrying'), true)
})

test('queued items may only leave via running or a terminal state', () => {
  assert.equal(canLocalAgentTransition('queued', 'running'), true)
  assert.equal(canLocalAgentTransition('queued', 'cancelled'), true)
  assert.equal(canLocalAgentTransition('queued', 'failed'), true)
  assert.equal(canLocalAgentTransition('queued', 'success'), false)
  assert.equal(canLocalAgentTransition('queued', 'waiting-approval'), false)
})

test('active states keep the documented transitions and terminal states only lead to undone', () => {
  for (const from of ['running', 'waiting-approval', 'retrying']) {
    assert.equal(canLocalAgentTransition(from, 'waiting-approval'), true)
    assert.equal(canLocalAgentTransition(from, 'success'), true)
    assert.equal(canLocalAgentTransition(from, 'failed'), true)
    assert.equal(canLocalAgentTransition(from, 'cancelled'), true)
    assert.equal(canLocalAgentTransition(from, 'stalled'), true)
    assert.equal(canLocalAgentTransition(from, 'queued'), false)
    assert.equal(canLocalAgentTransition('success', 'undone'), true)
    assert.equal(canLocalAgentTransition('failed', 'undone'), true)
    assert.equal(canLocalAgentTransition('stalled', 'undone'), true)
    assert.equal(canLocalAgentTransition('undone', 'running'), false)
  }
  assert.equal(canLocalAgentTransition('running', 'running'), true, 'same-status step updates stay legal')
})

test('assertLocalAgentTransition throws on illegal moves only', () => {
  assert.doesNotThrow(() => assertLocalAgentTransition('running', 'waiting-approval'))
  assert.throws(() => assertLocalAgentTransition('success', 'running'), LocalAgentTransitionError)
})

test('queue advancement fires only on a real slot release', () => {
  assert.equal(shouldAdvanceQueueOnTransition('running', 'success'), true)
  assert.equal(shouldAdvanceQueueOnTransition('waiting-approval', 'cancelled'), true)
  assert.equal(shouldAdvanceQueueOnTransition('retrying', 'failed'), true)
  assert.equal(shouldAdvanceQueueOnTransition('queued', 'cancelled'), false, 'a withdrawn queued item never held a slot')
  assert.equal(shouldAdvanceQueueOnTransition('running', 'waiting-approval'), false)
  assert.equal(shouldAdvanceQueueOnTransition('success', 'undone'), false)
})

test('steering is accepted while active and rejected once finalizing or terminal', () => {
  assert.equal(canSteerLocalAgentRun('running', 'model-streaming'), true)
  assert.equal(canSteerLocalAgentRun('running', 'tool-executing'), true)
  assert.equal(canSteerLocalAgentRun('waiting-approval', null), true, 'injecting while waiting for approval must not be lost')
  assert.equal(canSteerLocalAgentRun('running', 'finalizing'), false)
  assert.equal(canSteerLocalAgentRun('success', null), false)
  assert.equal(canSteerLocalAgentRun('queued', null), false)
})

test('cancellation covers active runs and queued items', () => {
  assert.equal(canCancelLocalAgentRun('running'), true)
  assert.equal(canCancelLocalAgentRun('queued'), true)
  assert.equal(canCancelLocalAgentRun('success'), false)
  assert.equal(canCancelLocalAgentRun('undone'), false)
})
