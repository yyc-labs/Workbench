import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { applyQueueCountsToThreads, queueItemsOfOtherThreads, queueItemsOfThread } = loadTsModule('mobile/src/lib/queueCounts.ts')

const thread = (id, projectId, extra = {}) => ({ id, projectId, title: `thread-${id}`, status: 'running', updatedAt: 1, ...extra })
const item = (runId, threadId) => ({ runId, ...(threadId === undefined ? {} : { threadId }) })

test('排队条数只写进对应会话，同项目其它会话归零', () => {
  const threads = [thread('t1', 'p1', { queuedCount: 3 }), thread('t2', 'p1', { queuedCount: 2 }), thread('t9', 'p2', { queuedCount: 1 })]
  const next = applyQueueCountsToThreads(threads, 'p1', [item('r1', 't1'), item('r2', 't1')])
  assert.equal(next[0].queuedCount, 2)
  assert.equal(next[1].queuedCount, 0)
  // 别的项目不归这次刷新管，原样保留。
  assert.equal(next[2].queuedCount, 1)
})

test('队列里已经没有的会话归零，不留旧角标', () => {
  const next = applyQueueCountsToThreads([thread('t1', 'p1', { queuedCount: 2 })], 'p1', [])
  assert.equal(next[0].queuedCount, 0)
})

test('条数没变时返回原数组，避免多余的整页重渲染', () => {
  const threads = [thread('t1', 'p1', { queuedCount: 1 })]
  assert.equal(applyQueueCountsToThreads(threads, 'p1', [item('r1', 't1')]), threads)
})

test('没带归属会话的排队项不算进任何会话', () => {
  const next = applyQueueCountsToThreads([thread('t1', 'p1', { queuedCount: 2 })], 'p1', [item('r1', undefined)])
  assert.equal(next[0].queuedCount, 0)
})

test('按会话拆队列项：本会话与其他会话各归各位', () => {
  const items = [item('r1', 't1'), item('r2', 't2'), item('r3', 't1'), item('r4', undefined)]
  assert.deepEqual(
    queueItemsOfThread(items, 't1').map((entry) => entry.runId),
    ['r1', 'r3'],
  )
  assert.deepEqual(
    queueItemsOfOtherThreads(items, 't1').map((entry) => entry.runId),
    ['r2', 'r4'],
  )
})
