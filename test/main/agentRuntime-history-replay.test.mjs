import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { stripReplayedHistory } = loadTsModule('src/core/electron/main/agent-runtime/sessions/history-replay.ts')
const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

const replayMarker = (boundary) => ({ kind: 'session_info_update', raw: { sessionUpdate: 'session_info_update', _meta: { 'codebuddy.ai/historyReplay': boundary } } })
const userMessage = (content) => ({ type: 'message', message: { id: `m-${content}`, role: 'user', content, at: 1 } })

test('stripReplayedHistory: 本地已有事件时丢弃回放块，开头的回放块保留', () => {
  const envelopes = [{ event: userMessage('本地消息') }, { event: replayMarker('start') }, { event: userMessage('回放消息') }, { event: replayMarker('end') }, { event: replayMarker('start') }, { event: userMessage('首次导入') }, { event: replayMarker('end') }]
  const kept = stripReplayedHistory(envelopes).map((envelope) => envelope.event.message?.content ?? envelope.event.kind)
  assert.deepEqual(kept, ['本地消息'])

  const imported = [replayMarker('start'), userMessage('首次导入'), replayMarker('end')]
  assert.equal(stripReplayedHistory(imported).length, 3)
})

test('loadSession 重放事件日志时跳过历史回放块', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-history-replay-'))
  try {
    const bus = new AgentEventBus()
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
    const append = (eventType, payload) => store.append({ sessionRef: ref, source: 'acp', eventType, payload })
    await append('message', userMessage('本地消息'))
    await append('acp:session_info_update', replayMarker('start'))
    await append('message', userMessage('回放消息'))
    await append('acp:session_info_update', replayMarker('end'))

    const backend = {
      agentId: ref.agentId,
      connectionId: ref.connectionId,
      projectId: ref.projectId,
      protocol: 'acp',
      capabilities: { protocol: 'acp', protocolVersion: 'v1', actions: {}, history: { load: true }, interactions: {}, subagents: {}, authentication: {} },
      cwd: 'D:/proj',
      createSession: async () => ref,
      loadSession: async () => ref,
      sendPrompt: async () => undefined,
      close: async () => undefined,
    }
    const manager = new AgentSessionManager({ store, bus })
    const snapshot = await manager.loadSession(backend, ref.sessionId)
    const contents = snapshot.messages.map((message) => message.content ?? '')
    assert.ok(contents.includes('本地消息'))
    assert.ok(!contents.includes('回放消息'))
    await store.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
