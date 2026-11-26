import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { reduceRouteHistory, ROUTE_HISTORY_MAX_ENTRIES } = loadTsModule('src/core/renderer/lib/routeHistoryStack.ts')

const EMPTY = { entries: [], index: 0 }

function walk(...steps) {
  return steps.reduce((state, [pathname, kind]) => reduceRouteHistory(state, pathname, kind), EMPTY)
}

test('seeds the stack from the first location', () => {
  assert.deepEqual(reduceRouteHistory(EMPTY, '/', 'push'), { entries: ['/'], index: 0 })
})

test('pushes append across pages', () => {
  const state = walk(['/', 'push'], ['/learning', 'push'], ['/markdown', 'push'])
  assert.deepEqual(state, { entries: ['/', '/learning', '/markdown'], index: 2 })
})

test('a multi-step pop keeps the forward branch', () => {
  const state = walk(['/', 'push'], ['/learning', 'push'], ['/markdown', 'push'])
  assert.deepEqual(reduceRouteHistory(state, '/', 'pop'), { entries: ['/', '/learning', '/markdown'], index: 0 }, '后退两格只是移指针，forward 必须留给右滑')
})

test('pop walks forward again without touching the entries', () => {
  const steppedBack = reduceRouteHistory(walk(['/', 'push'], ['/learning', 'push'], ['/markdown', 'push']), '/', 'pop')
  assert.deepEqual(reduceRouteHistory(steppedBack, '/markdown', 'pop'), { entries: ['/', '/learning', '/markdown'], index: 2 })
})

test('replace-style pane switches overwrite the current entry only', () => {
  const state = walk(['/', 'push'], ['/project/p1/code', 'push'], ['/project/p1/aicommit', 'replace'], ['/project/p1/transcript', 'replace'])
  assert.deepEqual(state, { entries: ['/', '/project/p1/transcript'], index: 1 }, '面板互切不能凭空多出格')
})

test('replace keeps the forward branch so the history stays walkable', () => {
  const state = walk(['/', 'push'], ['/project/p1/code', 'push'], ['/learning', 'push'])
  const redirected = reduceRouteHistory({ entries: state.entries, index: 1 }, '/project/p1/transcript', 'replace')
  assert.deepEqual(redirected, { entries: ['/', '/project/p1/transcript', '/learning'], index: 1 })
  assert.deepEqual(reduceRouteHistory(redirected, '/learning', 'pop'), { entries: ['/', '/project/p1/transcript', '/learning'], index: 2 })
})

test('landing redirects replace the entry they came from', () => {
  assert.deepEqual(walk(['/', 'push'], ['/settings', 'push'], ['/settings/general', 'replace']), { entries: ['/', '/settings/general'], index: 1 })
  assert.deepEqual(walk(['/', 'push'], ['/project/p1', 'push'], ['/project/p1/code', 'replace']), { entries: ['/', '/project/p1/code'], index: 1 })
})

test('a same-path push grows the stack because the router does', () => {
  assert.deepEqual(reduceRouteHistory({ entries: ['/'], index: 0 }, '/', 'push'), { entries: ['/', '/'], index: 1 }, '按路径猜会把这一格吞掉，之后每一格位移都错位')
})

test('pop to a duplicated path picks the other copy', () => {
  assert.deepEqual(reduceRouteHistory({ entries: ['/', '/x', '/'], index: 2 }, '/', 'pop'), { entries: ['/', '/x', '/'], index: 0 })
})

test('pop for a path the stack never held leaves it untouched', () => {
  const state = { entries: ['/', '/learning'], index: 1 }
  assert.equal(reduceRouteHistory(state, '/markdown', 'pop'), state)
})

test('a new push truncates the forward branch', () => {
  const steppedBack = reduceRouteHistory(walk(['/', 'push'], ['/learning', 'push'], ['/markdown', 'push']), '/learning', 'pop')
  assert.deepEqual(reduceRouteHistory(steppedBack, '/settings/general', 'push'), { entries: ['/', '/learning', '/settings/general'], index: 2 })
})

test('keeps a bounded window and stays aligned with the router index', () => {
  const steps = []
  for (let i = 0; i < ROUTE_HISTORY_MAX_ENTRIES + 12; i++) steps.push([`/doc/${i}`, 'push'])
  const state = walk(...steps)
  assert.equal(state.entries.length, ROUTE_HISTORY_MAX_ENTRIES)
  assert.equal(state.index, ROUTE_HISTORY_MAX_ENTRIES - 1)
  assert.equal(state.entries[state.index], steps[steps.length - 1][0])
})
