import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AcpAgentAdapter } = loadTsModule('src/core/electron/main/agent-runtime/adapters/acp/acp-adapter.ts')
const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const hostAdvertisement = {
  filesystem: { readTextFile: true, writeTextFile: true },
  terminal: { create: true, output: true, waitForExit: true, kill: true, release: true },
  permissions: { request: true },
  elicitation: { form: true, url: true },
  mcp: { forward: true },
}

const descriptor = {
  agentId: 'qodercn',
  label: 'Qoder CN',
  protocol: 'acp',
  command: 'qodercn',
  args: ['--acp'],
  enableV2: false,
}

function scriptedTransport(handler) {
  let lineListener = null
  let exitListener = null
  const lines = []
  const emitLine = (frame) => lineListener?.(JSON.stringify(frame))
  const respond = (message) => lineListener?.(JSON.stringify(message))
  const transport = {
    write: (line) => {
      const frame = JSON.parse(line)
      lines.push(frame)
      queueMicrotask(() => handler(frame, respond, emitLine))
    },
    onLine: (listener) => {
      lineListener = listener
      return () => {
        lineListener = null
      }
    },
    onExit: (listener) => {
      exitListener = listener
      return () => {
        exitListener = null
      }
    },
    kill: () => Promise.resolve(),
    stderrTail: () => [],
  }
  return { transport, lines, emitLine, exit: () => exitListener?.({ code: 0, signal: null }) }
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function withAdapter(options, fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-adapter-'))
  const bus = new AgentEventBus()
  const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
  const manager = new AgentSessionManager({ store, bus })
  try {
    const adapter = new AcpAgentAdapter({
      descriptor,
      sessionManager: manager,
      hostAdvertisement,
      probe: async () => ({ available: true, binary: 'qodercn', version: '1.0.0', acp: true, protocolVersions: ['v1'] }),
      ...options,
    })
    await fn({ adapter, manager, store })
    await adapter.close('test done')
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('backendFor: 建立连接并返回可用的 SessionBackend', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
  })
  await withAdapter({ transportFactory: () => agent.transport }, async ({ adapter, manager }) => {
    const backend = await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
    assert.equal(backend.agentId, 'qodercn')
    assert.equal(backend.protocol, 'acp')
    assert.equal(backend.capabilities.history.load, true)

    const snapshot = await manager.createSession(backend)
    assert.equal(snapshot.session.ref.sessionId, 'sess-1')
    assert.equal(snapshot.session.ref.projectId, 'proj-1')
  })
})

test('backendFor: 连接成功走热路径，不再额外起进程探测', async () => {
  let probes = 0
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
  })
  await withAdapter(
    {
      transportFactory: () => agent.transport,
      probe: async () => {
        probes += 1
        return { available: true, acp: true, protocolVersions: ['v1'] }
      },
    },
    async ({ adapter }) => {
      await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
      assert.equal(probes, 0)
    },
  )
})

test('backendFor: 连接失败后才探测，确认不支持 ACP 抛 unsupported', async () => {
  let probes = 0
  const agent = scriptedTransport(() => undefined)
  await withAdapter(
    {
      transportFactory: () => agent.transport,
      probe: async () => {
        probes += 1
        return { available: true, acp: false, protocolVersions: [] }
      },
    },
    async ({ adapter }) => {
      const pending = adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
      queueMicrotask(() => agent.exit())
      await assert.rejects(pending, (error) => error?.name === 'AgentUnsupportedError')
      assert.equal(probes, 1)
    },
  )
})

test('通知贯通: session/update 经 Adapter 进入 Session Manager 快照', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
  })
  await withAdapter({ transportFactory: () => agent.transport }, async ({ adapter, manager }) => {
    const backend = await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref

    agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '来自 Agent' } } } })
    await waitFor(() => manager.getSnapshot(ref).messages.some((message) => message.content === '来自 Agent'), 'agent message')
  })
})

test('权限请求: Adapter 映射请求、等待 Host 决策并回写 selected', async () => {
  const requests = []
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
  })
  await withAdapter(
    {
      transportFactory: () => agent.transport,
      host: {
        requestPermission: async (request) => {
          requests.push(request)
          return { outcome: 'allow-once' }
        },
      },
    },
    async ({ adapter, manager }) => {
      const backend = await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
      const snapshot = await manager.createSession(backend)
      const ref = snapshot.session.ref

      agent.emitLine({
        jsonrpc: '2.0',
        id: 41,
        method: 'session/request_permission',
        params: { sessionId: 'sess-1', toolCall: { toolCallId: 'call-1', title: '执行命令' }, options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }] },
      })

      await waitFor(() => agent.lines.some((frame) => frame.id === 41 && frame.result), 'permission response')
      const response = agent.lines.find((frame) => frame.id === 41)
      assert.deepEqual(response.result, { outcome: { outcome: 'selected', optionId: 'allow' } })
      assert.equal(requests.length, 1)
      assert.equal(requests[0].title, '执行命令')
      await waitFor(() => manager.getSnapshot(ref).pendingPermissions.length === 0, 'permission resolved')
    },
  )
})

test('Elicitation: 必填不可渲染字段直接拒绝，不进入审批通道', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
  })
  await withAdapter({ transportFactory: () => agent.transport }, async ({ adapter, manager }) => {
    const backend = await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
    await manager.createSession(backend)
    agent.emitLine({
      jsonrpc: '2.0',
      id: 42,
      method: 'elicitation/create',
      params: { sessionId: 'sess-1', message: '补充', requestedSchema: { required: ['weird'], properties: { weird: { type: 'object' } } } },
    })
    await waitFor(() => agent.lines.some((frame) => frame.id === 42 && frame.error), 'elicitation error')
    const response = agent.lines.find((frame) => frame.id === 42)
    assert.equal(response.error.code, -32602)
  })
})

test('probe: 使用注入探测结果并缓存', async () => {
  let calls = 0
  await withAdapter(
    {
      probe: async () => {
        calls += 1
        return { available: true, acp: true, protocolVersions: ['v1'] }
      },
    },
    async ({ adapter }) => {
      const first = await adapter.probe()
      const second = await adapter.probe()
      assert.equal(first.available, true)
      assert.equal(second, first)
      assert.equal(calls, 1)
    },
  )
})
