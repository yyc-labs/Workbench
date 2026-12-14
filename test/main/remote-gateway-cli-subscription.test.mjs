import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CliSessionSubscriptionService, MAX_CLI_MESSAGE_BATCH, MAX_CLI_SESSION_SUBSCRIPTIONS } = loadTsModule('src/core/electron/main/remote-gateway/cli/cli-session-subscription-service.ts')

function fakeConnection(id, { authenticated = true, scopes = ['transcript:read'] } = {}) {
  return { id, isAuthenticated: authenticated, scopes }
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
  }
}

function makeService({ connections, sessionExists = (sessionId) => sessionId.startsWith('s'), messageCountOf = () => 3 }) {
  return new CliSessionSubscriptionService({
    getConnections: () => connections,
    sessionExists,
    messageCountOf,
  })
}

test('订阅回执带消息数，增量只投给订阅了该会话的连接', () => {
  const c1 = fakeConnection('c1')
  const c2 = fakeConnection('c2')
  const connections = fakeConnections([c1, c2])
  const service = makeService({ connections })

  assert.deepEqual(service.subscribe(c1, 's1'), { sessionId: 's1', messageCount: 3 })
  assert.equal(service.subscriptionCount, 1)
  // 重复订阅幂等：replace 到同一个集合，不重复计数。
  service.subscribe(c1, 's1')
  assert.equal(service.subscriptionCount, 1)

  service.fanout('s1', [{ id: 'm1', content: 'hi' }])
  assert.equal(connections.sent.length, 1)
  assert.equal(connections.sent[0].connectionId, 'c1')
  assert.equal(connections.sent[0].event, 'cli.message')
  assert.equal(connections.sent[0].scope, 'transcript:read')
  assert.deepEqual(connections.sent[0].data, { sessionId: 's1', messages: [{ id: 'm1', content: 'hi' }] })
})

test('退订后不再推送；all 清空该连接全部订阅', () => {
  const c1 = fakeConnection('c1')
  const c2 = fakeConnection('c2')
  const connections = fakeConnections([c1, c2])
  const service = makeService({ connections })

  service.subscribe(c1, 's1')
  service.subscribe(c1, 's2')
  service.subscribe(c2, 's1')
  assert.equal(service.subscriptionCount, 3)

  assert.deepEqual(service.unsubscribe(c1, { sessionId: 's1' }), { sessionId: 's1', all: false, remaining: 1 })
  service.fanout('s1', [{ id: 'm1' }])
  assert.equal(connections.sent.length, 1)
  assert.equal(connections.sent[0].connectionId, 'c2')

  assert.deepEqual(service.unsubscribe(c1, { all: true }), { all: true, remaining: 0 })
  assert.equal(service.subscriptionCount, 1)
})

test('未认证的订阅连接不收正文，连接释放后订阅记账清除', () => {
  const c1 = fakeConnection('c1', { authenticated: false })
  const connections = fakeConnections([c1])
  const service = makeService({ connections })

  service.subscribe(c1, 's1')
  service.fanout('s1', [{ id: 'm1' }])
  assert.equal(connections.sent.length, 0)

  service.release('c1')
  assert.equal(service.subscriptionCount, 0)
  c1.isAuthenticated = true
  service.fanout('s1', [{ id: 'm2' }])
  assert.equal(connections.sent.length, 0)
})

test('不存在的会话与超限订阅抛错，由 controller 映射成协议错误码', () => {
  const c1 = fakeConnection('c1')
  const connections = fakeConnections([c1])
  const service = makeService({ connections, sessionExists: (id) => id.startsWith('s') })

  assert.throws(() => service.subscribe(c1, 'missing'), /SESSION_NOT_FOUND/)
  for (let i = 0; i < MAX_CLI_SESSION_SUBSCRIPTIONS; i += 1) service.subscribe(c1, `s${i}`)
  assert.throws(() => service.subscribe(c1, 's-overflow'), /SUBSCRIPTION_LIMIT/)

  service.releaseAll()
  assert.equal(service.subscriptionCount, 0)
})

test('超长单条消息截断并标注 truncated，避免撑爆单帧被静默丢弃', () => {
  const c1 = fakeConnection('c1')
  const connections = fakeConnections([c1])
  const service = makeService({ connections })
  service.subscribe(c1, 's1')

  service.fanout('s1', [{ id: 'long', content: 'x'.repeat(60 * 1024) }])
  assert.equal(connections.sent.length, 1)
  const delivered = connections.sent[0].data.messages[0]
  assert.equal(delivered.truncated, true)
  assert.ok(delivered.content.length < 60 * 1024)
})

test('一次追加超过批量上限时分批下发，消息不丢不重', () => {
  const c1 = fakeConnection('c1')
  const connections = fakeConnections([c1])
  const service = makeService({ connections })
  service.subscribe(c1, 's1')

  const total = MAX_CLI_MESSAGE_BATCH + 5
  const messages = Array.from({ length: total }, (_, index) => ({ id: `m${index}` }))
  service.fanout('s1', messages)

  assert.equal(connections.sent.length, 2)
  assert.deepEqual(
    connections.sent.flatMap((entry) => entry.data.messages),
    messages,
  )
})
