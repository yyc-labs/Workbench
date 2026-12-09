import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { REMOTE_CLOSE_CODES } = loadTsModule('packages/remote-protocol/src/index.ts')
const { RemoteConnection } = loadTsModule('src/core/electron/main/remote-gateway/gateway/connection.ts')
const { RemoteConnectionManager } = loadTsModule('src/core/electron/main/remote-gateway/gateway/connection-manager.ts')
const { GatewayEventBridge } = loadTsModule('src/core/electron/main/remote-gateway/protocol/event-bridge.ts')

function fakeSocket() {
  const handlers = new Map()
  return {
    bufferedAmount: 0,
    closedWith: null,
    terminated: false,
    on(event, handler) {
      handlers.set(event, handler)
    },
    ping() {},
    terminate() {
      this.terminated = true
    },
    close(code, reason) {
      this.closedWith = { code, reason }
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
  const connection = new RemoteConnection(socket, '10.0.0.5', { onFrame() {}, onClose: (_connection, reason, code) => closes.push({ reason, code }) }, () => clock.value)
  return { connection, socket, closes }
}

function createManager(clock, logs) {
  return new RemoteConnectionManager({
    hostId: 'host-1',
    getIdentity: () => ({ hostId: 'host-1', spkiFingerprint: 'fp', certPem: '', privateKeyPem: '' }),
    registry: { find: () => null, touch() {} },
    sessions: {},
    pairing: { handleConnectionClosed() {}, expire() {} },
    router: { handle() {} },
    bridge: new GatewayEventBridge({ now: () => clock.value }),
    log: (level, message) => logs.push(`${level}:${message}`),
    now: () => clock.value,
  })
}

function fakeManagedConnection(clock) {
  return {
    ip: '10.0.0.6',
    state: 'authenticated',
    connectedAt: clock.value,
    lastActivityAt: clock.value,
    closeCall: null,
    get isAuthenticated() {
      return this.state === 'authenticated'
    },
    close(reason, code) {
      this.closeCall = { reason, code }
      this.state = 'closed'
    },
  }
}

test('close sends the structured code and reports it to the close hook', () => {
  const clock = { value: 1_000 }
  const { connection, socket, closes } = createConnection(clock)

  connection.close('device revoked', REMOTE_CLOSE_CODES.deviceRevoked)

  assert.deepEqual(socket.closedWith, { code: 4001, reason: 'device revoked' })
  assert.deepEqual(closes, [{ reason: 'device revoked', code: 4001 }])
})

test('terminate cannot deliver a close frame and reports abnormal closure', () => {
  const clock = { value: 1_000 }
  const { connection, socket, closes } = createConnection(clock)

  connection.terminate('heartbeat timeout')

  assert.equal(socket.terminated, true)
  assert.deepEqual(closes, [{ reason: 'heartbeat timeout', code: 1006 }])
})

test('unparseable frames close with the protocol violation code', () => {
  const clock = { value: 1_000 }
  const { connection, socket, closes } = createConnection(clock)

  socket.emit('message', Buffer.from('not a frame'), false)

  assert.deepEqual(closes, [{ reason: 'protocol violation', code: REMOTE_CLOSE_CODES.protocolViolation }])
})

test('wasAuthenticated survives the state reset that happens before the close hook', () => {
  const clock = { value: 1_000 }
  const { connection } = createConnection(clock)

  assert.equal(connection.wasAuthenticated, false)
  connection.state = 'authenticated'
  connection.close('session idle timeout', REMOTE_CLOSE_CODES.sessionIdle)

  assert.equal(connection.isAuthenticated, false)
  assert.equal(connection.wasAuthenticated, true)
})

test('session lifecycle closes carry idle and expiry codes', () => {
  const clock = { value: 1_000 }
  const logs = []
  const manager = createManager(clock, logs)

  const idle = fakeManagedConnection(clock)
  manager.register(idle)
  clock.value += 31 * 60_000
  manager.cleanup()
  assert.deepEqual(idle.closeCall, { reason: 'session idle timeout', code: REMOTE_CLOSE_CODES.sessionIdle })

  const expired = fakeManagedConnection(clock)
  manager.register(expired)
  clock.value += 13 * 60 * 60_000
  // 期间一直有请求：只有会话总时长超限，空闲计时不触发。
  expired.lastActivityAt = clock.value
  manager.cleanup()
  assert.deepEqual(expired.closeCall, { reason: 'session max duration reached', code: REMOTE_CLOSE_CODES.sessionExpired })
})

test('closed connections are audited with reason and code, authenticated or not', () => {
  const clock = { value: 1_000 }
  const logs = []
  const manager = createManager(clock, logs)

  manager.handleClose({ ip: '10.0.0.7', deviceName: 'Pixel', wasAuthenticated: true }, 'session idle timeout', REMOTE_CLOSE_CODES.sessionIdle)
  manager.handleClose({ ip: '10.0.0.8', wasAuthenticated: false }, 'socket closed', REMOTE_CLOSE_CODES.abnormal)

  assert.deepEqual(logs, ['info:Session closed for Pixel (session idle timeout, code 4004).', 'info:Connection from 10.0.0.8 closed before authentication (socket closed, code 1006).'])
})
