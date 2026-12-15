import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import WebSocket from 'ws'
import selfsigned from 'selfsigned'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { PROTOCOL_VERSION, REQUEST_RATE_LIMIT_PER_SECOND, UNAUTHENTICATED_RATE_LIMIT_PER_MINUTE } = loadTsModule('packages/remote-protocol/src/index.ts')
const { RemoteConnection } = loadTsModule('src/core/electron/main/remote-gateway/gateway/connection.ts')
const { LanGatewayServer } = loadTsModule('src/core/electron/main/remote-gateway/gateway/lan-server.ts')

function fakeSocket() {
  const handlers = new Map()
  return {
    bufferedAmount: 0,
    sent: [],
    terminated: false,
    on(event, handler) {
      handlers.set(event, handler)
    },
    ping() {},
    terminate() {
      this.terminated = true
    },
    close() {
      this.terminated = true
    },
    send(text) {
      this.sent.push(text)
    },
    emit(event, ...args) {
      handlers.get(event)?.(...args)
    },
  }
}

function requestFrame(seq, requestId = `r${seq}`) {
  return JSON.stringify({ v: PROTOCOL_VERSION, type: 'request', requestId, seq, method: 'hello', params: { v: PROTOCOL_VERSION } })
}

test('超限帧只回 RATE_LIMITED，不再断开整条连接，窗口过后自动恢复', () => {
  const clock = { value: 1_000 }
  const socket = fakeSocket()
  const closes = []
  const frames = []
  const connection = new RemoteConnection(socket, '10.0.0.5', { onFrame: (_connection, envelope) => frames.push(envelope.requestId), onClose: (_connection, reason) => closes.push(reason) }, () => clock.value)

  for (let seq = 1; seq <= REQUEST_RATE_LIMIT_PER_SECOND; seq += 1) {
    socket.emit('message', Buffer.from(requestFrame(seq)), false)
  }
  assert.equal(frames.length, REQUEST_RATE_LIMIT_PER_SECOND)

  // 第 21 帧：拒绝这一帧，但连接必须活着（断开会让在途请求全部作废并触发重连风暴）。
  socket.emit('message', Buffer.from(requestFrame(REQUEST_RATE_LIMIT_PER_SECOND + 1)), false)
  assert.equal(frames.length, REQUEST_RATE_LIMIT_PER_SECOND)
  assert.equal(socket.terminated, false)
  assert.deepEqual(closes, [])
  const rejected = socket.sent.map((frame) => JSON.parse(frame)).find((frame) => frame.type === 'response')
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'RATE_LIMITED')
  assert.equal(rejected.requestId, `r${REQUEST_RATE_LIMIT_PER_SECOND + 1}`)

  // 窗口滑过 1 秒后恢复路由。
  clock.value += 1_000
  socket.emit('message', Buffer.from(requestFrame(REQUEST_RATE_LIMIT_PER_SECOND + 2)), false)
  assert.equal(frames.length, REQUEST_RATE_LIMIT_PER_SECOND + 1)
})

async function createCert() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const keyPair = {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  }
  const result = await selfsigned.generate([{ name: 'commonName', value: 'Workbench rate-limit test' }], {
    keyPair,
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
    ],
  })
  return { cert: result.cert, key: result.private }
}

function startServer() {
  const connections = []
  const server = new LanGatewayServer({
    hooks: { onFrame() {}, onClose() {} },
    onConnection: (connection) => connections.push(connection),
    log: () => {},
  })
  return { server, connections }
}

function openSocket(url) {
  const socket = new WebSocket(url, { rejectUnauthorized: false })
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(socket))
    socket.once('error', reject)
  })
}

function closeSocket(socket) {
  return new Promise((resolve) => {
    socket.once('close', resolve)
    socket.close()
  })
}

test('未认证升级限流仍然生效：连续超额的陌生连接会被拒', async (t) => {
  const { cert, key } = await createCert()
  const { server } = startServer()
  const port = await server.start({ certPem: cert, keyPem: key, bindAddress: '127.0.0.1', port: 0 })
  const url = `wss://127.0.0.1:${port}/ws`
  t.after(() => server.stop())
  try {
    for (let index = 0; index < UNAUTHENTICATED_RATE_LIMIT_PER_MINUTE; index += 1) {
      const socket = await openSocket(url)
      await closeSocket(socket)
    }
    await assert.rejects(openSocket(url))
  } finally {
    await server.stop()
  }
})

test('刚认证过又被服务端关闭的 IP，重连不再消耗未认证升级额度', async (t) => {
  const { cert, key } = await createCert()
  const { server, connections } = startServer()
  const port = await server.start({ certPem: cert, keyPem: key, bindAddress: '127.0.0.1', port: 0 })
  const url = `wss://127.0.0.1:${port}/ws`
  t.after(() => server.stop())
  try {
    const first = await openSocket(url)
    const connection = connections.at(-1)
    assert.ok(connection)
    connection.state = 'authenticated'
    connection.close('test close')
    await closeSocket(first)

    // 超过未认证额度（10 次/分钟）仍应全部放行：这是被服务端自己断掉后的合法重连。
    for (let index = 0; index < UNAUTHENTICATED_RATE_LIMIT_PER_MINUTE + 3; index += 1) {
      const socket = await openSocket(url)
      await closeSocket(socket)
    }
  } finally {
    await server.stop()
  }
})
