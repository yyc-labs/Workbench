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
