import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const protocol = loadTsModule('packages/remote-protocol/src/index.ts')
const { SessionManager } = loadTsModule('src/core/electron/main/remote-gateway/security/session-manager.ts')
const { RemoteConnectionManager } = loadTsModule('src/core/electron/main/remote-gateway/gateway/connection-manager.ts')
const { GatewayEventBridge } = loadTsModule('src/core/electron/main/remote-gateway/protocol/event-bridge.ts')
const { RemoteCommandRouter } = loadTsModule('src/core/electron/main/remote-gateway/router/remote-command-router.ts')

const GOOD_SIGNATURE = 'good-signature-000000000000'
const BAD_SIGNATURE = 'bad-signature-0000000000000'

function createDeviceKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    privateKey,
    spkiBase64Url: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  }
}

test('auth challenge verifies the exact payload once and expires', () => {
  const device = createDeviceKey()
  let now = 1_000
  const sessions = new SessionManager({ now: () => now })
  const connection = { challenge: null, handshakeSessionId: 'session-1' }
  const issued = sessions.issueChallenge(connection)
  const payload = protocol.buildAuthPayload({
    hostId: 'host-1',
    sessionId: connection.handshakeSessionId,
    deviceId: 'dev-1',
    challenge: protocol.fromBase64Url(issued.challenge),
  })
  const signature = sign('sha256', payload, { key: device.privateKey, dsaEncoding: 'der' }).toString('base64url')
  const trusted = { deviceId: 'dev-1', publicKeySpki: device.spkiBase64Url }

  assert.equal(sessions.verifyAuthentication({ hostId: 'host-1', connection, device: trusted, signatureBase64Url: signature }), true)
  // challenge 单次消费：同一个签名再提交一次必须失败。
  assert.equal(sessions.verifyAuthentication({ hostId: 'host-1', connection, device: trusted, signatureBase64Url: signature }), false)

  // 错误签名不消耗第二次机会这件事不存在：challenge 无论成败都作废。
  const second = sessions.issueChallenge(connection)
  assert.equal(sessions.verifyAuthentication({ hostId: 'host-1', connection, device: trusted, signatureBase64Url: signature }), false)
  const wrongHostPayload = protocol.buildAuthPayload({
    hostId: 'host-2',
    sessionId: connection.handshakeSessionId,
    deviceId: 'dev-1',
    challenge: protocol.fromBase64Url(second.challenge),
  })
  const forged = sign('sha256', wrongHostPayload, { key: device.privateKey, dsaEncoding: 'der' }).toString('base64url')
  assert.equal(sessions.verifyAuthentication({ hostId: 'host-1', connection, device: trusted, signatureBase64Url: forged }), false)

  const third = sessions.issueChallenge(connection)
  const thirdPayload = protocol.buildAuthPayload({
    hostId: 'host-1',
    sessionId: connection.handshakeSessionId,
    deviceId: 'dev-1',
    challenge: protocol.fromBase64Url(third.challenge),
  })
  const thirdSignature = sign('sha256', thirdPayload, { key: device.privateKey, dsaEncoding: 'der' }).toString('base64url')
  now = third.expiresAt + 1
  assert.equal(sessions.verifyAuthentication({ hostId: 'host-1', connection, device: trusted, signatureBase64Url: thirdSignature }), false)
})

function fakeConnection(ip, scopes = []) {
  return {
    ip,
    scopes: [...scopes],
    state: 'awaiting-auth',
    inflight: 0,
    handshakeSessionId: 'session-1',
    responses: [],
    events: [],
    closeReason: null,
    get isAuthenticated() {
      return this.state === 'authenticated'
    },
    sendResponse(requestId, ok, payload) {
      this.responses.push({ requestId, ok, ...payload })
    },
    sendEvent(entry, streamId) {
      this.events.push({ ...entry, streamId })
    },
    hasScope(scope) {
      return this.scopes.includes(scope)
    },
    close(reason) {
      this.closeReason = reason
      this.state = 'closed'
    },
  }
}

function createManager(clock) {
  const bridge = new GatewayEventBridge({ now: () => clock.value })
  const sessions = {
    issueChallenge: () => ({ challenge: 'challenge', expiresAt: clock.value + 10_000 }),
    verifyAuthentication: (input) => input.signatureBase64Url === GOOD_SIGNATURE,
    bindSession: (connection, device, scopes) => {
      connection.state = 'authenticated'
      connection.deviceId = device.deviceId
      connection.scopes = [...scopes]
    },
  }
  const registry = {
    find: (deviceId) => {
      if (deviceId === 'dev-1') return { deviceId: 'dev-1', name: 'Test', revokedAt: null, scopes: ['agent:read'], publicKeySpki: 'spki' }
      if (deviceId === 'revoked-1') return { deviceId: 'revoked-1', name: 'Old', revokedAt: 123, scopes: ['agent:read'], publicKeySpki: 'spki' }
      return null
    },
    touch() {},
  }
  const manager = new RemoteConnectionManager({
    hostId: 'host-1',
    getIdentity: () => ({ hostId: 'host-1', spkiFingerprint: 'fp', certPem: '', privateKeyPem: '' }),
    registry,
    sessions,
    pairing: { handleConnectionClosed() {}, expire() {} },
    router: { handle() {} },
    bridge,
    log() {},
    now: () => clock.value,
  })
  return { manager, bridge }
}

function authRequest(requestId, signature, deviceId = 'dev-1') {
  return { type: 'request', requestId, seq: 1, method: 'auth.request', params: { deviceId, signature } }
}

