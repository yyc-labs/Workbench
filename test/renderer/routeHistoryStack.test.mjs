import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { reduceRouteHistory, ROUTE_HISTORY_MAX_ENTRIES } = loadTsModule('src/core/renderer/lib/routeHistoryStack.ts')

const EMPTY = { entries: [], keys: [], index: 0 }

function walk(...steps) {
  return steps.reduce((state, [pathname, kind, key]) => reduceRouteHistory(state, pathname, kind, key), EMPTY)
}

test('seeds the stack from the first location', () => {
  assert.deepEqual(reduceRouteHistory(EMPTY, '/', 'push', 'k0'), { entries: ['/'], keys: ['k0'], index: 0 })
})

test('pushes append across pages', () => {
  const state = walk(['/', 'push', 'k0'], ['/learning', 'push', 'k1'], ['/markdown', 'push', 'k2'])
  assert.deepEqual(state, { entries: ['/', '/learning', '/markdown'], keys: ['k0', 'k1', 'k2'], index: 2 })
})

test('a multi-step pop keeps the forward branch', () => {
  const state = walk(['/', 'push', 'k0'], ['/learning', 'push', 'k1'], ['/markdown', 'push', 'k2'])
  assert.deepEqual(reduceRouteHistory(state, '/', 'pop', 'k0'), { entries: ['/', '/learning', '/markdown'], keys: ['k0', 'k1', 'k2'], index: 0 }, '后退两格只是移指针，forward 必须留给右滑')
})

test('pop walks forward again without touching the entries', () => {
  const steppedBack = reduceRouteHistory(walk(['/', 'push', 'k0'], ['/learning', 'push', 'k1'], ['/markdown', 'push', 'k2']), '/', 'pop', 'k0')
  assert.deepEqual(reduceRouteHistory(steppedBack, '/markdown', 'pop', 'k2'), { entries: ['/', '/learning', '/markdown'], keys: ['k0', 'k1', 'k2'], index: 2 })
})

test('replace-style pane switches overwrite the current entry only', () => {
  const state = walk(['/', 'push', 'k0'], ['/project/p1/code', 'push', 'k1'], ['/project/p1/aicommit', 'replace', 'k2'], ['/project/p1/transcript', 'replace', 'k3'])
  assert.deepEqual(state, { entries: ['/', '/project/p1/transcript'], keys: ['k0', 'k3'], index: 1 }, '面板互切不能凭空多出格')
})

test('replace with the same pathname still refreshes the key', () => {
  const state = walk(['/', 'push', 'k0'], ['/learning', 'push', 'k1'])
  assert.deepEqual(reduceRouteHistory(state, '/learning', 'replace', 'k1b'), { entries: ['/', '/learning'], keys: ['k0', 'k1b'], index: 1 })
})

test('replace keeps the forward branch so the history stays walkable', () => {
  const state = walk(['/', 'push', 'k0'], ['/project/p1/code', 'push', 'k1'], ['/learning', 'push', 'k2'])
  const redirected = reduceRouteHistory({ entries: state.entries, keys: state.keys, index: 1 }, '/project/p1/transcript', 'replace', 'k1b')
  assert.deepEqual(redirected, { entries: ['/', '/project/p1/transcript', '/learning'], keys: ['k0', 'k1b', 'k2'], index: 1 })
  assert.deepEqual(reduceRouteHistory(redirected, '/learning', 'pop', 'k2'), { entries: ['/', '/project/p1/transcript', '/learning'], keys: ['k0', 'k1b', 'k2'], index: 2 })
})

test('landing redirects replace the entry they came from', () => {
  assert.deepEqual(walk(['/', 'push', 'k0'], ['/settings', 'push', 'k1'], ['/settings/general', 'replace', 'k2']), { entries: ['/', '/settings/general'], keys: ['k0', 'k2'], index: 1 })
  assert.deepEqual(walk(['/', 'push', 'k0'], ['/project/p1', 'push', 'k1'], ['/project/p1/code', 'replace', 'k2']), { entries: ['/', '/project/p1/code'], keys: ['k0', 'k2'], index: 1 })
})

test('a same-path push grows the stack because the router does', () => {
  assert.deepEqual(reduceRouteHistory({ entries: ['/'], keys: ['k0'], index: 0 }, '/', 'push', 'k1'), { entries: ['/', '/'], keys: ['k0', 'k1'], index: 1 }, '按路径猜会把这一格吞掉，之后每一格位移都错位')
})

test('pop locates the landed entry by router key when the path appears twice', () => {
  const state = walk(['/', 'push', 'k0'], ['/project/a/code', 'push', 'k1'], ['/project/b/code', 'push', 'k2'], ['/project/a/code', 'push', 'k3'])
  const steppedBack = reduceRouteHistory(state, '/project/b/code', 'pop', 'k2')
  assert.deepEqual(steppedBack, { entries: state.entries, keys: state.keys, index: 2 })
  // 前进回到第二次访问的 A：旧实现按最近路径会错落到 index 1，导致后续所有 delta 偏移。
  assert.deepEqual(reduceRouteHistory(steppedBack, '/project/a/code', 'pop', 'k3'), { entries: state.entries, keys: state.keys, index: 3 })
})

test('pop back to an earlier duplicate path picks that exact entry', () => {
  const state = walk(['/', 'push', 'k0'], ['/x', 'push', 'k1'], ['/', 'push', 'k2'], ['/y', 'push', 'k3'])
  assert.deepEqual(reduceRouteHistory(state, '/', 'pop', 'k0'), { entries: ['/', '/x', '/', '/y'], keys: ['k0', 'k1', 'k2', 'k3'], index: 0 })
})

test('pop onto the same entry keeps state identity', () => {
  const state = walk(['/', 'push', 'k0'], ['/learning', 'push', 'k1'])
  assert.equal(reduceRouteHistory(state, '/learning', 'pop', 'k1'), state)
})

test('pop for a key outside the window rebases to the current page', () => {
  const state = { entries: ['/', '/learning'], keys: ['k0', 'k1'], index: 1 }
  assert.deepEqual(reduceRouteHistory(state, '/markdown', 'pop', 'foreign'), { entries: ['/markdown'], keys: ['foreign'], index: 0 })
})

test('a new push truncates the forward branch', () => {
  const steppedBack = reduceRouteHistory(walk(['/', 'push', 'k0'], ['/learning', 'push', 'k1'], ['/markdown', 'push', 'k2']), '/learning', 'pop', 'k1')
  assert.deepEqual(reduceRouteHistory(steppedBack, '/settings/general', 'push', 'k3'), { entries: ['/', '/learning', '/settings/general'], keys: ['k0', 'k1', 'k3'], index: 2 })
})

test('keeps a bounded window and stays aligned with the router index', () => {
  const steps = []
  for (let i = 0; i < ROUTE_HISTORY_MAX_ENTRIES + 12; i++) steps.push([`/doc/${i}`, 'push', `k${i}`])
  const state = walk(...steps)
  assert.equal(state.entries.length, ROUTE_HISTORY_MAX_ENTRIES)
  assert.equal(state.keys.length, ROUTE_HISTORY_MAX_ENTRIES)
  assert.equal(state.index, ROUTE_HISTORY_MAX_ENTRIES - 1)
  assert.equal(state.entries[state.index], steps[steps.length - 1][0])
  assert.equal(state.keys[state.index], steps[steps.length - 1][2])
  assert.equal(state.keys[0], 'k12')
})
