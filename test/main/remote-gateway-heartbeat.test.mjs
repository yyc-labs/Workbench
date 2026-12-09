import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { HEARTBEAT_TIMEOUT_MS } = loadTsModule('packages/remote-protocol/src/index.ts')
const { RemoteConnection } = loadTsModule('src/core/electron/main/remote-gateway/gateway/connection.ts')
const { RemoteConnectionManager } = loadTsModule('src/core/electron/main/remote-gateway/gateway/connection-manager.ts')
const { GatewayEventBridge } = loadTsModule('src/core/electron/main/remote-gateway/protocol/event-bridge.ts')

function fakeSocket() {
  const handlers = new Map()
  return {
    bufferedAmount: 0,
    pings: 0,
    terminated: false,
    on(event, handler) {
      handlers.set(event, handler)
    },
    ping() {
      this.pings += 1
    },
    terminate() {
      this.terminated = true
    },
    close() {
      this.terminated = true
    },
    send() {},
    emit(event, ...args) {
      handlers.get(event)?.(...args)
    },
  }
}

function createConnection(clock) {
  const socket = fakeSocket()
  const closes = []
  const connection = new RemoteConnection(socket, '10.0.0.5', { onFrame() {}, onClose: (_connection, reason) => closes.push(reason) }, () => clock.value)
  return { connection, socket, closes }
}

test('heartbeat tolerates a missed pong and only drops after the timeout window', () => {
  const clock = { value: 1_000 }
  const { connection, socket, closes } = createConnection(clock)

  assert.equal(connection.heartbeat(), true)
  assert.equal(socket.pings, 1)

  // 漏一个 pong（30s）不应当断线：设计允许 120s 无响应。
  clock.value += 60_000
  assert.equal(connection.heartbeat(), true)
  assert.deepEqual(closes, [])

  socket.emit('pong')
  clock.value += HEARTBEAT_TIMEOUT_MS - 1
  assert.equal(connection.heartbeat(), true)
  assert.deepEqual(closes, [])

  clock.value += 1
  assert.equal(connection.heartbeat(), false)
  assert.deepEqual(closes, ['heartbeat timeout'])
})

test('client-initiated ping also refreshes link liveness', () => {
  const clock = { value: 1_000 }
  const { connection, socket, closes } = createConnection(clock)

  for (let index = 0; index < 5; index += 1) {
    clock.value += HEARTBEAT_TIMEOUT_MS - 1
    socket.emit('ping')
    assert.equal(connection.heartbeat(), true)
  }
  assert.deepEqual(closes, [])
  assert.equal(connection.isClosed, false)
})

test('idle cleanup does not treat application silence as heartbeat loss', () => {
  const clock = { value: 1_000 }
  const bridge = new GatewayEventBridge({ now: () => clock.value })
  const manager = new RemoteConnectionManager({
    hostId: 'host-1',
    getIdentity: () => ({ hostId: 'host-1', spkiFingerprint: 'fp', certPem: '', privateKeyPem: '' }),
    registry: { find: () => null, touch() {} },
    sessions: {},
    pairing: { handleConnectionClosed() {}, expire() {} },
    router: { handle() {} },
    bridge,
    log() {},
    now: () => clock.value,
  })
  const connection = {
    ip: '10.0.0.6',
    state: 'authenticated',
    connectedAt: clock.value,
    lastActivityAt: clock.value,
    closeReason: null,
    get isAuthenticated() {
      return this.state === 'authenticated'
    },
    close(reason) {
      this.closeReason = reason
      this.state = 'closed'
    },
  }
  manager.register(connection)

  // 10 分钟内只有心跳 pong、没有任何应用层请求：会话不应被巡检关闭。
  for (let index = 0; index < 20; index += 1) {
    clock.value += 30_000
    manager.cleanup()
  }
  assert.equal(connection.closeReason, null)

  // 真正空闲 30 分钟以上才按会话生命周期关闭。
  clock.value += 21 * 60_000
  manager.cleanup()
  assert.equal(connection.closeReason, 'session idle timeout')
})
