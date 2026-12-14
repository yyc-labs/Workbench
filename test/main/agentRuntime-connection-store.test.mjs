import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentConnectionStore } = loadTsModule('src/core/electron/main/agent-runtime/connection/connection-store.ts')
const { deriveConnectionId, normalizeConnectionKey } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')

const key = {
  agentId: 'qodercn',
  projectId: 'proj-1',
  env: { kind: 'windows' },
  cwd: 'D:\\proj',
  configFingerprint: 'cmd=qodercn|args=--acp',
}

class FakeConnection {
  constructor(connectionId) {
    this.connectionId = connectionId
    this.status = 'ready'
    this.closed = false
    this.listeners = new Set()
  }

  onStatusChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emitStatus(status) {
    this.status = status
    for (const listener of this.listeners) listener(status)
  }

  async close() {
    this.closed = true
    this.status = 'disconnected'
  }
}

function createStore(overrides = {}) {
  let now = 0
  const timers = []
  const connections = []
  const store = new AgentConnectionStore({
    now: () => now,
    schedule: (callback, ms) => {
      const timer = {
        callback,
        ms,
        cancelled: false,
        cancel: () => {
          timer.cancelled = true
        },
      }
      timers.push(timer)
      return timer
    },
    cancelSchedule: (timer) => timer.cancel(),
    connect: async (normalized) => {
      const connection = new FakeConnection(deriveConnectionId(normalized))
      connections.push(connection)
      return connection
    },
    ...overrides,
  })
  return {
    store,
    connections,
    timers,
    setNow: (value) => {
      now = value
    },
    fireTimers: () => {
      for (const timer of [...timers]) {
        if (!timer.cancelled) timer.callback()
      }
    },
  }
}

test('getOrConnect: 同一 key 复用连接，命中时 touch', async () => {
  const { store, connections, timers } = createStore()
  const first = await store.getOrConnect(key)
  const second = await store.getOrConnect({ ...key })
  assert.equal(first, second)
  assert.equal(connections.length, 1)
  assert.ok(timers[0].cancelled)
})

test('getOrConnect: 并发调用只建立一次连接', async () => {
  let resolveConnect
  const { store, connections } = createStore({
    connect: (normalized) =>
      new Promise((resolve) => {
        resolveConnect = () => {
          const connection = new FakeConnection(deriveConnectionId(normalized))
          connections.push(connection)
          resolve(connection)
        }
      }),
  })
  const first = store.getOrConnect(key)
  const second = store.getOrConnect(key)
  resolveConnect()
  assert.equal(await first, await second)
  assert.equal(connections.length, 1)
})

test('空闲 TTL: 超时关闭并移除，期间 touch 可续期', async () => {
  const { store, connections, timers, setNow, fireTimers } = createStore({ idleTtlMs: 1000 })
  const connection = await store.getOrConnect(key)

  setNow(500)
  store.touch(connection.connectionId)
  setNow(1200)
  fireTimers()
  assert.equal(store.size, 1)

  setNow(3000)
  fireTimers()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(store.size, 0)
  assert.equal(connections[0].closed, true)
  assert.ok(timers.length >= 3)
})

test('空闲 TTL 默认 30 分钟：避免离开一会儿第一款消息又冷启动', async () => {
  const { store, timers } = createStore()
  await store.getOrConnect(key)
  assert.equal(timers[0].ms, 30 * 60 * 1000)
})

test('连接 failed 时自动关闭并从存储移除', async () => {
  const { store, connections } = createStore()
  const connection = await store.getOrConnect(key)
  connections[0].emitStatus('failed')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(store.size, 0)
  assert.equal(connection.closed, true)
})

test('closeMatching: 按 key 谓词裁剪，不影响其他连接', async () => {
  const { store, connections } = createStore()
  const first = await store.getOrConnect(key)
  const otherKey = normalizeConnectionKey({ ...key, configFingerprint: 'cmd=qodercn|args=--acp-v2' })
  const second = await store.getOrConnect(otherKey)
  const reaped = await store.closeMatching((candidate) => candidate.configFingerprint === key.configFingerprint)
  assert.equal(reaped, 1)
  assert.equal(store.size, 1)
  assert.equal(store.get(second.connectionId), second)
  assert.equal(store.get(first.connectionId), undefined)
  assert.equal(connections.filter((connection) => connection.closed).length, 1)
})

test('closeAll: 全部关闭', async () => {
  const { store, connections } = createStore()
  await store.getOrConnect(key)
  await store.getOrConnect({ ...key, agentId: 'codebuddy' })
  await store.closeAll()
  assert.equal(store.size, 0)
  assert.equal(
    connections.every((connection) => connection.closed),
    true,
  )
})
