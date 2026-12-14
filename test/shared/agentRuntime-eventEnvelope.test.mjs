import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AGENT_EVENT_SCHEMA_VERSION, createStoredEvent, storedEventDedupeKeys, isAgentStoredEvent, toSessionEventEnvelope } = loadTsModule('src/core/shared/agentRuntime/eventEnvelope.ts')

const ref = { agentId: 'qodercn', connectionId: 'c1', projectId: 'p1', sessionId: 's1' }

test('createStoredEvent: 默认 schemaVersion 与 receivedAt，规范化 sessionRef', () => {
  const event = createStoredEvent({
    eventId: 'e1',
    seq: 0,
    sessionRef: { ...ref, agentId: ' qodercn ' },
    source: 'acp',
    eventType: 'message-block',
    payload: { type: 'message-block' },
  })
  assert.equal(event.schemaVersion, AGENT_EVENT_SCHEMA_VERSION)
  assert.equal(event.sessionRef.agentId, 'qodercn')
  assert.ok(event.receivedAt > 0)
})

test('createStoredEvent: 非法 eventId / seq 直接报错', () => {
  assert.throws(() => createStoredEvent({ eventId: ' ', seq: 0, sessionRef: ref, source: 'acp', eventType: 'x', payload: null }))
  assert.throws(() => createStoredEvent({ eventId: 'e1', seq: -1, sessionRef: ref, source: 'acp', eventType: 'x', payload: null }))
  assert.throws(() => createStoredEvent({ eventId: 'e1', seq: 1.5, sessionRef: ref, source: 'acp', eventType: 'x', payload: null }))
})

test('storedEventDedupeKeys: eventId 永远生效，协议 id 作为辅助键', () => {
  const keys = storedEventDedupeKeys({ eventId: 'e1', sessionRef: ref, source: 'acp', protocolEventId: '42' })
  assert.equal(keys.length, 2)
  assert.equal(keys[0], 'event:e1')
  assert.match(keys[1], /^protocol:qodercn\u0000c1\u0000p1\u0000s1:acp:42$/)

  assert.deepEqual(storedEventDedupeKeys({ eventId: 'e1', sessionRef: ref, source: 'acp' }), ['event:e1'])
})

test('isAgentStoredEvent: 结构校验', () => {
  const event = createStoredEvent({ eventId: 'e1', seq: 3, sessionRef: ref, source: 'native', eventType: 'message', payload: {} })
  assert.equal(isAgentStoredEvent(event), true)
  assert.equal(isAgentStoredEvent(null), false)
  assert.equal(isAgentStoredEvent({ ...event, seq: '3' }), false)
  assert.equal(isAgentStoredEvent({ ...event, source: 'other' }), false)
  assert.equal(isAgentStoredEvent({ ...event, sessionRef: { agentId: 'a' } }), false)
})

test('toSessionEventEnvelope: payload 作为业务事件、引用完整会话身份', () => {
  const event = createStoredEvent({ eventId: 'e1', seq: 1, sessionRef: ref, source: 'acp', eventType: 'usage', payload: { type: 'usage' } })
  const envelope = toSessionEventEnvelope(event)
  assert.deepEqual(envelope.sessionRef, ref)
  assert.deepEqual(envelope.event, { type: 'usage' })
})
