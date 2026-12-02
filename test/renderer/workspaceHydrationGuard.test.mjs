import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

/**
 * 回归：热更新重建 store 时，globalThis 上的水合标记会存活，但内存工作区已归零。
 * persistWorkspace 必须以当前 store 的水合状态为准，拒绝用空列表覆盖磁盘配置。
 */
globalThis.document = {
  documentElement: {
    getAttribute: () => null,
    setAttribute: () => undefined,
  },
}
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
}

const helpers = loadTsModule('src/core/renderer/stores/appStore.helpers.ts')

function stubWindow() {
  const calls = []
  globalThis.window = {
    electronAPI: {
      setConfig: async (payload) => {
        calls.push(payload)
        return {}
      },
    },
  }
  return calls
}

test('globalThis 已标记水合、但当前 store 未水合时拒绝写盘', async () => {
  const calls = stubWindow()
  helpers.markWorkspaceHydrated()
  helpers.bindWorkspaceHydrationSource(() => false)

  await helpers.persistWorkspace([], [], [], [])

  assert.equal(calls.length, 0)
})

test('当前 store 水合后按最新状态写盘', async () => {
  const calls = stubWindow()
  helpers.bindWorkspaceHydrationSource(() => true)

  await helpers.persistWorkspace([{ id: 'p1', path: 'D:/repos/app' }], [], [], [])

  assert.equal(calls.length, 1)
  assert.equal(calls[0].projects.length, 1)
  assert.equal(calls[0].projects[0].path, 'D:/repos/app')
})

test('未绑定 store 来源时回落 globalThis 标记', async () => {
  const calls = stubWindow()
  helpers.bindWorkspaceHydrationSource(null)
  globalThis.__workbenchWorkspaceHydrated__ = false

  await helpers.persistWorkspace([], [], [], [])
  assert.equal(calls.length, 0)

  helpers.markWorkspaceHydrated()
  await helpers.persistWorkspace([], [], [], [])
  assert.equal(calls.length, 1)
})
