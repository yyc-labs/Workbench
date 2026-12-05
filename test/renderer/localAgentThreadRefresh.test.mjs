import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

// store 级测试：迷你 set/get 驱动 localAgentSlice，主进程读盘口 getLocalAgentThread 以桩替换。
const threadReads = []
globalThis.window = {
  electronAPI: {
    getLocalAgentThread: async (projectId, threadId) => {
      threadReads.push(`${projectId}:${threadId}`)
      return [{ summary: summaryOf(projectId, threadId, 'run-1', 'success'), messages: [], changes: [change('a.ts'), change('b.ts')], journal: [] }]
    },
  },
}
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
}

const { createLocalAgentSlice } = loadTsModule('src/core/renderer/stores/appStore.localAgentSlice.ts')

function summaryOf(projectId, threadId, runId, status) {
  return {
    id: runId,
    threadId,
    projectId,
    projectPath: '.',
    title: 't',
    status,
    modelId: 'm',
    modelName: 'm',
    model: 'm',
    step: 1,
    startedAt: 1,
    endedAt: null,
    error: null,
    changeCount: 0,
    commandCount: 0,
  }
}

function change(path) {
  return { seq: 1, path, kind: 'overwrite', beforeSha: 'x', afterSha: 'y', added: 1, removed: 0, at: 1 }
}

function turnOf(projectId, threadId, runId, status, changes = []) {
  return { summary: summaryOf(projectId, threadId, runId, status), messages: [], changes, journal: [] }
}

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

function createAgentStore(turns) {
  const store = createMiniStore({
    config: {},
  })
  const actions = createLocalAgentSlice(store.set, store.get)
  // 先合并 slice 的初始值与 action，再盖回本用例的会话状态（slice 默认值会清空线程）
  store.set(actions)
  store.set({
    localAgentThreadTurns: turns,
    localAgentThreadKey: turns.length > 0 ? `${turns[0].summary.projectId}:${turns[0].summary.threadId}` : null,
  })
  return { store, actions }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('终态事件后重拉正在看的会话：改动明细就位，改动大卡片不用等下一次发送', async () => {
  threadReads.length = 0
  const { store, actions } = createAgentStore([turnOf('p1', 't1', 'run-1', 'running')])

  actions.applyLocalAgentEvent({ kind: 'status', projectId: 'p1', runId: 'run-1', threadId: 't1', status: 'success', changeCount: 2 })
  // 状态本身立刻生效（卡片是否渲染由 changes 决定，不阻塞状态）
  assert.equal(store.get().localAgentThreadTurns[0].summary.status, 'success')
  // 重拉是防抖的：同一次事件里还不该读盘
  assert.deepEqual(threadReads, [])

  await wait(300)
  assert.deepEqual(threadReads, ['p1:t1'])
  const turn = store.get().localAgentThreadTurns[0]
  assert.equal(turn.changes.length, 2)
  assert.equal(store.get().localAgentThreadKey, 'p1:t1')
})

test('运行中状态不触发重拉：流式产出不需要读盘', async () => {
  threadReads.length = 0
  const { actions } = createAgentStore([turnOf('p2', 't2', 'run-2', 'running')])

  actions.applyLocalAgentEvent({ kind: 'status', projectId: 'p2', runId: 'run-2', threadId: 't2', status: 'running', step: 2, changeCount: 1 })
  await wait(300)
  assert.deepEqual(threadReads, [])
})

test('别的会话结束不重拉当前会话', async () => {
  threadReads.length = 0
  const { actions } = createAgentStore([turnOf('p3', 't3', 'run-3', 'success')])

  actions.applyLocalAgentEvent({ kind: 'status', projectId: 'p3', runId: 'run-9', threadId: 't9', status: 'success', changeCount: 1 })
  await wait(300)
  assert.deepEqual(threadReads, [])
})

test('队列里的下一轮已经在跑时跳过重拉：别用磁盘快照盖掉流式内容', async () => {
  threadReads.length = 0
  const { actions } = createAgentStore([turnOf('p4', 't4', 'run-4', 'running'), turnOf('p4', 't4', 'run-5', 'running')])

  actions.applyLocalAgentEvent({ kind: 'status', projectId: 'p4', runId: 'run-4', threadId: 't4', status: 'cancelled' })
  await wait(300)
  assert.deepEqual(threadReads, [])
})
