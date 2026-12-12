import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { groupRouteHistory } = loadTsModule('src/core/renderer/lib/routeHistoryGroups.ts')

function history(entries, index) {
  return { entries, index }
}

test('同一项目跨面板合并，代表格取最近一次', () => {
  const groups = groupRouteHistory(history(['/', '/project/a/code', '/project/a/requirements', '/learning', '/project/a/code'], 4))
  const project = groups.projects.find((group) => group.ref === 'a')
  assert.equal(project.visitCount, 3)
  assert.equal(project.latestIndex, 4)
  assert.equal(project.containsCurrent, true)
  assert.deepEqual(
    project.entries.map((entry) => entry.path),
    ['/project/a/code', '/project/a/requirements'],
  )
  assert.equal(project.entries[0].visitCount, 2)
  assert.deepEqual(groups.pages.map((group) => group.ref).sort(), ['/', '/learning'])
  assert.equal(groups.totalVisits, 5)
})

test('当前组代表格指向当前格，不跳自己', () => {
  const groups = groupRouteHistory(history(['/project/a/code', '/learning', '/project/a/requirements'], 0))
  const project = groups.projects.find((group) => group.ref === 'a')
  assert.equal(project.containsCurrent, true)
  assert.equal(project.latestIndex, 0)
})

test('组内全在前进段时取最靠近当前的一格', () => {
  const groups = groupRouteHistory(history(['/learning', '/project/b/code', '/project/b/requirements'], 0))
  const project = groups.projects.find((group) => group.ref === 'b')
  assert.equal(project.containsCurrent, false)
  assert.equal(project.latestIndex, 1)
})

test('非当前组前后都有记录时取最近一次', () => {
  const groups = groupRouteHistory(history(['/project/a/code', '/learning', '/project/a/requirements'], 1))
  const project = groups.projects.find((group) => group.ref === 'a')
  assert.equal(project.containsCurrent, false)
  assert.equal(project.latestIndex, 2)
})

test('页面组按 pathname 合并计次', () => {
  const groups = groupRouteHistory(history(['/learning', '/', '/learning'], 1))
  const learning = groups.pages.find((group) => group.ref === '/learning')
  assert.equal(learning.visitCount, 2)
  assert.equal(learning.containsCurrent, false)
  assert.equal(learning.latestIndex, 2)
})

test('空历史返回空分组', () => {
  const groups = groupRouteHistory(history([], 0))
  assert.deepEqual(groups.projects, [])
  assert.deepEqual(groups.pages, [])
  assert.equal(groups.totalVisits, 0)
})
