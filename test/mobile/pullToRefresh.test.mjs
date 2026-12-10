import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { isAtScrollTop, isPullTriggered, PULL_MAX, PULL_THRESHOLD, pullProgress, resolvePullDistance } = loadTsModule('mobile/src/lib/pullToRefresh.ts')

test('往下拉才产生位移：往上滑恒为 0，跟手段内 1:1', () => {
  assert.equal(resolvePullDistance(-30), 0)
  assert.equal(resolvePullDistance(0), 0)
  assert.equal(resolvePullDistance(10), 10)
  assert.equal(resolvePullDistance(22), 22)
})

test('越过跟手段后按阻尼走，并且封顶在 PULL_MAX', () => {
  const mid = resolvePullDistance(100)
  // 22 + (100 - 22) * 0.42 —— 越拉越沉，但不会一步拉到顶。
  assert.equal(mid, 54.8)
  assert.ok(mid < PULL_MAX)
  assert.equal(resolvePullDistance(100000), PULL_MAX)
  // 设备给的坐标偶尔会是 NaN（多指切换），不能把 NaN 写进 CSS 变量。
  assert.equal(resolvePullDistance(Number.NaN), 0)
})

test('阈值两侧分别对应「松手同步」与「还没到」', () => {
  assert.equal(isPullTriggered(PULL_THRESHOLD - 0.1), false)
  assert.equal(isPullTriggered(PULL_THRESHOLD), true)
  assert.equal(isPullTriggered(Number.NaN), false)
})

test('进度落在 0..1，够阈值即满格', () => {
  assert.equal(pullProgress(0), 0)
  assert.equal(pullProgress(PULL_THRESHOLD / 2), 0.5)
  assert.equal(pullProgress(PULL_MAX), 1)
  assert.equal(pullProgress(Number.NaN), 0)
})

test('只有滚到顶才能下拉，scrollTop 的小数残差也算顶', () => {
  assert.equal(isAtScrollTop(0), true)
  assert.equal(isAtScrollTop(0.4), true)
  assert.equal(isAtScrollTop(12), false)
})
