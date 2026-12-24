import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    removeItem: (key) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
  }
}

globalThis.window = {
  localStorage: createMemoryStorage(),
}

const { projectSidebarCollapsedKey, readProjectSidebarCollapsed } = loadTsModule('src/core/renderer/components/project-sidebar/useProjectSidebar.ts')

const BASE_CODE_KEY = 'app:code-left-sidebar-collapsed'

test('projectSidebarCollapsedKey：缺省/空白作用域沿用全局面板键，传入作用域按项目隔离', () => {
  assert.equal(projectSidebarCollapsedKey('code'), BASE_CODE_KEY)
  assert.equal(projectSidebarCollapsedKey('code', '   '), BASE_CODE_KEY)
  assert.equal(projectSidebarCollapsedKey('code', 'p1'), `${BASE_CODE_KEY}:p1`)
  assert.notEqual(projectSidebarCollapsedKey('code', 'p1'), projectSidebarCollapsedKey('code', 'p2'))
})

test('readProjectSidebarCollapsed：按项目作用域互不影响', () => {
  window.localStorage.clear()
  window.localStorage.setItem(projectSidebarCollapsedKey('code', 'p1'), '1')
  window.localStorage.setItem(projectSidebarCollapsedKey('code', 'p2'), '0')

  assert.equal(readProjectSidebarCollapsed('code', 'p1'), true)
  assert.equal(readProjectSidebarCollapsed('code', 'p2'), false)
})

test('readProjectSidebarCollapsed：作用域无记录时回退旧全局键，有记录后以作用域为准', () => {
  window.localStorage.clear()
  window.localStorage.setItem(BASE_CODE_KEY, '1')

  assert.equal(readProjectSidebarCollapsed('code', 'p1'), true)

  window.localStorage.setItem(projectSidebarCollapsedKey('code', 'p1'), '0')
  assert.equal(readProjectSidebarCollapsed('code', 'p1'), false)

  window.localStorage.clear()
  assert.equal(readProjectSidebarCollapsed('code', 'p1'), false)
})
