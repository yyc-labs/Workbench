import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

let lastPersistedPayload = null

globalThis.window = {
  electronAPI: {
    setConfig: async (payload) => {
      lastPersistedPayload = payload
      return {}
    },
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

const { createWorkspaceActionsSlice } = loadTsModule('src/core/renderer/stores/appStore.workspaceSlice.ts')
const { markWorkspaceHydrated } = loadTsModule('src/core/renderer/stores/appStore.helpers.ts')
markWorkspaceHydrated()

function createMiniStore(initialState) {
  let state = initialState
  return {
    set: (updater) => {
      const partial = typeof updater === 'function' ? updater(state) : updater
      state = { ...state, ...partial }
    },
    get: () => state,
  }
}

function createProjectStore() {
  const store = createMiniStore({
    projects: [{ id: 'p1', path: 'D:/repos/app', docLinks: [], tagIds: [] }],
    folders: [],
    tags: [],
    config: { removedProjects: [] },
  })
  const actions = createWorkspaceActionsSlice(store.set, store.get)
  return { store, actions }
}

test('setProjectCodeExclusions 归一化项目级清单并随 workspace 快照持久化', async () => {
  const { store, actions } = createProjectStore()
  await actions.setProjectCodeExclusions('p1', {
    excludedDirectories: [' src\\gen ', '/abs', '../x', 'src/gen'],
    includedDirectories: ['build/', 'build'],
  })

  const expected = { excludedDirectories: ['src/gen'], includedDirectories: ['build'] }
  assert.deepEqual(store.get().projects[0].codeFileExclusions, expected)
  assert.deepEqual(lastPersistedPayload.projects[0].codeFileExclusions, expected)
})

test('setProjectCodeExclusions 空配置归一为 undefined（不写进快照）', async () => {
  const { store, actions } = createProjectStore()
  await actions.setProjectCodeExclusions('p1', { excludedDirectories: ['src/gen'], includedDirectories: [] })
  assert.deepEqual(store.get().projects[0].codeFileExclusions, { excludedDirectories: ['src/gen'], includedDirectories: [] })

  await actions.setProjectCodeExclusions('p1', { excludedDirectories: [], includedDirectories: [] })
  assert.equal(store.get().projects[0].codeFileExclusions, undefined)
  assert.equal(lastPersistedPayload.projects[0].codeFileExclusions, undefined)
})
