import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { groupLocalAgentThreads } = loadTsModule('src/core/renderer/pages/agent/agent.ui.ts')

function run(overrides) {
  return {
    id: 'r1',
    threadId: 't1',
    projectId: 'p1',
    projectPath: '/repo',
    title: '第一条消息作为标题',
    status: 'success',
    modelId: 'm1',
    modelName: 'Model',
    model: 'gpt',
    step: 1,
    startedAt: 100,
    endedAt: 200,
    error: null,
    changeCount: 0,
    commandCount: 0,
    ...overrides,
  }
}

test('thread title follows first run and reports user lock', () => {
  const threads = groupLocalAgentThreads([run({ id: 'r2', startedAt: 300, endedAt: 400, title: '续聊的新问题' }), run({ id: 'r1', startedAt: 100, endedAt: 200, title: '用户改过的标题', titleLocked: true })])
  assert.equal(threads.length, 1)
  assert.equal(threads[0].title, '用户改过的标题')
  assert.equal(threads[0].titleLocked, true)
})

test('auto title stays unlocked for renaming', () => {
  const threads = groupLocalAgentThreads([run({})])
  assert.equal(threads[0].titleLocked, false)
})
