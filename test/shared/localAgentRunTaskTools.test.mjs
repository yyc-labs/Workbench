import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createLocalAgentAppToolExecutor } = loadTsModule('src/core/electron/main/local-agent/app-tools.ts')

function executor(overrides = {}) {
  return createLocalAgentAppToolExecutor({
    gitService: {},
    requirementService: {},
    transcriptService: {},
    runTasks: {
      listTasks: () => ({ tasks: [{ id: 'dev', name: 'Dev server', command: 'npm run dev' }], fromConfig: true }),
      start: async () => true,
      stop: async () => true,
      getState: () => ({ projectId: 'p', tasks: { dev: { state: 'ready', url: 'http://localhost:3000' } } }),
      getTaskOutput: () => 'VITE ready in 320 ms\nLocal: http://localhost:3000/',
      ...overrides,
    },
  })
}

const input = (name, args = {}) => ({ projectId: 'p', projectPath: '/p', runId: 'r', name, args })

test('app_list_run_tasks lists configured tasks with state and url', async () => {
  const result = await executor().execute(input('app_list_run_tasks'))
  assert.equal(result.ok, true)
  assert.equal(result.data.fromConfig, true)
  assert.deepEqual(result.data.tasks, [{ id: 'dev', name: 'Dev server', command: 'npm run dev', cwd: null, enabled: true, state: 'ready', url: 'http://localhost:3000', warning: null }])
  assert.match(result.detail, /dev \[ready · http:\/\/localhost:3000\]/)
})

test('app_list_run_tasks returns success with an empty list when nothing is configured', async () => {
  const result = await executor({ listTasks: () => ({ tasks: [], fromConfig: true }) }).execute(input('app_list_run_tasks'))
  assert.equal(result.ok, true)
  assert.match(result.summary, /No run tasks configured/)
  assert.deepEqual(result.data.tasks, [])
})

test('app_start_run_task reuses a running task and reports failure', async () => {
  const already = await executor().execute(input('app_start_run_task', { taskId: 'dev' }))
  assert.equal(already.ok, true)
  assert.match(already.summary, /already ready/)

  const failing = await executor({ start: async () => false, getState: () => ({ projectId: 'p', tasks: { dev: { state: 'failed', error: 'boom' } } }) }).execute(input('app_start_run_task', { taskId: 'dev' }))
  assert.equal(failing.ok, false)
  assert.equal(failing.code, 'RUN_TASK_START_FAILED')
  assert.equal(failing.error, 'boom')
})

test('run task tools reject unknown task ids and missing ids', async () => {
  const missing = await executor().execute(input('app_start_run_task'))
  assert.equal(missing.code, 'INVALID_ARGS')

  const unknown = await executor().execute(input('app_stop_run_task', { taskId: 'nope' }))
  assert.equal(unknown.code, 'RUN_TASK_NOT_FOUND')
})

test('app_get_run_task_output returns the captured tail', async () => {
  const result = await executor().execute(input('app_get_run_task_output', { taskId: 'dev' }))
  assert.equal(result.ok, true)
  assert.match(result.detail, /VITE ready/)
  assert.equal(result.data.state, 'ready')
  assert.equal(result.data.url, 'http://localhost:3000')
})

test('app_manage_run_task dispatches every action through one entry point', async () => {
  const list = await executor().execute(input('app_manage_run_task', { action: 'list' }))
  assert.equal(list.ok, true)
  assert.equal(list.data.tasks.length, 1)

  const start = await executor().execute(input('app_manage_run_task', { action: 'start', taskId: 'dev' }))
  assert.equal(start.ok, true)
  assert.match(start.summary, /already ready/)

  const stop = await executor().execute(input('app_manage_run_task', { action: 'stop', taskId: 'dev' }))
  assert.equal(stop.ok, true)
  assert.match(stop.summary, /stopped/)

  const output = await executor().execute(input('app_manage_run_task', { action: 'output', taskId: 'dev' }))
  assert.equal(output.ok, true)
  assert.match(output.detail, /VITE ready/)

  const invalid = await executor().execute(input('app_manage_run_task', { action: 'restart' }))
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'INVALID_ARGS')
})
