import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentSessionSubscriptionService, MAX_RUNTIME_SESSION_SUBSCRIPTIONS } = loadTsModule('src/core/electron/main/remote-gateway/agent-runtime/agent-session-subscription-service.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

function fakeConnection(id) {
  return { id, isAuthenticated: true, scopes: ['transcript:read'] }
}

function fakeConnections(list) {
  return {
    sent: [],
    find(id) {
      return list.find((connection) => connection.id === id)
    },
    sendTo(connection, event, data, scope) {
      this.sent.push({ connectionId: connection.id, event, data, scope })
    },
    broadcast(event, data, scope) {
      for (const connection of list) this.sent.push({ connectionId: connection.id, event, data, scope })
    },
  }
}

function makeService(connections) {
  return new AgentSessionSubscriptionService({ getConnections: () => connections })
}

const eventPayload = (seq, sessionRef = ref) => ({ kind: 'event', sessionRef, seq, eventId: `e-${seq}`, receivedAt: 1, event: { type: 'queue', queue: [] } })

test('事件只投给订阅了该会话的连接，按 seq 去重', () => {
  const c1 = fakeConnection('c1')
  const c2 = fakeConnection('c2')
  const connections = fakeConnections([c1, c2])
  const service = makeService(connections)

  assert.deepEqual(service.subscribe(c1, ref, 0), { lastSeq: 0 })
  assert.equal(service.subscriptionCount, 1)
  service.subscribe(c1, ref, 0)
  assert.equal(service.subscriptionCount, 1)

  service.fanout(eventPayload(1))
  service.fanout(eventPayload(1))
  service.fanout(eventPayload(2))
  assert.equal(connections.sent.length, 2)
  assert.ok(connections.sent.every((entry) => entry.connectionId === 'c1' && entry.event === 'agent.session-event' && entry.scope === 'transcript:read'))
  assert.deepEqual(
    connections.sent.map((entry) => entry.data.seq),
    [1, 2],
  )

  service.fanout(eventPayload(1, { ...ref, sessionId: 'other' }))
  assert.equal(connections.sent.length, 2)
})

test('退订与连接释放：不再收事件', () => {
  const c1 = fakeConnection('c1')
  const connections = fakeConnections([c1])
  const service = makeService(connections)

  service.subscribe(c1, ref, 0)
  service.unsubscribe(c1, ref)
  service.fanout(eventPayload(1))
  assert.equal(connections.sent.length, 0)

  service.subscribe(c1, ref, 0)
  service.subscribe(c1, { ...ref, sessionId: 'sess-2' }, 0)
  assert.equal(service.subscriptionCount, 2)
  service.release('c1')
  assert.equal(service.subscriptionCount, 0)
})

test('超限订阅抛错，由 controller 映射为 RATE_LIMITED', () => {
  const c1 = fakeConnection('c1')
  const service = makeService(fakeConnections([c1]))
  for (let index = 0; index < MAX_RUNTIME_SESSION_SUBSCRIPTIONS; index += 1) service.subscribe(c1, { ...ref, sessionId: `s${index}` }, 0)
  assert.throws(() => service.subscribe(c1, { ...ref, sessionId: 'overflow' }, 0), /SUBSCRIPTION_LIMIT/)
})

test('超帧事件转 resync，不推进 lastSeq（客户端按历史重拉）', () => {
  const c1 = fakeConnection('c1')
  const connections = fakeConnections([c1])
  const service = makeService(connections)
  service.subscribe(c1, ref, 0)

  const huge = { kind: 'event', sessionRef: ref, seq: 5, eventId: 'e-5', receivedAt: 1, event: { type: 'message-block', block: { text: 'x'.repeat(90 * 1024) } } }
  service.fanout(huge)
  assert.equal(connections.sent.length, 1)
  assert.equal(connections.sent[0].event, 'agent.session-resync')
  assert.equal(connections.sent[0].data.afterSeq, 0)

  service.fanout(eventPayload(6))
  assert.equal(connections.sent.length, 2)
  assert.equal(connections.sent[1].event, 'agent.session-event')
})

test('订阅快照只投给订阅者', () => {
  const c1 = fakeConnection('c1')
  const c2 = fakeConnection('c2')
  const connections = fakeConnections([c1, c2])
  const service = makeService(connections)
  service.subscribe(c1, ref, 0)

  service.fanout({ kind: 'snapshot', snapshot: { session: { ref } } })
  assert.equal(connections.sent.length, 1)
  assert.equal(connections.sent[0].event, 'agent.session-snapshot')
  assert.equal(connections.sent[0].connectionId, 'c1')
})

test('会话元信息按状态级变化广播给所有连接，流式重复推送被去重', () => {
  const connections = fakeConnections([fakeConnection('c1'), fakeConnection('c2')])
  const service = makeService(connections)
  const metaPayload = (status, title = '会话') => ({ kind: 'session-meta', meta: { ref, title, state: 'active', connection: 'ready', auth: 'unknown', turn: { status } } })

  // 未订阅正文也要能收到元信息：手机列表靠它刷新运行态。
  service.fanout(metaPayload('running'))
  assert.equal(connections.sent.length, 2)
  assert.ok(connections.sent.every((entry) => entry.event === 'agent.session-meta' && entry.scope === 'transcript:read'))

  // 同一状态的高频 meta（流式 chunk）不重复广播。
  service.fanout(metaPayload('running'))
  assert.equal(connections.sent.length, 2)

  // 状态真正变化时再广播，手机据此把「运行中」收回「已完成」。
  service.fanout(metaPayload('completed'))
  assert.equal(connections.sent.length, 4)
})
