import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { TranscriptAgentAdapter } = loadTsModule('src/core/electron/main/agent-runtime/adapters/transcript/transcript-adapter.ts')

const sessions = [
  { sessionId: 's1', agentKind: 'claude-code', projectId: 'p1', cwd: 'D:/p1', title: '会话一', firstAt: 1, lastActivityAt: 30, messageCount: 2 },
  { sessionId: 's2', agentKind: 'claude-code', projectId: 'p2', cwd: 'D:/p2', title: '会话二', firstAt: 2, lastActivityAt: 20, messageCount: 1 },
  { sessionId: 's3', agentKind: 'codebuddy', projectId: 'p1', cwd: 'D:/p1', title: '会话三', firstAt: 3, lastActivityAt: 10, messageCount: 0 },
]

const histories = {
  s1: [
    { id: 'm1', role: 'user', content: '问题', at: 1, sessionId: 's1', projectId: 'p1', cwd: 'D:/p1' },
    {
      id: 'm2',
      role: 'tool',
      content: '',
      at: 2,
      sessionId: 's1',
      projectId: 'p1',
      tool: { callId: 'call-1', name: 'Bash', status: 'success', detail: 'ls', result: 'a.ts' },
    },
  ],
  s2: [],
  s3: [],
}

function createSource() {
  let sink = null
  return {
    listSessions: (projectId) => (projectId ? sessions.filter((session) => session.projectId === projectId) : [...sessions]),
    getSessionHistory: (sessionId) => histories[sessionId] ?? [],
    setMessageSink: (next) => {
      sink = next
    },
    emit: (sessionId, messages) => sink?.(sessionId, messages),
  }
}

test('list / get: 只读会话索引、分页与消息映射', async () => {
  const source = createSource()
  const adapter = new TranscriptAgentAdapter({ source })
  const page = await adapter.repository.list({ limit: 2 })
  assert.deepEqual(
    page.items.map((item) => item.title),
    ['会话一', '会话二'],
  )
  assert.equal(page.nextCursor, '2')

  const next = await adapter.repository.list({ limit: 2, cursor: '2' })
  assert.deepEqual(
    next.items.map((item) => item.title),
    ['会话三'],
  )
  assert.equal(next.nextCursor, undefined)

  const filtered = await adapter.repository.list({ limit: 10, projectId: 'p1', agentId: 'claude-code' })
  assert.deepEqual(
    filtered.items.map((item) => item.title),
    ['会话一'],
  )
})

test('get: 会话快照 authority=local，工具状态映射', async () => {
  const adapter = new TranscriptAgentAdapter({ source: createSource() })
  const ref = {
    agentId: 'claude-code',
    connectionId: adapter.connectionIdFor('claude-code'),
    projectId: 'p1',
    sessionId: 's1',
  }
  const snapshot = await adapter.repository.get(ref)
  assert.equal(snapshot.authority, 'local')
  assert.equal(snapshot.session.title, '会话一')
  assert.equal(snapshot.session.capabilities.actions.send, false)
  assert.equal(snapshot.session.capabilities.history.list, true)
  assert.equal(snapshot.messages.length, 2)
  assert.equal(snapshot.messages[1].tool.status, 'success')
  assert.equal(snapshot.messages[1].source, 'transcript')
  assert.equal(snapshot.messages[0].blocks[0].kind, 'text')
})

test('subscribe: 增量消息转成统一事件', async () => {
  const source = createSource()
  const adapter = new TranscriptAgentAdapter({ source })
  const ref = {
    agentId: 'claude-code',
    connectionId: adapter.connectionIdFor('claude-code'),
    projectId: 'p1',
    sessionId: 's1',
  }
  const received = []
  const off = adapter.repository.subscribe(ref, (envelope) => received.push(envelope))

  source.emit('s1', [{ id: 'm3', role: 'assistant', content: '回答', at: 3, sessionId: 's1' }])
  assert.equal(received.length, 1)
  assert.equal(received[0].sessionRef.sessionId, 's1')
  assert.equal(received[0].event.type, 'message')
  assert.equal(received[0].event.message.content, '回答')

  off()
  source.emit('s1', [{ id: 'm4', role: 'assistant', content: '再来', at: 4, sessionId: 's1' }])
  assert.equal(received.length, 1)
})

test('refForSession: 同一 Agent kind 使用稳定连接 id', () => {
  const adapter = new TranscriptAgentAdapter({ source: createSource() })
  const first = adapter.refForSession(sessions[0])
  const second = adapter.refForSession({ ...sessions[0], projectId: 'p9' })
  assert.equal(first.connectionId, second.connectionId)
  assert.notEqual(first.connectionId, adapter.refForSession(sessions[2]).connectionId)
  assert.equal(first.projectId, 'p1')
})
