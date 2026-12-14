import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const protocol = loadTsModule('packages/remote-protocol/src/index.ts')

test('envelope parsing enforces version, strict fields and frame limits', () => {
  const V = protocol.PROTOCOL_VERSION
  assert.equal(V, 2)
  const request = JSON.stringify({ v: V, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: { v: V } })
  const parsed = protocol.parseRemoteFrame(request, 1024)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.envelope.method, 'hello')

  const extraField = JSON.stringify({ v: V, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: {}, extra: true })
  assert.equal(protocol.parseRemoteFrame(extraField, 1024).ok, false)

  // 旧版本不复用协议违规：必须给出可识别的升级信号，客户端才能停止重连。
  const oldVersion = protocol.parseRemoteFrame(JSON.stringify({ v: 1, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: {} }), 1024)
  assert.equal(oldVersion.ok, false)
  assert.equal(oldVersion.code, 'UPGRADE_REQUIRED')
  const futureVersion = protocol.parseRemoteFrame(JSON.stringify({ v: V + 1, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: {} }), 1024)
  assert.equal(futureVersion.code, 'UPGRADE_REQUIRED')

  const oversized = protocol.parseRemoteFrame(request, 8)
  assert.equal(oversized.ok, false)
  assert.equal(oversized.code, 'PAYLOAD_TOO_LARGE')

  const event = JSON.stringify({ v: V, type: 'event', event: 'agent.status', streamId: 's', seq: 2, ts: 1, data: {} })
  assert.equal(protocol.parseRemoteFrame(event, 1024).ok, true)
})

test('auth payload uses fixed purpose prefix and big-endian length prefixes', () => {
  const payload = protocol.buildAuthPayload({
    hostId: 'h',
    sessionId: 's1',
    deviceId: 'd',
    challenge: new Uint8Array([0xaa, 0xbb]),
  })
  const hex = Buffer.from(payload).toString('hex')
  const purposeHex = Buffer.from('workbench-remote-auth/v1').toString('hex')
  const expected = `${purposeHex}00` + '000168' + '00027331' + '000164' + '0002aabb'
  assert.equal(hex, expected)
})

test('pairing code is deterministic, alphanumeric and uppercase', async () => {
  const first = await protocol.derivePairingCode({ spki: 'spki-value', devicePublicKey: 'pub', nonce: 'nonce' })
  const second = await protocol.derivePairingCode({ spki: 'spki-value', devicePublicKey: 'pub', nonce: 'nonce' })
  assert.equal(first, second)
  assert.match(first, /^[A-Z0-9]{6}$/)
  const other = await protocol.derivePairingCode({ spki: 'spki-value', devicePublicKey: 'pub', nonce: 'nonce-2' })
  assert.notEqual(first, other)
})

test('pairing payload round-trips and detects expiry', () => {
  const payload = {
    v: protocol.PROTOCOL_VERSION,
    hostId: 'host',
    addr: [{ ip: '192.168.1.10', port: 43128 }],
    spki: 'A'.repeat(43),
    nonce: 'B'.repeat(43),
    exp: 1_800_000_000_000,
  }
  const encoded = protocol.encodePairingPayload(payload)
  assert.deepEqual(protocol.parsePairingPayload(encoded), payload)
  assert.equal(protocol.isPairingPayloadExpired(payload, payload.exp + 1), true)
  assert.equal(protocol.isPairingPayloadExpired(payload, payload.exp - 1), false)
  const broken = JSON.parse(encoded)
  broken.addr = []
  assert.equal(protocol.parsePairingPayload(JSON.stringify(broken)), null)
})

test('approval params are strict', () => {
  const respond = protocol.METHOD_PARAMS_SCHEMAS['approval.respond']
  assert.equal(respond.safeParse({ approvalId: 'a', approved: true, answers: [['x', 'y']] }).success, true)
  assert.equal(respond.safeParse({ approvalId: 'a', approved: true, answers: 'x' }).success, false)
})

test('scope map separates read and write capabilities', () => {
  assert.equal(protocol.METHOD_SCOPE['agent.session.history'], 'transcript:read')
  assert.equal(protocol.METHOD_SCOPE['agent.session.send'], 'agent:send')
  assert.equal(protocol.METHOD_SCOPE['agent.session.archive'], 'agent:send')
  assert.equal(protocol.METHOD_SCOPE['approval.respond'], 'approval:respond')
  assert.equal(protocol.METHOD_SCOPE['device.getInfo'], null)
  assert.deepEqual(protocol.normalizeRemoteScopes(['agent:send', 'bogus', 'system:read']), ['system:read', 'agent:send'])
})

test('models list stays agent:read and strictly parsed', () => {
  assert.equal(protocol.METHOD_SCOPE['agent.models.list'], 'agent:read')
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.models.list'].safeParse({}).success, true)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.models.list'].safeParse({ all: true }).success, false)
})

