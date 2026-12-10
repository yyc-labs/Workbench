import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { latestPlan, planProgress, isPlanItemStatus } = loadTsModule('mobile/src/lib/agentPlan.ts')

const toolMessage = (name, plan) => ({ role: 'tool', tool: { name, plan } })
const text = (role, content) => ({ role, content, tool: null })

test('取最后一次发布的计划，中间快照只是过程记录', () => {
  const messages = [
    toolMessage('update_plan', [
      { content: 'A', status: 'pending' },
      { content: 'B', status: 'pending' },
    ]),
    text('assistant', '正在处理 B'),
    toolMessage('update_plan', [
      { content: 'A', status: 'done' },
      { content: 'B', status: 'in_progress' },
    ]),
    text('assistant', 'B 快好了'),
  ]
  assert.deepEqual(latestPlan(messages), [
    { content: 'A', status: 'done' },
    { content: 'B', status: 'in_progress' },
  ])
})

test('没有计划、计划为空、或工具不是 update_plan 都返回 null', () => {
  assert.equal(latestPlan([]), null)
  assert.equal(latestPlan([text('user', '你好'), text('assistant', '嗯')]), null)
  assert.equal(latestPlan([toolMessage('read_file', [{ content: 'x', status: 'done' }])]), null)
  // 空清单等于「把计划清空」：手机不该继续挂着一个空的计划入口。
  assert.equal(latestPlan([toolMessage('update_plan', [])]), null)
})

test('最新的 update_plan 没有结构化 plan 字段时，继续往前找上一份', () => {
  const messages = [toolMessage('update_plan', [{ content: 'A', status: 'done' }]), { role: 'tool', tool: { name: 'update_plan' } }]
  assert.deepEqual(latestPlan(messages), [{ content: 'A', status: 'done' }])
})

test('进度：优先当前进行项，没有就取第一条待办', () => {
  const progress = planProgress([
    { content: 'A', status: 'done' },
    { content: 'B', status: 'pending' },
    { content: 'C', status: 'pending' },
  ])
  assert.equal(progress.done, 1)
  assert.equal(progress.total, 3)
  assert.equal(progress.current.content, 'B')
  assert.equal(progress.allDone, false)
  assert.equal(progress.percent, 33)

  const running = planProgress([
    { content: 'A', status: 'done' },
    { content: 'B', status: 'in_progress' },
  ])
  assert.equal(running.current.content, 'B')
})

test('全部完成：当前项为空，进度到 100', () => {
  const progress = planProgress([
    { content: 'A', status: 'done' },
    { content: 'B', status: 'done' },
  ])
  assert.equal(progress.allDone, true)
  assert.equal(progress.current, null)
  assert.equal(progress.percent, 100)
})

test('状态判定只认三种值', () => {
  assert.equal(isPlanItemStatus('done'), true)
  assert.equal(isPlanItemStatus('in_progress'), true)
  assert.equal(isPlanItemStatus('pending'), true)
  assert.equal(isPlanItemStatus('running'), false)
  assert.equal(isPlanItemStatus(undefined), false)
})
