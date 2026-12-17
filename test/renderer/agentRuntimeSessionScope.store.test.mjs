import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const requests = []
const TOTAL = 10
globalThis.window = {
  electronAPI: {
    listAgentRuntimeSessions: async (query) => {
      requests.push(query)
      const offset = Number.parseInt(query.cursor ?? '0', 10) || 0
      const items = []
      for (let index = offset; index < Math.min(offset + query.limit, TOTAL); index += 1) {
        items.push({
          ref: { agentId: 'native', connectionId: 'c1', projectId: query.projectId ?? 'p1', sessionId: `s${index}` },
          title: `t${index}`,
          updatedAt: 1000 - index,
          state: 'active',
          capabilities: { protocol: 'native' },
        })
      }
      const next = offset + items.length
      return { items, nextCursor: next < TOTAL ? String(next) : undefined }
    },
  },
}

const { GLOBAL_SESSION_SCOPE, projectSessionScope } = loadTsModule('src/core/renderer/lib/agentThreadKeys.ts')
const { createAgentRuntimeSlice } = loadTsModule('src/core/renderer/stores/appStore.agentRuntimeSlice.ts')

function createStore() {
  let state = {
    agentRuntimeSessions: [],
    agentRuntimeSessionsCursors: {},
    agentRuntimeSessionsLoaded: false,
    agentRuntimeSessionsLoading: false,
    agentRuntimeError: null,
  }
  const set = (partial) => {
    const patch = typeof partial === 'function' ? partial(state) : partial
    state = { ...state, ...patch }
  }
  const get = () => state
  return { get, actions: createAgentRuntimeSlice(set, get, {}) }
}

test('会话目录 scope key：global 与项目 scope 唯一且稳定', () => {
  assert.equal(GLOBAL_SESSION_SCOPE, 'global')
  assert.equal(projectSessionScope('p1'), 'project:p1')
  assert.equal(projectSessionScope('p1'), projectSessionScope('p1'))
  assert.notEqual(projectSessionScope('p1'), projectSessionScope('p2'))
})

test('分页游标按 scope 隔离：全局与项目各自翻页互不覆盖', async () => {
  requests.length = 0
  const { get, actions } = createStore()

  await actions.loadAgentRuntimeSessions({ limit: 2, scopeKey: GLOBAL_SESSION_SCOPE })
  assert.equal(get().agentRuntimeSessionsCursors.global, '2')

  await actions.loadAgentRuntimeSessions({ projectId: 'p1', limit: 2, scopeKey: projectSessionScope('p1') })
  assert.equal(get().agentRuntimeSessionsCursors['project:p1'], '2')

  await actions.loadAgentRuntimeSessions({ limit: 2, append: true, scopeKey: GLOBAL_SESSION_SCOPE })
  assert.equal(requests.at(-1).cursor, '2')
  assert.equal(get().agentRuntimeSessionsCursors.global, '4')
  assert.equal(get().agentRuntimeSessionsCursors['project:p1'], '2')
})

test('显式 cursor（深链逐页查找）不写回 scope 游标', async () => {
  requests.length = 0
  const { get, actions } = createStore()

  const next = await actions.loadAgentRuntimeSessions({ limit: 2, cursor: '6', append: true, scopeKey: 'deeplink' })
  assert.equal(requests.at(-1).cursor, '6')
  assert.equal(next, '8')
  assert.equal(get().agentRuntimeSessionsCursors.deeplink, undefined)
})
