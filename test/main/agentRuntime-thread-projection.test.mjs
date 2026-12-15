import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createEmptyThread, reduceThread, replayThread } = loadTsModule('src/core/electron/main/agent-runtime/sessions/thread-projection.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }
const session = {
  ref,
  title: '会话',
  state: 'active',
  connection: 'ready',
  auth: 'unknown',
  turn: { status: 'idle' },
  capabilities: {},
  createdAt: 1,
  updatedAt: 1,
  children: [],
}

function envelope(event, target = ref) {
  return { sessionRef: target, event }
}

test('session-updated: 用户锁定标题后，Agent 自动标题事件不覆盖', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'session-updated', session: { ...session, title: '用户标题', titleLocked: true, updatedAt: 2 } }))
  thread = reduceThread(thread, envelope({ type: 'session-updated', session: { ...session, title: 'Agent 标题', updatedAt: 3 } }))
  assert.equal(thread.session.title, '用户标题')
  assert.equal(thread.session.titleLocked, true)
})

test('message-block: 块增量归约，消息自动创建且不重复', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'append', block: { blockId: 'b1', kind: 'text', text: '你', status: 'streaming' } }))
  thread = reduceThread(thread, envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'append', block: { blockId: 'b1', kind: 'text', text: '好' } }))
  assert.equal(thread.messages.length, 1)
  assert.equal(thread.messages[0].content, '你好')
  assert.equal(thread.messages[0].blocks.length, 1)
  assert.equal(thread.messages[0].pending, true)

  thread = reduceThread(thread, envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'update', block: { blockId: 'b1', kind: 'text', status: 'complete' } }))
  assert.equal(thread.messages[0].pending, false)
})

test('message-block: 同一 update 重复归约幂等', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'append', block: { blockId: 'b1', kind: 'text', text: 'x' } }))
  const update = envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'update', block: { blockId: 'b1', kind: 'text', status: 'complete' } })
  const once = reduceThread(thread, update)
  const twice = reduceThread(once, update)
  assert.deepEqual(twice, once)
})

test('message: 用户分块追加，assistant 消息按 id 覆盖', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'message', message: { id: 'u1', role: 'user', content: '前半', at: 1 } }))
  thread = reduceThread(thread, envelope({ type: 'message', message: { id: 'u1', role: 'user', content: '后半', at: 2 } }))
  assert.equal(thread.messages[0].content, '前半后半')

  thread = reduceThread(thread, envelope({ type: 'message', message: { id: 'a1', role: 'assistant', content: 'A', at: 3 } }))
  thread = reduceThread(thread, envelope({ type: 'message', message: { id: 'a1', role: 'assistant', content: 'B', at: 4 } }))
  assert.equal(thread.messages.find((message) => message.id === 'a1').content, 'B')
})

test('tool-updated: 按 callId 合并，原始状态与展示状态互不覆盖', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'tool-updated', tool: { callId: 'c1', name: '读取', source: 'external', status: 'waiting-approval', summary: '读取', protocolStatus: 'waiting-for-confirmation', rawInput: { path: 'a' } } }))
  thread = reduceThread(thread, envelope({ type: 'tool-updated', tool: { callId: 'c1', name: '读取', source: 'external', status: 'success', protocolStatus: 'completed', rawOutput: 'ok' } }))
  const message = thread.messages.find((item) => item.id === 'tool:c1')
  assert.equal(thread.messages.length, 1)
  assert.equal(message.tool.status, 'success')
  assert.equal(message.tool.protocolStatus, 'completed')
  assert.deepEqual(message.tool.rawInput, { path: 'a' })
  assert.deepEqual(message.tool.rawOutput, 'ok')
  assert.equal(message.pending, false)
})

test('tool-updated: 后续更新缺省名称时不覆盖初始真实名称', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'tool-updated', tool: { callId: 'c1', name: 'Write', source: 'external', status: 'running', summary: 'Write', kind: 'edit', rawInput: {} } }))
  thread = reduceThread(thread, envelope({ type: 'tool-updated', tool: { callId: 'c1', name: 'tool', source: 'external', status: 'running', rawInput: { file_path: 'a.ts' } } }))
  thread = reduceThread(thread, envelope({ type: 'tool-updated', tool: { callId: 'c1', name: 'tool', source: 'external', status: 'success', protocolStatus: 'completed', rawOutput: 'ok' } }))
  const message = thread.messages.find((item) => item.id === 'tool:c1')
  assert.equal(message.tool.name, 'Write')
  assert.equal(message.tool.kind, 'edit')
  assert.deepEqual(message.tool.rawInput, { file_path: 'a.ts' })
})

