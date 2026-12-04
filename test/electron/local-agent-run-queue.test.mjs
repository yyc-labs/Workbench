import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { findRunnableQueueIndex } = loadTsModule('src/core/electron/main/local-agent/run-queue.ts')

test('picks the first queued run whose thread is idle', () => {
  const threads = new Map([
    ['a1', 'thread-a'],
    ['b1', 'thread-b'],
    ['a2', 'thread-a'],
  ])
  const active = new Set(['thread-a'])
  assert.equal(
    findRunnableQueueIndex(['a1', 'a2', 'b1'], active, (runId) => threads.get(runId)),
    2,
  )
})

test('keeps queue order when every thread is idle', () => {
  const threads = new Map([
    ['a1', 'thread-a'],
    ['b1', 'thread-b'],
  ])
  assert.equal(
    findRunnableQueueIndex(['a1', 'b1'], new Set(), (runId) => threads.get(runId)),
    0,
  )
})

test('returns -1 when every thread already has an active run', () => {
  const threads = new Map([
    ['a1', 'thread-a'],
    ['b1', 'thread-b'],
  ])
  assert.equal(
    findRunnableQueueIndex(['b1', 'a1'], new Set(['thread-a', 'thread-b']), (runId) => threads.get(runId)),
    -1,
  )
})

test('treats unknown thread ownership as runnable', () => {
  assert.equal(
    findRunnableQueueIndex(['legacy'], new Set(['thread-a']), () => undefined),
    0,
  )
})
