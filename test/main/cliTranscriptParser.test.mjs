import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { parseCliTranscriptLine, inferSessionIdFromFileName, registerCliAgentDescriptor } = loadTsModule('src/core/electron/main/cli-transcript/cliTranscriptParser.ts')

// ── Claude Code ─────────────────────────────────────────────
test('Claude: 顶层 user 行解析为 user 消息', () => {
  const line = JSON.stringify({
    parentUuid: null,
    type: 'user',
    message: { role: 'user', content: '帮我看看项目结构' },
    uuid: 'u-1',
    timestamp: '2026-12-01T16:12:29.928Z',
    cwd: 'D:\\tools\\ide-electron',
    sessionId: 'sess-1',
  })
  const result = parseCliTranscriptLine('claude-code', line, 0)
  assert.equal(result.kind, 'message')
  assert.equal(result.message.role, 'user')
  assert.equal(result.message.content, '帮我看看项目结构')
  assert.equal(result.message.id, 'u-1')
  assert.equal(result.message.sessionId, 'sess-1')
  assert.equal(result.message.cwd, 'D:\\tools\\ide-electron')
  assert.ok(result.message.at > 0)
})

test('Claude: assistant 的 text + thinking + tool_use 块分别映射', () => {
  const line = JSON.stringify({
    type: 'assistant',
    uuid: 'u-2',
    timestamp: '2026-12-01T16:12:31.793Z',
    sessionId: 'sess-1',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', text: '先想一下' },
        { type: 'text', text: '我来看一下' },
        { type: 'tool_use', id: 'toolu-1', name: 'Bash', input: { command: 'ls' } },
      ],
    },
  })
  const result = parseCliTranscriptLine('claude-code', line, 1)
  assert.equal(result.message.role, 'assistant')
  assert.equal(result.message.reasoning, '先想一下')
  assert.equal(result.message.content, '我来看一下')
  assert.equal(result.message.tool.name, 'Bash')
  assert.equal(result.message.tool.callId, 'toolu-1')
  assert.match(result.message.tool.detail, /"command":"ls"/)
})

test('Claude: content 为纯字符串时直接当文本', () => {
  const line = JSON.stringify({
    type: 'assistant',
    uuid: 'u-3',
    timestamp: '2026-12-01T16:12:32Z',
    sessionId: 'sess-1',
    message: { role: 'assistant', content: '纯文本回复' },
  })
  const result = parseCliTranscriptLine('claude-code', line, 2)
  assert.equal(result.message.content, '纯文本回复')
  assert.equal(result.message.tool, undefined)
})

// ── CodeBuddy ───────────────────────────────────────────────
test('CodeBuddy: 顶层 message + role + 毫秒时间戳 + input_text 块', () => {
  const line = JSON.stringify({
    id: 'cb-1',
    timestamp: 1795923075115,
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: '你好' }],
    sessionId: 'cb-sess-1',
    cwd: 'c:\\Users\\yyc20\\proj',
  })
  const result = parseCliTranscriptLine('codebuddy', line, 0)
  assert.equal(result.kind, 'message')
  assert.equal(result.message.role, 'user')
  assert.equal(result.message.content, '你好')
  assert.equal(result.message.at, 1795923075115)
  assert.equal(result.message.id, 'cb-1')
  assert.equal(result.message.sessionId, 'cb-sess-1')
})

test('CodeBuddy: assistant 的 output_text 块映射为文本', () => {
  const line = JSON.stringify({
    id: 'cb-2',
    timestamp: 1795923075200,
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text: '收到' }],
    sessionId: 'cb-sess-1',
  })
  const result = parseCliTranscriptLine('codebuddy', line, 1)
  assert.equal(result.message.content, '收到')
  assert.equal(result.message.role, 'assistant')
})

// ── Codex ───────────────────────────────────────────────────
test('Codex: session_meta 行携带 cwd（以 title 行返回）', () => {
  const line = JSON.stringify({
    timestamp: '2026-12-01T16:12:37.097Z',
    type: 'session_meta',
    payload: { session_id: 'cx-1', cwd: 'D:\\tools\\ide-electron' },
  })
  const result = parseCliTranscriptLine('codex', line, 0)
  assert.equal(result.kind, 'title')
  assert.equal(result.sessionId, 'cx-1')
  assert.equal(result.title, 'D:\\tools\\ide-electron')
  assert.equal(result.titleIsCwd, true)
})

test('Codex: response_item 的 message 解析，cwd 用会话级回填', () => {
  const line = JSON.stringify({
    timestamp: '2026-12-01T16:12:37.139Z',
    ordinal: 2,
    type: 'response_item',
    payload: {
      type: 'message',
      id: 'msg-1',
      role: 'user',
      content: [{ type: 'input_text', text: 'hi' }],
    },
  })
  const result = parseCliTranscriptLine('codex', line, 2, 'D:\\tools\\ide-electron')
  assert.equal(result.kind, 'message')
  assert.equal(result.message.content, 'hi')
  assert.equal(result.message.cwd, 'D:\\tools\\ide-electron')
  assert.equal(result.message.sessionId, '') // Codex 对话行不带 session_id，靠回填
})

// ── 跳过 / 脏行 ─────────────────────────────────────────────
test('跳过 bookkeeping 类型（queue-operation/attachment/summary 等）', () => {
  const bookkeeping = [
    ['claude-code', { type: 'queue-operation', operation: 'enqueue', sessionId: 's' }],
    ['claude-code', { type: 'attachment', attachment: { type: 'hook_success' }, sessionId: 's' }],
    ['claude-code', { type: 'last-prompt', content: 'x', sessionId: 's' }],
    ['codebuddy', { type: 'summary', role: 'user', content: [] }],
    ['codex', { type: 'event_msg', payload: { type: 'task_started' } }],
    ['codex', { type: 'turn_aborted', payload: {} }],
  ]
  for (const [kind, obj] of bookkeeping) {
    assert.equal(parseCliTranscriptLine(kind, JSON.stringify(obj), 0), null, `${kind}/${obj.type} 应跳过`)
  }
})