test('permission / elicitation: 请求 upsert，解决后移除', () => {
  let thread = createEmptyThread(session)
  const permission = { requestId: 'r1', sessionRef: ref, title: '执行', options: [], raw: {}, createdAt: 1 }
  thread = reduceThread(thread, envelope({ type: 'permission-requested', request: permission }))
  assert.equal(thread.pendingPermissions.length, 1)
  thread = reduceThread(thread, envelope({ type: 'permission-resolved', requestId: 'r1', approved: true }))
  assert.equal(thread.pendingPermissions.length, 0)

  const elicitation = { requestId: 'e1', sessionRef: ref, mode: 'form', message: 'x', fields: [], raw: {}, createdAt: 1 }
  thread = reduceThread(thread, envelope({ type: 'elicitation-requested', request: elicitation }))
  assert.equal(thread.pendingElicitations.length, 1)
  thread = reduceThread(thread, envelope({ type: 'elicitation-resolved', requestId: 'e1' }))
  assert.equal(thread.pendingElicitations.length, 0)
})

test('subagent-updated: 子会话链接 upsert，并同步父会话 children', () => {
  let thread = createEmptyThread(session)
  const childRef = { ...ref, sessionId: 'child-1' }
  thread = reduceThread(thread, envelope({ type: 'subagent-updated', parent: ref, link: { session: childRef, association: { canCancel: false, title: '子任务' } } }))
  thread = reduceThread(thread, envelope({ type: 'subagent-updated', parent: ref, link: { session: childRef, association: { canCancel: true, title: '子任务2' } } }))
  assert.equal(thread.children.length, 1)
  assert.equal(thread.children[0].association.canCancel, true)
  assert.equal(thread.session.children.length, 1)
})

test('turn / mode / config / usage / queue: 直接投影到会话或快照', () => {
  let thread = createEmptyThread(session)
  thread = reduceThread(thread, envelope({ type: 'turn-updated', turn: { status: 'running', startedAt: 1, operationId: 'op', delivery: 'sent' } }))
  thread = reduceThread(thread, envelope({ type: 'mode', mode: 'plan' }))
  const config = [{ id: 'model', name: 'Model', type: 'select' }]
  thread = reduceThread(thread, envelope({ type: 'config', options: config }))
  const usage = { inputTokens: 1, outputTokens: 2, cachedInputTokens: 0, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 1 }
  thread = reduceThread(thread, envelope({ type: 'usage', usage }))
  const queue = [{ operationId: 'q1', messageRef: 'm1', enqueuedAt: 1, state: 'queued' }]
  thread = reduceThread(thread, envelope({ type: 'queue', queue }))

  assert.equal(thread.session.turn.status, 'running')
  assert.equal(thread.session.mode, 'plan')
  assert.deepEqual(thread.session.configOptions, config)
  assert.deepEqual(thread.usage, usage)
  assert.deepEqual(thread.queue, queue)
})

test('会话不匹配的事件被忽略；error 事件只追加一次', () => {
  const thread = createEmptyThread(session)
  const other = reduceThread(thread, envelope({ type: 'mode', mode: 'plan' }, { ...ref, sessionId: 'other' }))
  assert.equal(other, thread)

  const error = envelope({ type: 'error', errorCode: '429', operationId: 'op-1', text: '429 您的使用量已超出频率限制，将在 10:10:59 重置' })
  const once = reduceThread(thread, error)
  const twice = reduceThread(once, error)
  assert.equal(twice.messages.length, 1)
  // 带完整原文时展示原文（如 ACP Agent 的 429 限流说明），不再是光秃秃的 errorCode。
  assert.equal(twice.messages[0].content, '429 您的使用量已超出频率限制，将在 10:10:59 重置')
  const codeOnly = reduceThread(thread, envelope({ type: 'error', errorCode: 'crash', operationId: 'op-2' }))
  assert.equal(codeOnly.messages[0].content, 'crash')
})

test('replayThread: 批量重建与逐个归约结果一致', () => {
  const events = [
    envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'append', block: { blockId: 'b1', kind: 'text', text: 'a' } }),
    envelope({ type: 'message-block', messageId: 'm1', blockId: 'b1', op: 'append', block: { blockId: 'b1', kind: 'text', text: 'b' } }),
    envelope({ type: 'plan-updated', plan: { kind: 'items', items: [{ content: '步骤', status: 'pending' }] } }),
  ]
  const empty = createEmptyThread(session)
  assert.deepEqual(
    replayThread(empty, events),
    events.reduce((thread, item) => reduceThread(thread, item), empty),
  )
})
