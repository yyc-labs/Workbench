import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { PendingSendMirror } = loadTsModule('src/core/electron/main/local-agent/pending-send-mirror.ts')

const entry = (threadId, count, projectId = 'p1') => ({ projectId, threadId, count })

test('首次上报把所有会话都当成变化', () => {
  const mirror = new PendingSendMirror()
  const changed = mirror.setSnapshot(1, [entry('t1', 2), entry('t2', 1)])
  assert.deepEqual(
    changed.sort((a, b) => a.threadId.localeCompare(b.threadId)),
    [entry('t1', 2), entry('t2', 1)],
  )
  assert.equal(mirror.countOf('p1', 't1'), 2)
})

test('条数没变的会话不重复上报', () => {
  const mirror = new PendingSendMirror()
  mirror.setSnapshot(1, [entry('t1', 2)])
  assert.deepEqual(mirror.setSnapshot(1, [entry('t1', 2)]), [])
})

test('会话从队列里清空时回报 count=0', () => {
  const mirror = new PendingSendMirror()
  mirror.setSnapshot(1, [entry('t1', 2)])
  assert.deepEqual(mirror.setSnapshot(1, []), [entry('t1', 0)])
  assert.equal(mirror.countOf('p1', 't1'), 0)
})

test('多窗口按会话相加，某个窗口清空后回落到剩下的那个', () => {
  const mirror = new PendingSendMirror()
  mirror.setSnapshot(1, [entry('t1', 2)])
  assert.deepEqual(mirror.setSnapshot(2, [entry('t1', 1)]), [entry('t1', 3)])
  assert.equal(mirror.countOf('p1', 't1'), 3)
  assert.deepEqual(mirror.setSnapshot(1, []), [entry('t1', 1)])
  assert.equal(mirror.countOf('p1', 't1'), 1)
})

test('窗口销毁后它的那一份不再计入', () => {
  const mirror = new PendingSendMirror()
  mirror.setSnapshot(1, [entry('t1', 2)])
  mirror.setSnapshot(2, [entry('t2', 1)])
  assert.deepEqual(mirror.clear(1), [entry('t1', 0)])
  assert.equal(mirror.countOf('p1', 't1'), 0)
  assert.equal(mirror.countOf('p1', 't2'), 1)
  assert.equal(mirror.senderCount, 1)
})

test('非法条目与非正条数直接忽略，不进镜像', () => {
  const mirror = new PendingSendMirror()
  const changed = mirror.setSnapshot(1, [entry('t1', 0), entry('t2', -3), { projectId: '', threadId: 't3', count: 1 }, null])
  assert.deepEqual(changed, [])
  assert.equal(mirror.senderCount, 0)
})
