import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createApprovalService } = loadTsModule('src/core/electron/main/approval/approval-service.ts')

function setup() {
  const events = []
  const notifications = []
  let clock = 1_000
  const ids = ['a-1', 'a-2', 'a-3']
  const service = createApprovalService({
    emitEvent: (event) => events.push(event),
    notifyRequest: (request) => notifications.push(request),
    now: () => ++clock,
    createId: () => ids.shift(),
  })
  return { service, events, notifications }
}

function commandInput() {
  return { source: 'local-agent', kind: 'command', command: 'npm test', cwd: '.', timeoutSec: 120, context: { projectId: 'p1', runId: 'r1' } }
}

test('request broadcasts, notifies and resolves on respond', async () => {
  const { service, events, notifications } = setup()
  const decision = service.request(commandInput())
  assert.equal(events[0].kind, 'requested')
  assert.equal(events[0].request.id, 'a-1')
  assert.equal(events[0].request.createdAt, 1_001)
  assert.equal(notifications[0].id, 'a-1')

  assert.equal(service.respond('a-1', true), true)
  assert.deepEqual(await decision, { approved: true, remember: false })
  assert.deepEqual(events.at(-1), { kind: 'resolved', id: 'a-1', approved: true, remember: false })
  assert.equal(service.respond('a-1', true), false)
})

test('respond with remember carries the run-scoped allow decision', async () => {
  const { service, events } = setup()
  const decision = service.request(commandInput())
  service.respond('a-1', true, true)
  assert.deepEqual(await decision, { approved: true, remember: true })
  assert.deepEqual(events.at(-1), { kind: 'resolved', id: 'a-1', approved: true, remember: true })
})

test('rejecting with remember never remembers the command', async () => {
  const { service, events } = setup()
  const decision = service.request(commandInput())
  service.respond('a-1', false, true)
  assert.deepEqual(await decision, { approved: false, remember: false })
  assert.deepEqual(events.at(-1), { kind: 'resolved', id: 'a-1', approved: false, remember: false })
})

test('discard resolves pending requests as rejected and notifies windows', async () => {
  const { service, events } = setup()
  const decision = service.request(commandInput())
  assert.equal(service.discard('a-1'), true)
  assert.deepEqual(await decision, { approved: false, remember: false })
  assert.deepEqual(events.at(-1), { kind: 'resolved', id: 'a-1', approved: false, remember: false })
})

test('list exposes pending requests in insertion order', () => {
  const { service } = setup()
  service.request(commandInput())
  service.request({ ...commandInput(), command: 'git status' })
  assert.deepEqual(
    service.list().map((request) => request.command),
    ['npm test', 'git status'],
  )
})

test('question requests carry multiple questions and resolve with per-question answers', async () => {
  const { service, events } = setup()
  const questions = [
    { question: '拖进哪里？', options: ['拖进主窗口', '拖进文件树'] },
    { question: '保留哪些改动？', options: ['只保留标记', '保留两边'], multiple: true },
  ]
  const decision = service.request({ source: 'local-agent', kind: 'question', command: '拖进哪里？', cwd: '.', timeoutSec: 0, questions, context: { projectId: 'p1', runId: 'r1' } })
  assert.equal(events[0].request.kind, 'question')
  assert.deepEqual(events[0].request.questions, questions)
  assert.equal(service.respond('a-1', true, false, [['拖进文件树'], ['只保留标记', '保留两边']]), true)
  assert.deepEqual(await decision, { approved: true, remember: false, answers: [['拖进文件树'], ['只保留标记', '保留两边']] })
  assert.deepEqual(events.at(-1), { kind: 'resolved', id: 'a-1', approved: true, remember: false, answers: [['拖进文件树'], ['只保留标记', '保留两边']] })
})

test('command decisions keep the previous shape without an answer field', async () => {
  const { service, events } = setup()
  const decision = service.request(commandInput())
  service.respond('a-1', true)
  assert.deepEqual(await decision, { approved: true, remember: false })
  assert.deepEqual(events.at(-1), { kind: 'resolved', id: 'a-1', approved: true, remember: false })
})
