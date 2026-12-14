import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { mapAcpSessionUpdate, mapAcpPermissionRequest, mapAcpElicitationRequest } = loadTsModule('src/core/shared/agentRuntime/eventMapping.ts')

const sessionRef = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }
const context = { sessionRef, messageId: 'msg-1', now: 1000 }

test('agent_message_chunk: 文本映射到稳定块 append', () => {
  const first = mapAcpSessionUpdate(context, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你' } })
  const second = mapAcpSessionUpdate(context, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } })
  assert.equal(first.events.length, 1)
  const event = first.events[0]
  assert.equal(event.type, 'message-block')
  assert.equal(event.blockId, 'msg-1:0:text')
  assert.equal(event.op, 'append')
  assert.equal(event.block.text, '你')
  assert.equal(second.events[0].blockId, event.blockId)
})

test('agent_thought_chunk: 落在 reasoning 块', () => {
  const result = mapAcpSessionUpdate(context, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先想一下' } })
  assert.equal(result.events[0].block.kind, 'reasoning')
  assert.equal(result.events[0].blockId, 'msg-1:0:reasoning')
})

test('内容块: 缺 messageId 时透传，不伪造归属', () => {
  const result = mapAcpSessionUpdate({ sessionRef }, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } })
  assert.equal(result.events.length, 0)
  assert.equal(result.passthrough[0].kind, 'missing-message-id')
})