test('auth rate limit counts failures only and recovers after the window', () => {
  const clock = { value: 1_000 }
  const { manager } = createManager(clock)

  const healthy = fakeConnection('10.0.0.1')
  manager.register(healthy)
  manager.handleFrame(healthy, authRequest('ok-1', GOOD_SIGNATURE))
  assert.equal(healthy.isAuthenticated, true)
  assert.equal(healthy.responses.at(-1)?.ok, true)

  // 先失败三次再正确签名：合法设备不应被自己之前的失败挤掉。
  const flaky = fakeConnection('10.0.0.2')
  manager.register(flaky)
  for (let index = 0; index < 3; index += 1) manager.handleFrame(flaky, authRequest(`bad-${index}`, BAD_SIGNATURE))
  assert.equal(flaky.responses.filter((item) => item.ok === false).length, 3)
  manager.handleFrame(flaky, authRequest('ok-2', GOOD_SIGNATURE))
  assert.equal(flaky.isAuthenticated, true)

  const attacker = fakeConnection('10.0.0.3')
  manager.register(attacker)
  for (let index = 0; index < 5; index += 1) manager.handleFrame(attacker, authRequest(`fail-${index}`, BAD_SIGNATURE))
  assert.equal(attacker.responses.filter((item) => item.error?.code === 'AUTH_FAILED').length, 5)
  assert.equal(attacker.closeReason, null)

  // 达到失败上限后：同一个 IP 的后续认证（即使签名正确）直接断开。
  manager.handleFrame(attacker, authRequest('fail-6', BAD_SIGNATURE))
  assert.equal(attacker.closeReason, 'authentication rate limited')
  const blocked = fakeConnection('10.0.0.3')
  manager.register(blocked)
  manager.handleFrame(blocked, authRequest('ok-3', GOOD_SIGNATURE))
  assert.equal(blocked.closeReason, 'authentication rate limited')
  assert.equal(blocked.isAuthenticated, false)

  // 窗口过期后恢复。
  clock.value += 60_001
  const recovered = fakeConnection('10.0.0.3')
  manager.register(recovered)
  manager.handleFrame(recovered, authRequest('ok-4', GOOD_SIGNATURE))
  assert.equal(recovered.isAuthenticated, true)

  // 已撤销设备：即使签名正确也持续拒绝，不会被当成合法设备。
  const revoked = fakeConnection('10.0.0.4')
  manager.register(revoked)
  manager.handleFrame(revoked, authRequest('revoked-1', GOOD_SIGNATURE, 'revoked-1'))
  assert.equal(revoked.isAuthenticated, false)
  assert.equal(revoked.responses.at(-1)?.error?.code, 'AUTH_FAILED')
})

test('event fan-out filters by scope while replay applies the same filter', async () => {
  const clock = { value: 1_000 }
  const { manager, bridge } = createManager(clock)
  const readOnly = fakeConnection('10.0.0.10', ['approval:read'])
  const full = fakeConnection('10.0.0.11', ['approval:read', 'transcript:read'])
  const anonymous = fakeConnection('10.0.0.12')
  readOnly.state = 'authenticated'
  full.state = 'authenticated'
  for (const connection of [readOnly, full, anonymous]) manager.register(connection)

  manager.broadcast('approval.requested', { request: { id: 'a1' } }, 'approval:read')
  manager.broadcast('agent.session-event', { sessionRef: { sessionId: 's' }, seq: 1, eventId: 'e1', event: { type: 'message' } }, 'transcript:read')

  assert.deepEqual(
    readOnly.events.map((event) => event.event),
    ['approval.requested'],
  )
  assert.deepEqual(
    full.events.map((event) => event.event),
    ['approval.requested', 'agent.session-event'],
  )
  assert.equal(anonymous.events.length, 0)

  // 重放走同一套 Scope 口径：审批事件可见、会话正文事件不可见。
  const replayBridge = new GatewayEventBridge({ now: () => clock.value })
  replayBridge.publish('agent.session-event', { event: { type: 'message', content: 'buffered secret' } }, 'transcript:read')
  replayBridge.publish('approval.requested', { request: { id: 'a2' } }, 'approval:read')
  replayBridge.publish('files.dirty', { projectId: 'p' }, 'project:files:read')
  const router = new RemoteCommandRouter(
    {
      approvals: { list: () => [], respond: () => true },
      localAgent: {},
      loadConfig: () => ({ projects: [] }),
      hostId: 'host-1',
      appVersion: 'test',
      journal: { get: () => undefined },
      bridge: replayBridge,
      now: () => clock.value,
      log() {},
    },
    () => 0,
  )
  const reconnecting = fakeConnection('10.0.0.13', ['approval:read'])
  reconnecting.state = 'authenticated'
  await router.handle(reconnecting, { type: 'request', requestId: 'replay-1', seq: 1, method: 'events.replay', params: { cursor: 0 } })
  const replay = reconnecting.responses.at(-1)
  assert.equal(replay.ok, true)
  assert.equal(replay.data.missed, false)
  assert.deepEqual(
    replay.data.events.map((event) => event.event),
    ['approval.requested'],
  )
  assert.equal(
    replay.data.events.some((event) => event.event === 'agent.session-event' || event.event === 'files.dirty'),
    false,
  )

  // S6：只有 approval:read 的设备调用需要 transcript:read 的历史方法，直接拒绝且不返回正文。
  await router.handle(reconnecting, {
    type: 'request',
    requestId: 'history-1',
    seq: 2,
    method: 'agent.session.history',
    params: { session: { agentId: 'native', connectionId: 'c1', projectId: 'p', sessionId: 't' } },
  })
  const denied = reconnecting.responses.at(-1)
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'PERMISSION_DENIED')
  assert.equal(denied.data, undefined)
})