test('agents list stays agent:read and strictly parsed', () => {
  assert.equal(protocol.METHOD_SCOPE['agent.agents.list'], 'agent:read')
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.agents.list'].safeParse({}).success, true)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.agents.list'].safeParse({ force: true }).success, false)
})

test('model dto never carries credentials', () => {
  const parsed = protocol.remoteModelSchema.safeParse({
    id: 'm1',
    name: 'Sonnet',
    protocol: 'anthropic_messages',
    model: 'claude-sonnet-4',
    contextWindow: 200_000,
    supportsVision: true,
    enabled: true,
    // 电脑侧一旦误传凭据，这里必须拒收
    apiKey: 'sk-secret',
    baseUrl: 'https://example.invalid',
  })
  assert.equal(parsed.success, false)

  const ok = protocol.remoteModelSchema.safeParse({ id: 'm1', name: 'Sonnet', contextWindow: 200_000 })
  assert.equal(ok.success, true)
})

test('git and run-task views are read-only under existing scopes', () => {
  for (const method of ['project.git.status', 'project.tasks.status', 'project.tasks.output']) {
    assert.equal(protocol.METHOD_SCOPE[method], 'project:read')
    assert.equal(protocol.MUTATING_METHODS.includes(method), false)
  }
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['project.git.status'].safeParse({ projectId: 'p' }).success, true)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['project.git.status'].safeParse({}).success, false)

  const taskOutput = protocol.METHOD_PARAMS_SCHEMAS['project.tasks.output']
  assert.equal(taskOutput.safeParse({ projectId: 'p', taskId: 't' }).success, true)
  assert.equal(taskOutput.safeParse({ projectId: 'p', taskId: 't', maxBytes: 4096 }).success, true)
  // 超过 16K 上限直接拒，防止把整份构建日志塞进单帧。
  assert.equal(taskOutput.safeParse({ projectId: 'p', taskId: 't', maxBytes: 32 * 1024 }).success, false)
})

test('unified session methods replace cli.* and keep scope split', () => {
  assert.equal(protocol.isRemoteMethod('agent.session.create'), true)
  assert.equal(protocol.isRemoteMethod('agent.sessions.list'), true)
  assert.equal(protocol.isRemoteMethod('agent.session.history'), true)
  assert.equal(protocol.isRemoteMethod('agent.session.send'), true)
  // 手机统一页面落地后旧 cli.* 通道整体下线，只保留 agent.session.*。
  assert.equal(protocol.isRemoteMethod('cli.sessions.list'), false)
  assert.equal(protocol.isRemoteMethod('cli.session.history'), false)
  assert.equal(
    protocol.REMOTE_METHODS.some((method) => method.startsWith('cli.')),
    false,
  )

  assert.equal(protocol.METHOD_SCOPE['agent.session.create'], 'agent:send')
  assert.equal(protocol.METHOD_SCOPE['agent.sessions.list'], 'agent:read')
  assert.equal(protocol.METHOD_SCOPE['agent.session.history'], 'transcript:read')
  assert.equal(protocol.METHOD_SCOPE['agent.session.subscribe'], 'transcript:read')
  assert.equal(protocol.METHOD_SCOPE['agent.session.send'], 'agent:send')
  assert.equal(protocol.METHOD_SCOPE['agent.session.cancel'], 'agent:cancel')

  // 只读/订阅类方法不落命令日志；写操作必须幂等。
  assert.equal(protocol.MUTATING_METHODS.includes('agent.sessions.list'), false)
  assert.equal(protocol.MUTATING_METHODS.includes('agent.session.subscribe'), false)
  assert.equal(protocol.MUTATING_METHODS.includes('agent.session.create'), true)
  assert.equal(protocol.MUTATING_METHODS.includes('agent.session.send'), true)
  assert.equal(protocol.MUTATING_METHODS.includes('agent.session.cancel'), true)

  const list = protocol.METHOD_PARAMS_SCHEMAS['agent.sessions.list']
  assert.equal(list.safeParse({}).success, true)
  assert.equal(list.safeParse({ agentId: 'qodercn', includeRemote: true, limit: 20 }).success, true)
  assert.equal(list.safeParse({ limit: 999 }).success, false)

  const create = protocol.METHOD_PARAMS_SCHEMAS['agent.session.create']
  assert.equal(create.safeParse({ agentId: 'native', projectId: 'p1' }).success, true)
  assert.equal(create.safeParse({ agentId: 'native', projectId: 'p1', modelId: 'm1' }).success, true)
  assert.equal(create.safeParse({ projectId: 'p1' }).success, false)

  const session = { agentId: 'qodercn', connectionId: 'c1', sessionId: 's1' }
  const send = protocol.METHOD_PARAMS_SCHEMAS['agent.session.send']
  assert.equal(send.safeParse({ session, text: 'hi', operationId: 'op-1' }).success, true)
  assert.equal(send.safeParse({ session, text: 'hi' }).success, false)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.session.history'].safeParse({ session }).success, true)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.session.history'].safeParse({}).success, false)
})
