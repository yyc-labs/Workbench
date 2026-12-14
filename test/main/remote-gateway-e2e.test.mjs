import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, X509Certificate } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import WebSocket from 'ws'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const protocol = loadTsModule('packages/remote-protocol/src/index.ts')
const { RemoteGatewayService } = loadTsModule('src/core/electron/main/remote-gateway/remote-gateway-service.ts')

const PORT = 45231

function createTempDir() {
  return mkdtempSync(join(tmpdir(), 'workbench-gateway-e2e-'))
}

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`),
    decryptString: (buffer) => buffer.toString().slice(4),
  }
}

function createDeviceKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    privateKey,
    spki: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    spkiBase64Url: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  }
}

class TestClient {
  constructor(socket) {
    this.socket = socket
    this.seq = 0
    this.pending = new Map()
    this.events = []
    this.waiters = []
    socket.on('message', (data) => {
      const parsed = protocol.parseRemoteFrame(data.toString(), 512 * 1024)
      assert.equal(parsed.ok, true)
      const envelope = parsed.envelope
      if (envelope.type === 'response') {
        const waiter = this.pending.get(envelope.requestId)
        if (waiter) {
          this.pending.delete(envelope.requestId)
          waiter.resolve(envelope)
        }
        return
      }
      if (envelope.type === 'event') {
        this.events.push(envelope)
        for (const waiter of [...this.waiters]) waiter(envelope)
      }
    })
  }

  request(method, params, timeoutMs = 5000) {
    const requestId = `req-${++this.seq}`
    const frame = JSON.stringify({ v: 2, type: 'request', requestId, seq: this.seq, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout: ${method}`)), timeoutMs)
      this.pending.set(requestId, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
      })
      this.socket.send(frame)
    })
  }

  waitForEvent(name, timeoutMs = 5000) {
    const existing = this.events.find((event) => event.event === name && !event.__consumed)
    if (existing) {
      existing.__consumed = true
      return Promise.resolve(existing)
    }
    return new Promise((resolve, reject) => {
      const handler = (event) => {
        if (event.event !== name || event.__consumed) return
        event.__consumed = true
        clearTimeout(timer)
        this.waiters = this.waiters.filter((item) => item !== handler)
        resolve(event)
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((item) => item !== handler)
        reject(new Error(`Timeout waiting for ${name}`))
      }, timeoutMs)
      this.waiters.push(handler)
    })
  }
}

function pickPrivateAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(net.address)) return net.address
    }
  }
  return null
}