test('user_message_chunk: 生成 user 消息，图片块保留', () => {
  const result = mapAcpSessionUpdate(context, {
    sessionUpdate: 'user_message_chunk',
    content: [
      { type: 'text', text: '看这个' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
    ],
  })
  const message = result.events[0].message
  assert.equal(message.role, 'user')
  assert.equal(message.content, '看这个')
  assert.equal(message.blocks[0].kind, 'image')
})

test('tool_call: 原始状态与展示状态分开保存', () => {
  const result = mapAcpSessionUpdate(context, {
    sessionUpdate: 'tool_call',
    toolCallId: 'call-1',
    title: '读取文件',
    kind: 'read',
    status: 'waiting-for-confirmation',
    rawInput: { path: 'a.ts' },
    locations: [{ path: 'D:/p/a.ts', line: 3 }],
  })
  const tool = result.events[0].tool
  assert.equal(tool.callId, 'call-1')
  assert.equal(tool.name, '读取文件')
  assert.equal(tool.status, 'waiting-approval')
  assert.equal(tool.protocolStatus, 'waiting-for-confirmation')
  assert.deepEqual(tool.rawInput, { path: 'a.ts' })
  assert.equal(tool.target, 'D:/p/a.ts')
  assert.equal(tool.locations[0].line, 3)
})

test('tool_call: 缺 toolCallId 透传', () => {
  const result = mapAcpSessionUpdate(context, { sessionUpdate: 'tool_call', title: 'x' })
  assert.equal(result.events.length, 0)
  assert.equal(result.passthrough[0].kind, 'missing-tool-call-id')
})

test('未知 sessionUpdate: 有内容时落 unknown 块并保留原始数据', () => {
  const raw = { sessionUpdate: 'brand_new_update', content: { type: 'hologram', payload: 42 } }
  const result = mapAcpSessionUpdate(context, raw)
  const event = result.events[0]
  assert.equal(event.type, 'message-block')
  assert.equal(event.block.kind, 'unknown')
  assert.equal(event.block.contentType, 'brand_new_update')
  assert.deepEqual(event.block.raw, raw)

  const withoutMessage = mapAcpSessionUpdate({ sessionRef }, raw)
  assert.equal(withoutMessage.events.length, 0)
  assert.equal(withoutMessage.passthrough[0].kind, 'unknown-session-update:brand_new_update')
})

test('plan: items 状态归一，plan_removed 清空', () => {
  const result = mapAcpSessionUpdate(context, {
    sessionUpdate: 'plan',
    entries: [
      { content: '一', status: 'completed' },
      { content: '二', status: 'in_progress' },
      { content: '三', status: 'pending', priority: 2 },
    ],
  })
  const plan = result.events[0].plan
  assert.equal(plan.kind, 'items')
  assert.deepEqual(
    plan.items.map((item) => item.status),
    ['completed', 'in-progress', 'pending'],
  )
  assert.equal(plan.items[2].priority, 2)

  const removed = mapAcpSessionUpdate(context, { sessionUpdate: 'plan_removed' })
  assert.deepEqual(removed.events[0].plan.items, [])
})

test('usage / mode / config: 归一成独立事件', () => {
  const usage = mapAcpSessionUpdate(context, { sessionUpdate: 'usage_update', inputTokens: 10, outputTokens: 4, used: 100, size: 200, costUsd: 0.01 })
  assert.equal(usage.events[0].type, 'usage')
  assert.equal(usage.events[0].usage.contextUsed, 100)
  assert.equal(usage.events[0].usage.costUsd, 0.01)

  const mode = mapAcpSessionUpdate(context, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
  assert.deepEqual(mode.events[0], { type: 'mode', mode: 'plan' })

  const config = mapAcpSessionUpdate(context, {
    sessionUpdate: 'config_option_update',
    configOptions: [
      { id: 'model', name: 'Model', type: 'select', currentValue: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b' }] },
      { id: 'fast', name: 'Fast', type: 'boolean', currentValue: true },
    ],
  })
  const options = config.events[0].options
  assert.equal(options[0].currentValue, 'a')
  assert.equal(options[0].options[1].name, 'b')
  assert.equal(options[1].type, 'boolean')
})

test('subagent_update: announce 子会话引用并继承父会话身份', () => {
  const result = mapAcpSessionUpdate(context, {
    sessionUpdate: 'subagent_update',
    sessionId: 'child-1',
    title: '检索代码',
    description: '搜索调用点',
    canCancel: true,
    cwd: 'D:/p',
  })
  const event = result.events[0]
  assert.equal(event.type, 'subagent-updated')
  assert.deepEqual(event.parent, sessionRef)
  assert.deepEqual(event.link.session, { ...sessionRef, sessionId: 'child-1' })
  assert.equal(event.link.association.canCancel, true)
  assert.equal(event.link.association.cwd, 'D:/p')
})

test('subagent_update: 缺子会话 id 透传', () => {
  const result = mapAcpSessionUpdate(context, { sessionUpdate: 'subagent_update', title: 'x' })
  assert.equal(result.passthrough[0].kind, 'missing-subagent-session-id')
})

test('replay_complete / 命令 / 元信息: 作为边界透传，不生成会话事件', () => {
  for (const sessionUpdate of ['replay_complete', 'available_commands_update', 'session_info_update', 'cursor', 'state']) {
    const result = mapAcpSessionUpdate(context, { sessionUpdate })
    assert.equal(result.events.length, 0)
    assert.equal(result.passthrough.length, 1)
  }
})

test('权限请求: 选项语义映射，未知 kind 记为 action', () => {
  const request = mapAcpPermissionRequest({
    requestId: 'req-1',
    sessionRef,
    now: 5,
    request: {
      toolCall: { toolCallId: 'call-1', title: '执行命令', kind: 'execute' },
      options: [
        { optionId: 'o1', name: '本次允许', kind: 'allow_once' },
        { optionId: 'o2', name: '始终拒绝', kind: 'reject_always' },
        { optionId: 'o3', name: '自定义', kind: 'weird' },
      ],
    },
  })
  assert.equal(request.requestId, 'req-1')
  assert.equal(request.title, '执行命令')
  assert.equal(request.toolKind, 'execute')
  assert.equal(request.createdAt, 5)
  assert.deepEqual(
    request.options.map((option) => option.kind),
    ['allow-once', 'reject-always', 'action'],
  )
})

test('Elicitation: 必填不可渲染字段列出供 Host 拒绝，可选项剔除', () => {
  const mapping = mapAcpElicitationRequest({
    requestId: 'el-1',
    sessionRef,
    now: 9,
    request: {
      message: '请补充信息',
      requestedSchema: {
        type: 'object',
        required: ['name', 'weird'],
        properties: {
          name: { type: 'string', title: '名称' },
          theme: { type: 'string', enum: ['light', 'dark'], enumNames: ['浅色', '深色'] },
          weird: { type: 'object' },
          extra: { type: 'array' },
        },
      },
    },
  })
  assert.equal(mapping.request.mode, 'form')
  assert.deepEqual(mapping.unsupportedRequiredFields, ['weird'])
  assert.deepEqual(mapping.droppedOptionalFields, ['extra'])
  assert.deepEqual(
    mapping.request.fields.map((field) => [field.name, field.type, field.required]),
    [
      ['name', 'string', true],
      ['theme', 'enum', false],
    ],
  )
  assert.equal(mapping.request.fields[1].options[1].label, '深色')
})

test('Elicitation: URL 模式不需要表单字段', () => {
  const mapping = mapAcpElicitationRequest({
    requestId: 'el-2',
    sessionRef,
    request: { message: '登录', mode: 'url', url: 'https://example.com/auth' },
  })
  assert.equal(mapping.request.mode, 'url')
  assert.equal(mapping.request.url, 'https://example.com/auth')
  assert.deepEqual(mapping.request.fields, [])
})
