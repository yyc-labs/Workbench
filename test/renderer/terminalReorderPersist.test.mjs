import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

/**
 * 拖拽排序持久化：order 与 titles 共存于 project.terminalDock，互不覆盖；
 * 顺序未变化时不重复提交；每次真实变更立即提交（落盘合并归主进程）。
 */

globalThis.window = {
  electronAPI: {
    setConfig: async () => ({}),
  },
}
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

const { createTerminalCollectionSlice } = loadTsModule('src/core/renderer/stores/appStore.terminalCollectionSlice.ts')
const { markWorkspaceHydrated } = loadTsModule('src/core/renderer/stores/appStore.helpers.ts')
markWorkspaceHydrated()

const tick = async (times = 4) => {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

test('reorder persists order, keeps titles; rename keeps order; unchanged order is a no-op', async () => {
  const setConfigCalls = []
  globalThis.window = {
    electronAPI: {
      setConfig: async (payload) => {
        setConfigCalls.push(payload)
        return {}
      },
    },
  }
  let state = {
    projects: [{ id: 'p1', path: 'D:/repos/app', terminalDock: { titles: { 'proc-1': 'First' } } }],
    folders: [],
    tags: [],
    config: { removedProjects: [] },
    floatingPanel: { dock: 'bottom', sizeRatio: 0.35, hidden: true },
  }
  const store = {
    set: (updater) => {
      const partial = typeof updater === 'function' ? updater(state) : updater
      state = { ...state, ...partial }
    },
    get: () => state,
  }
  const actions = createTerminalCollectionSlice(store.set, store.get)

  actions.reorderCollectionTerminals('p1', ['proc-2', 'proc-1'])
  await tick()
  assert.deepEqual(state.projects[0].terminalDock.order, ['proc-2', 'proc-1'])
  assert.equal(state.projects[0].terminalDock.titles['proc-1'], 'First')
  assert.equal(setConfigCalls.length, 1)

  // 相同顺序重复提交：不写。
  actions.reorderCollectionTerminals('p1', ['proc-2', 'proc-1'])
  await tick()
  assert.equal(setConfigCalls.length, 1)

  // 重命名不得丢失 order。
  actions.renameTerminal('p1', 'proc-2', 'Second')
  await tick()
  assert.deepEqual(state.projects[0].terminalDock.order, ['proc-2', 'proc-1'])
  assert.equal(state.projects[0].terminalDock.titles['proc-2'], 'Second')
  assert.equal(setConfigCalls.length, 2)
})

test('reorder dedupes keys and drops blank entries', async () => {
  const setConfigCalls = []
  globalThis.window = {
    electronAPI: {
      setConfig: async (payload) => {
        setConfigCalls.push(payload)
        return {}
      },
    },
  }
  let state = {
    projects: [{ id: 'p1', path: 'D:/repos/app' }],
    folders: [],
    tags: [],
    config: { removedProjects: [] },
    floatingPanel: { dock: 'bottom', sizeRatio: 0.35, hidden: true },
  }
  const store = {
    set: (updater) => {
      const partial = typeof updater === 'function' ? updater(state) : updater
      state = { ...state, ...partial }
    },
    get: () => state,
  }
  const actions = createTerminalCollectionSlice(store.set, store.get)

  actions.reorderCollectionTerminals('p1', [' proc-2 ', 'proc-1', 'proc-2', '  '])
  await tick()
  assert.deepEqual(state.projects[0].terminalDock.order, ['proc-2', 'proc-1'])
  assert.equal(setConfigCalls.length, 1)
})
