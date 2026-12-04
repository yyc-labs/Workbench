import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentAppToolExecutor } = loadTsModule('src/core/electron/main/local-agent/app-tools.ts')

function executor(applyThreadTitle) {
  const calls = []
  const instance = createLocalAgentAppToolExecutor({
    gitService: {},
    requirementService: {},
    transcriptService: {},
    runTasks: {
      listTasks: () => ({ tasks: [], fromConfig: true }),
      start: async () => true,
      stop: async () => true,
      getState: () => null,
      getTaskOutput: () => '',
    },
    threadTitles: {
      applyThreadTitle: async (input) => {
        calls.push(input)
        return applyThreadTitle(input)
      },
    },
  })
  return { instance, calls }
}

const input = (args, overrides = {}) => ({ projectId: 'p', projectPath: '/p', runId: 'r1', threadId: 't1', name: 'app_set_thread_title', args, ...overrides })

test('app_set_thread_title writes an unlocked title for the current thread', async () => {
  const { instance, calls } = executor(() => ({ ok: true }))
  const result = await instance.execute(input({ title: '  修复登录超时  ' }))
  assert.equal(result.ok, true)
  assert.equal(result.data.title, '修复登录超时')
  // AI 命名必须不带锁：上锁等于冒充用户命名，之后再也改不回来。
  assert.deepEqual(calls, [{ projectId: 'p', threadId: 't1', title: '修复登录超时', locked: false }])
})

test('app_set_thread_title never overrides a user-locked title', async () => {
  const { instance } = executor(() => ({ ok: false, reason: 'user-locked' }))
  const result = await instance.execute(input({ title: 'AI 取的标题' }))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'TITLE_LOCKED')
  assert.match(result.error, /Do not retry/)
})

test('app_set_thread_title rejects an empty title and reports a missing thread', async () => {
  const { instance, calls } = executor(() => ({ ok: false, reason: 'thread-not-found' }))
  const empty = await instance.execute(input({ title: '   ' }))
  assert.equal(empty.code, 'INVALID_ARGS')
  assert.equal(calls.length, 0)

  const missing = await instance.execute(input({ title: '随便一个标题' }))
  assert.equal(missing.code, 'THREAD_NOT_FOUND')
})

test('app_set_thread_title refuses a sub-agent even when the tool is still visible', async () => {
  const { instance, calls } = executor(() => ({ ok: true }))
  const result = await instance.execute(input({ title: '子代理想改名' }, { subagent: true }))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'MAIN_AGENT_ONLY')
  assert.equal(calls.length, 0)
})

test('app_set_thread_title falls back to the run id when no thread id is passed', async () => {
  const { instance, calls } = executor(() => ({ ok: true }))
  await instance.execute(input({ title: '会话命名' }, { threadId: undefined }))
  assert.equal(calls[0].threadId, 'r1')
})
