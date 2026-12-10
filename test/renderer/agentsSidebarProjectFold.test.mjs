import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeAgentsSidebarFoldIds, readAgentsSidebarExpandedProjects, readAgentsSidebarFullThreadProjects, saveAgentsSidebarExpandedProjects, saveAgentsSidebarFullThreadProjects } = loadTsModule('src/core/renderer/pages/agents/agentsSidebarProjectFold.ts')

test('normalizeAgentsSidebarFoldIds：只留非空字符串、去重且保序', () => {
  assert.deepEqual(normalizeAgentsSidebarFoldIds(['a', 'b', 'a']), ['a', 'b'])
  assert.deepEqual(normalizeAgentsSidebarFoldIds(['  a  ', '', '  ']), ['a'])
  assert.deepEqual(normalizeAgentsSidebarFoldIds(['a', 42, null, {}, true]), ['a'])
})

test('normalizeAgentsSidebarFoldIds：非法输入按空列表处理', () => {
  assert.deepEqual(normalizeAgentsSidebarFoldIds(undefined), [])
  assert.deepEqual(normalizeAgentsSidebarFoldIds(null), [])
  assert.deepEqual(normalizeAgentsSidebarFoldIds('a'), [])
  assert.deepEqual(normalizeAgentsSidebarFoldIds({ 0: 'a' }), [])
  // Set / 迭代器不是存储里的形态（JSON 存的是数组），同样按非法处理
  assert.deepEqual(normalizeAgentsSidebarFoldIds(new Set(['a'])), [])
})

test('normalizeAgentsSidebarFoldIds：上限 500 条', () => {
  const many = Array.from({ length: 620 }, (_unused, index) => `p${index}`)
  assert.equal(normalizeAgentsSidebarFoldIds(many).length, 500)
})

test('没有 localStorage（node 环境）时读取为空、写入静默忽略', () => {
  assert.equal(typeof window, 'undefined')
  assert.deepEqual(readAgentsSidebarExpandedProjects(), [])
  assert.deepEqual(readAgentsSidebarFullThreadProjects(), [])
  assert.doesNotThrow(() => saveAgentsSidebarExpandedProjects(['a']))
  assert.doesNotThrow(() => saveAgentsSidebarFullThreadProjects(['a']))
})
