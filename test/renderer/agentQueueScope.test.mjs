import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { countQueuedByThread, joinAgentQueue, splitQueueByThread } = loadTsModule('src/core/renderer/pages/agent/agentQueue.ts')

function run(id, threadId, extra = {}) {
  return { id, threadId, title: `run-${id}`, model: 'model', modelName: 'Model', ...extra }
}

test('排队条数按会话算：项目里别的会话的排队不会算到当前会话头上', () => {
  const counts = countQueuedByThread({ p1: ['r1', 'r2', 'r3'], p2: ['r9'] }, { p1: [run('r1', 't1'), run('r2', 't1'), run('r3', 't2')], p2: [run('r9', 't9')] })
  assert.equal(counts.get('p1')?.get('t1'), 2)
  assert.equal(counts.get('p1')?.get('t2'), 1)
  assert.equal(counts.get('p2')?.get('t9'), 1)
})

test('拿不到 run 摘要的排队项回落到 runId，不挂到已有会话上', () => {
  const counts = countQueuedByThread({ p1: ['unknown'] }, { p1: [run('r1', 't1')] })
  assert.equal(counts.get('p1')?.get('unknown'), 1)
  assert.equal(counts.get('p1')?.get('t1'), undefined)
})

test('空队列、缺快照的项目不进结果', () => {
  const counts = countQueuedByThread({ p1: [], p2: undefined }, {})
  assert.equal(counts.size, 0)
})

test('按会话拆队列：本会话的直接列出，别的会话留给折叠行', () => {
  const entries = joinAgentQueue(['r1', 'r2', 'r3'], [run('r1', 't1'), run('r2', 't2'), run('r3', 't1')])
  const { mine, others } = splitQueueByThread(entries, 't1')
  assert.deepEqual(
    mine.map((entry) => entry.runId),
    ['r1', 'r3'],
  )
  assert.deepEqual(
    others.map((entry) => entry.runId),
    ['r2'],
  )
})

test('会话还没定下来（threadId 为空）时全部算其他会话', () => {
  const entries = joinAgentQueue(['r1'], [run('r1', 't1')])
  const split = splitQueueByThread(entries, null)
  assert.equal(split.mine.length, 0)
  assert.deepEqual(
    split.others.map((entry) => entry.runId),
    ['r1'],
  )
})