test('remote gateway completes pairing, auth-scoped calls and planned rotation over real WSS', async (t) => {
  const bindAddress = pickPrivateAddress()
  if (!bindAddress) {
    t.skip('No private IPv4 interface available on this machine.')
    return
  }
  const dir = createTempDir()
  const rendererEvents = []
  const config = {
    projects: [],
    theme: 'system',
    remoteGateway: { enabled: true, port: PORT, bindAddress },
  }
  const service = new RemoteGatewayService({
    userDataPath: dir,
    loadConfig: () => config,
    updateConfig: async (patch) => {
      Object.assign(config, patch)
      return config
    },
    approvals: { list: () => [], respond: () => true },
    localAgent: {
      listRuns: async () => [],
      listArchivedThreads: async () => [],
      getThread: async () => [],
    },
    safeStorage: fakeSafeStorage(),
    appVersion: 'test',
    emitRendererEvent: (event) => rendererEvents.push(event),
    now: () => Date.now(),
  })

  let socket = null
  try {
    const status = await service.start(false)
    assert.equal(status.running, true, status.error)
    assert.ok(status.identity?.spkiFingerprint)
    assert.ok(status.pairing?.nonce)

    socket = new WebSocket(`wss://${bindAddress}:${status.port}/ws`, { rejectUnauthorized: false })
    await new Promise((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    socket.removeAllListeners('error')
    const peer = new X509Certificate(socket._socket.getPeerCertificate().raw)
    const peerSpki = createHash('sha256')
      .update(peer.publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64url')
    assert.equal(peerSpki, status.identity.spkiFingerprint)
    assert.ok(peer.subjectAltName.includes(`IP Address:${bindAddress}`))
    const client = new TestClient(socket)

    const device = createDeviceKey()
    const hello = await client.request('hello', { v: 2, deviceId: 'dev-1', deviceName: 'Test Phone', platform: 'android' })
    assert.equal(hello.ok, true)
    const helloData = hello.data
    assert.equal(helloData.hostId.length > 0, true)

    const unauthCall = await client.request('project.list', {})
    assert.equal(unauthCall.ok, false)
    assert.equal(unauthCall.error.code, 'AUTH_REQUIRED')

    const pairRequest = await client.request('pair.request', {
      nonce: status.pairing.nonce,
      deviceId: 'dev-1',
      deviceName: 'Test Phone',
      platform: 'android',
      devicePublicKeySpki: device.spkiBase64Url,
      hardwareBacked: false,
    })
    assert.equal(pairRequest.ok, true)
    const pendingEvent = await client.waitForEvent('pairing.pending')
    assert.match(pendingEvent.data.verificationCode, /^[A-Z0-9]{6}$/)

    const pending = (await service.getStatus()).pendingPairing
    assert.ok(pending)
    const approved = await service.approvePairing({
      requestId: pending.requestId,
      scopes: ['system:read', 'project:read', 'agent:read', 'transcript:read', 'approval:read'],
    })
    assert.equal(approved, true)
    await client.waitForEvent('pairing.approved')
    await client.waitForEvent('connection.ready')

    const info = await client.request('device.getInfo', {})
    assert.equal(info.ok, true)
    assert.equal(info.data.deviceId, 'dev-1')
    assert.equal(info.data.scopes.includes('agent:send'), false)

    const sessionRef = { agentId: 'native', connectionId: 'c1', projectId: 'p', sessionId: 't' }
    const denied = await client.request('agent.session.send', { session: sessionRef, text: 'hi', operationId: 'op-1' })
    assert.equal(denied.ok, false)
    assert.equal(denied.error.code, 'PERMISSION_DENIED')

    // 归档/恢复属于写操作：只有 agent:send 的设备才能调，读权限设备必须被拒。
    const archiveDenied = await client.request('agent.session.archive', { session: sessionRef, archived: false })
    assert.equal(archiveDenied.ok, false)
    assert.equal(archiveDenied.error.code, 'PERMISSION_DENIED')

    const projects = await client.request('project.list', {})
    assert.equal(projects.ok, true)
    assert.deepEqual(projects.data.projects, [])
    assert.deepEqual(projects.data.folders, [])
    assert.deepEqual(projects.data.tags, [])

    await service.regenerateHostKey('planned')
    const announced = await client.waitForEvent('hostKey.announced')
    assert.match(announced.data.spki, /^[A-Za-z0-9_-]{20,}$/)

    const statusAfter = await service.getStatus()
    assert.equal(statusAfter.deviceCount, 1)
    assert.equal(statusAfter.activeSessions, 1)

    // 渲染层不再轮询：状态与日志都必须由主进程推送。
    await new Promise((resolve) => setTimeout(resolve, 300))
    const logsBeforeToggle = rendererEvents.filter((event) => event.kind === 'log')
    assert.ok(logsBeforeToggle.some((event) => event.entry.message.includes('Approved pairing for')))

    // 关掉日志开关：网关不能重启（在线设备不掉线），之后不再推日志，但状态推送照旧。
    const toggled = await service.saveConfig({ enabled: true, port: PORT, bindAddress, auditLog: false })
    assert.equal(toggled.config.auditLog, false)
    assert.equal(toggled.status.running, true)
    const stillAlive = await client.request('device.getInfo', {})
    assert.equal(stillAlive.ok, true)

    const revoked = await service.revokeDevice('dev-1')
    assert.equal(revoked, true)
    await new Promise((resolve) => socket.once('close', resolve))
    assert.equal((await service.getStatus()).activeSessions, 0)

    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(rendererEvents.filter((event) => event.kind === 'log').length, logsBeforeToggle.length)
    const pushedStatuses = rendererEvents.filter((event) => event.kind === 'status')
    assert.ok(pushedStatuses.length > 0)
    assert.equal(pushedStatuses.at(-1).status.activeSessions, 0)
  } finally {
    socket?.close()
    await service.shutdown()
    const afterStop = await service.getStatus()
    assert.equal(afterStop.running, false)
    await new Promise((resolve, reject) => {
      const probe = new WebSocket(`wss://${bindAddress}:${PORT}/ws`, { rejectUnauthorized: false })
      probe.once('open', () => reject(new Error('port still listening')))
      probe.once('error', () => {
        probe.close()
        resolve()
      })
    })
    rmSync(dir, { recursive: true, force: true })
  }
})

async function readCertFromStatus(status) {
  const fs = await import('node:fs')
  return fs.readFileSync(join(status.__dir ?? '', 'unused'), 'utf8').toString()
}
