import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const protocol = loadTsModule('packages/remote-protocol/src/index.ts')

test('envelope parsing enforces version, strict fields and frame limits', () => {
  const request = JSON.stringify({ v: 1, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: { v: 1 } })
  const parsed = protocol.parseRemoteFrame(request, 1024)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.envelope.method, 'hello')

  const extraField = JSON.stringify({ v: 1, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: {}, extra: true })
  assert.equal(protocol.parseRemoteFrame(extraField, 1024).ok, false)

  const wrongVersion = JSON.stringify({ v: 2, type: 'request', requestId: 'r1', seq: 1, method: 'hello', params: {} })
  assert.equal(protocol.parseRemoteFrame(wrongVersion, 1024).ok, false)

  const oversized = protocol.parseRemoteFrame(request, 8)
  assert.equal(oversized.ok, false)
  assert.equal(oversized.code, 'PAYLOAD_TOO_LARGE')

  const event = JSON.stringify({ v: 1, type: 'event', event: 'agent.status', streamId: 's', seq: 2, ts: 1, data: {} })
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
    v: 1,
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

test('method params are strict and modelId is optional', () => {
  const create = protocol.METHOD_PARAMS_SCHEMAS['agent.create']
  assert.equal(create.safeParse({ projectId: 'p', prompt: 'hi' }).success, true)
  assert.equal(create.safeParse({ projectId: 'p', prompt: 'hi', modelId: 'm' }).success, true)
  assert.equal(create.safeParse({ projectId: 'p', prompt: 'hi', extra: 1 }).success, false)
  assert.equal(create.safeParse({ projectId: 'p' }).success, false)

  const respond = protocol.METHOD_PARAMS_SCHEMAS['approval.respond']
  assert.equal(respond.safeParse({ approvalId: 'a', approved: true, answers: [['x', 'y']] }).success, true)
  assert.equal(respond.safeParse({ approvalId: 'a', approved: true, answers: 'x' }).success, false)
})

test('scope map separates read and write capabilities', () => {
  assert.equal(protocol.METHOD_SCOPE['agent.threads.history'], 'transcript:read')
  assert.equal(protocol.METHOD_SCOPE['agent.send'], 'agent:send')
  assert.equal(protocol.METHOD_SCOPE['agent.threads.archive'], 'agent:send')
  assert.equal(protocol.METHOD_SCOPE['approval.respond'], 'approval:respond')
  assert.equal(protocol.METHOD_SCOPE['device.getInfo'], null)
  assert.deepEqual(protocol.normalizeRemoteScopes(['agent:send', 'bogus', 'system:read']), ['system:read', 'agent:send'])
})

test('thread archive params require project, thread and an explicit archived flag', () => {
  const schema = protocol.METHOD_PARAMS_SCHEMAS['agent.threads.archive']
  assert.equal(schema.safeParse({ projectId: 'p', threadId: 't', archived: false }).success, true)
  assert.equal(schema.safeParse({ projectId: 'p', threadId: 't', archived: true }).success, true)
  assert.equal(schema.safeParse({ projectId: 'p', threadId: 't' }).success, false)
  assert.equal(schema.safeParse({ projectId: 'p', threadId: 't', archived: false, extra: 1 }).success, false)
  assert.equal(protocol.MUTATING_METHODS.includes('agent.threads.archive'), true)
})

test('snapshot params accept an optional non-negative since cutoff', () => {
  const schema = protocol.METHOD_PARAMS_SCHEMAS['agent.snapshot']
  assert.equal(schema.safeParse({}).success, true)
  assert.equal(schema.safeParse({ since: 0 }).success, true)
  assert.equal(schema.safeParse({ since: 1_725_000_000_000 }).success, true)
  assert.equal(schema.safeParse({ since: -1 }).success, false)
  assert.equal(schema.safeParse({ since: 1.5 }).success, false)
})

test('rename and queue methods are scoped, mutating and strictly parsed', () => {
  const rename = protocol.METHOD_PARAMS_SCHEMAS['agent.threads.rename']
  assert.equal(rename.safeParse({ projectId: 'p', threadId: 't', title: '新标题' }).success, true)
  assert.equal(rename.safeParse({ projectId: 'p', threadId: 't' }).success, false)
  assert.equal(rename.safeParse({ projectId: 'p', threadId: 't', title: '   ' }).success, false)
  assert.equal(rename.safeParse({ projectId: 'p', threadId: 't', title: 'x'.repeat(121) }).success, false)
  assert.equal(protocol.METHOD_SCOPE['agent.threads.rename'], 'agent:send')
  assert.equal(protocol.MUTATING_METHODS.includes('agent.threads.rename'), true)

  assert.equal(protocol.METHOD_SCOPE['agent.models.list'], 'agent:read')
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.models.list'].safeParse({}).success, true)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.models.list'].safeParse({ all: true }).success, false)

  // 队列只读看 agent:read，两个动作复用 agent:cancel（不改内容，也不新增 scope）。
  assert.equal(protocol.METHOD_SCOPE['agent.queue.list'], 'agent:read')
  assert.equal(protocol.METHOD_SCOPE['agent.queue.remove'], 'agent:cancel')
  assert.equal(protocol.METHOD_SCOPE['agent.queue.promote'], 'agent:cancel')
  assert.equal(protocol.MUTATING_METHODS.includes('agent.queue.remove'), true)
  assert.equal(protocol.MUTATING_METHODS.includes('agent.queue.promote'), true)
  const queueList = protocol.METHOD_PARAMS_SCHEMAS['agent.queue.list']
  assert.equal(queueList.safeParse({ projectId: 'p' }).success, true)
  assert.equal(queueList.safeParse({ projectId: 'p', runId: 'r' }).success, false)
  for (const method of ['agent.queue.remove', 'agent.queue.promote']) {
    const schema = protocol.METHOD_PARAMS_SCHEMAS[method]
    assert.equal(schema.safeParse({ projectId: 'p', runId: 'r' }).success, true)
    assert.equal(schema.safeParse({ projectId: 'p', runId: 'r', extra: 1 }).success, false)
    assert.equal(schema.safeParse({ projectId: 'p' }).success, false)
  }

  // 队列项可以带原始 prompt（手机「立即发送」靠它走已有的 agent.steer），但仍是严格对象。
  assert.equal(protocol.queueItemSchema.safeParse({ runId: 'r', prompt: '看下这个报错' }).success, true)
  assert.equal(protocol.queueItemSchema.safeParse({ runId: 'r', prompt: null }).success, true)
  assert.equal(protocol.queueItemSchema.safeParse({ runId: 'r', unknownField: 1 }).success, false)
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

test('git, run-task and subagent views are read-only under existing scopes', () => {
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

  assert.equal(protocol.METHOD_SCOPE['agent.subagent.transcript'], 'transcript:read')
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.subagent.transcript'].safeParse({ path: '/tmp/a.json' }).success, true)
  assert.equal(protocol.METHOD_PARAMS_SCHEMAS['agent.subagent.transcript'].safeParse({}).success, false)
})

test('CLI transcript methods are read-only and reuse transcript scope', () => {
  assert.equal(protocol.isRemoteMethod('cli.sessions.list'), true)
  assert.equal(protocol.isRemoteMethod('cli.session.history'), true)

  // 会话正文敏感度同 agent 历史：复用 transcript:read，不新增 scope（已配对设备不需重配）。
  assert.equal(protocol.METHOD_SCOPE['cli.sessions.list'], 'transcript:read')
  assert.equal(protocol.METHOD_SCOPE['cli.session.history'], 'transcript:read')
  // 两个方法都不在 mutating 列表：手机端无写入口。
  assert.equal(protocol.MUTATING_METHODS.includes('cli.sessions.list'), false)
  assert.equal(protocol.MUTATING_METHODS.includes('cli.session.history'), false)

  const list = protocol.METHOD_PARAMS_SCHEMAS['cli.sessions.list']
  assert.equal(list.safeParse({}).success, true)
  assert.equal(list.safeParse({ projectId: 'proj-a' }).success, true)
  assert.equal(list.safeParse({ projectId: 42 }).success, false)

  const history = protocol.METHOD_PARAMS_SCHEMAS['cli.session.history']
  assert.equal(history.safeParse({ sessionId: 'sess-1' }).success, true)
  assert.equal(history.safeParse({ sessionId: 'sess-1', limit: 100, before: 1000 }).success, true)
  assert.equal(history.safeParse({ sessionId: 'sess-1', limit: 9999 }).success, false)
  assert.equal(history.safeParse({}).success, false)
})
