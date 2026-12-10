import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { orderThreadsByRecency, orderThreadsByStart, threadOrderTime } = loadTsModule('mobile/src/lib/threadOrder.ts')

const done = (id, updatedAt) => ({ id, projectId: 'p-a', status: 'success', updatedAt })
const running = (id, startedAt, updatedAt) => ({ id, projectId: 'p-a', status: 'running', activeRunStartedAt: startedAt, updatedAt })
const ids = (threads) => threads.map((thread) => thread.id)

test('运行中的会话用开跑时间当基准，不跟着状态事件刷新的 updatedAt 走', () => {
  const first = running('a', 300, 900)
  const second = running('b', 100, 500)
  assert.equal(threadOrderTime(first), 300)
  assert.equal(threadOrderTime(second), 100)
  assert.deepEqual(ids(orderThreadsByRecency([first, second])), ['a', 'b'])
  // 两条都收到事件、updatedAt 各自被顶到当下（先后还不一样）：顺序仍然不变
  const bumpedFirst = running('a', 300, 1200)
  const bumpedSecond = running('b', 100, 1400)
  assert.deepEqual(ids(orderThreadsByRecency([bumpedSecond, bumpedFirst])), ['a', 'b'])
})

test('并行会话的开跑时间相同也能得到确定顺序', () => {
  const left = running('b', 200, 900)
  const right = running('a', 200, 800)
  assert.deepEqual(ids(orderThreadsByRecency([left, right])), ['a', 'b'])
})

test('运行中的会话不会被顶到比「开跑之后才结束」的会话更前', () => {
  const threads = [running('a', 200, 700), done('b', 500)]
  assert.deepEqual(ids(orderThreadsByRecency(threads)), ['b', 'a'])
})

test('跑完（状态回到终态）才按真实更新时间落位', () => {
  const before = [running('a', 200, 200), done('b', 500)]
  assert.deepEqual(ids(orderThreadsByRecency(before)), ['b', 'a'])
  const after = [done('a', 900), done('b', 500)]
  assert.deepEqual(ids(orderThreadsByRecency(after)), ['a', 'b'])
})

test('拿不到开跑时间的旧缓存退回 updatedAt，顺序同样确定', () => {
  const threads = [{ id: 'a', status: 'running', updatedAt: 700 }, { id: 'b', status: 'success', updatedAt: 500 }]
  assert.deepEqual(ids(orderThreadsByRecency(threads)), ['a', 'b'])
  assert.deepEqual(ids(orderThreadsByRecency([...threads].reverse())), ['a', 'b'])
})

test('运行卡片按开跑先后排列，缺开跑时间时用创建时间', () => {
  const threads = [running('c', 300, 900), running('a', 100, 400), { id: 'b', status: 'running', createdAt: 200, updatedAt: 500 }]
  assert.deepEqual(ids(orderThreadsByStart(threads)), ['a', 'b', 'c'])
  // 元素顺序不同的同一份数据排出来一样
  assert.deepEqual(ids(orderThreadsByStart([...threads].reverse())), ['a', 'b', 'c'])
})

test('没有时间字段的会话不会互相抢位，按 id 兜底', () => {
  const threads = [{ id: 'b', status: 'running' }, { id: 'a', status: 'queued' }]
  assert.deepEqual(ids(orderThreadsByRecency(threads)), ['a', 'b'])
})