test('脏行 / 非对象行安全跳过', () => {
  assert.equal(parseCliTranscriptLine('claude-code', '{bad json', 0), null)
  assert.equal(parseCliTranscriptLine('claude-code', 'null', 0), null)
  assert.equal(parseCliTranscriptLine('claude-code', '"string"', 0), null)
  assert.equal(parseCliTranscriptLine('claude-code', '   ', 0), null)
})

// ── sessionId 推断 ──────────────────────────────────────────
test('inferSessionIdFromFileName: Claude/CodeBuddy 取文件名，Codex 取 rollout 尾部 uuid', () => {
  assert.equal(inferSessionIdFromFileName('claude-code', 'd4ce710a-7f22-4940.jsonl'), 'd4ce710a-7f22-4940')
  assert.equal(inferSessionIdFromFileName('codebuddy', '01a2255b-2316-7f77.jsonl'), '01a2255b-2316-7f77')
  assert.equal(inferSessionIdFromFileName('codex', 'rollout-2026-12-02T00-12-36-01a23261-22ed.jsonl'), '22ed')
})

// ── CodeBuddy 助手侧行 ──────────────────────────────────────
test('CodeBuddy: reasoning 行从 rawContent.reasoning_text 归一为思考', () => {
  const line = JSON.stringify({
    id: 'cb-r1',
    timestamp: 1797205562216,
    type: 'reasoning',
    content: [],
    rawContent: [{ type: 'reasoning_text', text: '先想一下' }],
    sessionId: 'cb-sess-1',
    cwd: 'd:\\tools\\ide-electron',
  })
  const result = parseCliTranscriptLine('codebuddy', line, 1)
  assert.equal(result.kind, 'message')
  assert.equal(result.message.role, 'assistant')
  assert.equal(result.message.reasoning, '先想一下')
  assert.equal(result.message.content, '')
  assert.equal(result.message.sessionId, 'cb-sess-1')
})

test('CodeBuddy: function_call / function_call_result 归一为 tool 消息', () => {
  const call = parseCliTranscriptLine(
    'codebuddy',
    JSON.stringify({
      id: 'cb-fc',
      timestamp: 1797205563000,
      type: 'function_call',
      callId: 'tool-1',
      name: 'Bash',
      arguments: '{"command":"ls"}',
      sessionId: 'cb-sess-1',
    }),
    2,
  )
  assert.equal(call.message.role, 'tool')
  assert.equal(call.message.tool.callId, 'tool-1')
  assert.equal(call.message.tool.name, 'Bash')
  assert.equal(call.message.tool.status, 'running')
  assert.match(call.message.tool.detail, /"command":"ls"/)

  const ok = parseCliTranscriptLine(
    'codebuddy',
    JSON.stringify({
      id: 'cb-fcr',
      timestamp: 1797205564000,
      type: 'function_call_result',
      callId: 'tool-1',
      name: 'Bash',
      status: 'completed',
      output: { type: 'text', text: 'done' },
      sessionId: 'cb-sess-1',
    }),
    3,
  )
  assert.equal(ok.message.tool.status, 'success')
  assert.equal(ok.message.tool.result, 'done')

  const failed = parseCliTranscriptLine(
    'codebuddy',
    JSON.stringify({
      id: 'cb-fcr2',
      timestamp: 1797205565000,
      type: 'function_call_result',
      callId: 'tool-2',
      status: 'failed',
      output: 'boom',
      sessionId: 'cb-sess-1',
    }),
    4,
  )
  assert.equal(failed.message.tool.status, 'failed')
  assert.equal(failed.message.tool.result, 'boom')
})

test('CodeBuddy: ai-title 作为真标题（不标记为 cwd）', () => {
  const result = parseCliTranscriptLine(
    'codebuddy',
    JSON.stringify({
      id: 'cb-t',
      timestamp: 1797205560000,
      type: 'ai-title',
      aiTitle: '我的会话',
      sessionId: 'cb-sess-1',
    }),
    0,
  )
  assert.equal(result.kind, 'title')
  assert.equal(result.title, '我的会话')
  assert.equal(result.sessionId, 'cb-sess-1')
  assert.notEqual(result.titleIsCwd, true)
})

// ── descriptor 扩展点 ───────────────────────────────────────
test('registerCliAgentDescriptor: 新增 agent 只需一份描述', () => {
  registerCliAgentDescriptor({
    kind: 'fake-agent',
    fields: { id: 'id', sessionId: 'sid', at: 't', content: 'body' },
    blocks: { text: ['txt'] },
    rules: [{ type: 'msg', emit: 'message', roleAs: 'assistant' }],
  })
  const parsed = parseCliTranscriptLine(
    'fake-agent',
    JSON.stringify({
      type: 'msg',
      id: 'f1',
      sid: 'fake-sess',
      t: 12345,
      body: [{ type: 'txt', text: 'hi' }],
    }),
    0,
  )
  assert.equal(parsed.message.content, 'hi')
  assert.equal(parsed.message.sessionId, 'fake-sess')
  assert.equal(parsed.message.role, 'assistant')
  assert.equal(inferSessionIdFromFileName('fake-agent', 'abc.jsonl'), 'abc')
})
