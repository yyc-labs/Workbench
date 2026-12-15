import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createApprovalService } = loadTsModule('src/core/electron/main/approval/approval-service.ts')
const { approvalExpiresAt, discardSessionApprovals, hostApprovalId, permissionApprovalId } = loadTsModule('src/core/electron/main/approval/session-approvals.ts')
const { sessionRefKey } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')
const { AcpAgentAdapter } = loadTsModule('src/core/electron/main/agent-runtime/adapters/acp/acp-adapter.ts')
const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const refA = { agentId: 'qodercn', connectionId: 'c1', projectId: 'p1', sessionId: 's1' }
const refB = { ...refA, sessionId: 's2' }

function commandInput(overrides = {}) {
  return { source: 'cli', kind: 'command', command: 'npm test', cwd: 'D:/proj', timeoutSec: 0, ...overrides }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// ── 审批过期（D8） ──────────────────────────────────────────

test('approval-service: expiresAt 到期按拒绝收尾并广播 expired', async () => {
  const events = []
  const service = createApprovalService({ emitEvent: (event) => events.push(event) })
  const decision = service.request(commandInput({ id: 'exp-1', expiresAt: Date.now() + 20 }))
  assert.deepEqual(await decision, { approved: false, remember: false })
  const resolved = events.filter((event) => event.kind === 'resolved')
  assert.equal(resolved.length, 1)
  assert.deepEqual(resolved[0], { kind: 'resolved', id: 'exp-1', approved: false, remember: false, expired: true })
  assert.equal(service.list().length, 0)
  // 到期后用户再点「允许」不生效：挂起项已经收尾，响应幂等返回 false。
  assert.equal(service.respond('exp-1', true), false)
})

test('approval-service: respond 后挂起期限不再触发', async () => {
  const events = []
  const service = createApprovalService({ emitEvent: (event) => events.push(event) })
  const decision = service.request(commandInput({ id: 'exp-2', expiresAt: Date.now() + 20 }))
  assert.equal(service.respond('exp-2', true), true)
  assert.deepEqual(await decision, { approved: true, remember: false })
  await delay(60)
  assert.deepEqual(
    events.filter((event) => event.kind === 'resolved'),
    [{ kind: 'resolved', id: 'exp-2', approved: true, remember: false }],
  )
})

test('approval-service: 没有 expiresAt 的请求不被自动收尾', async () => {
  const events = []
  const service = createApprovalService({ emitEvent: (event) => events.push(event) })
  service.request(commandInput({ id: 'exp-3' }))
  await delay(30)
  assert.equal(service.list().length, 1)
  assert.equal(events.filter((event) => event.kind === 'resolved').length, 0)
  service.discard('exp-3')
})

// ── 会话绑定（按会话作废） ──────────────────────────────────

test('discardSessionApprovals: 只丢弃同会话的挂起项', async () => {
  const service = createApprovalService({ emitEvent: () => undefined })
  const sessionA = service.request(commandInput({ id: 'a-1', context: { sessionRef: refA } }))
  const sessionB = service.request(commandInput({ id: 'b-1', command: 'git status', context: { sessionRef: refB } }))
  const noSession = service.request(commandInput({ id: 'n-1', command: 'echo hi' }))

  assert.equal(discardSessionApprovals(service, refA), 1)
  assert.deepEqual(await sessionA, { approved: false, remember: false })
  assert.deepEqual(
    service.list().map((request) => request.id),
    ['b-1', 'n-1'],
  )

  // 不同会话的等价引用（字段相同）按同一会话处理。
  assert.equal(discardSessionApprovals(service, { ...refB }), 1)
  assert.deepEqual(await sessionB, { approved: false, remember: false })
  assert.deepEqual(
    service.list().map((request) => request.id),
    ['n-1'],
  )
  service.discard('n-1')
  await noSession
})

test('审批 id: 会话键前缀 + 稳定 permission id + host 递增序号', () => {
  const key = sessionRefKey(refA)
  assert.equal(permissionApprovalId(refA, 'req-1'), `${key}:perm:req-1`)
  // 同一 requestId 重放时幂等。
  assert.equal(permissionApprovalId(refA, 'req-1'), permissionApprovalId(refA, 'req-1'))

  const first = hostApprovalId(refA, 'terminal')
  const second = hostApprovalId(refA, 'terminal')
  assert.ok(first.startsWith(`${key}:host:terminal:`))
  assert.ok(second.startsWith(`${key}:host:terminal:`))
  assert.notEqual(first, second)

  assert.equal(hostApprovalId(undefined, 'terminal'), undefined)
  assert.equal(permissionApprovalId(null, 'req-1'), undefined)
  assert.equal(approvalExpiresAt(1_000), 1_000 + 600_000)
})

// ── ACP 权限：选项过滤与标题补齐 ────────────────────────────

const hostAdvertisement = {
  filesystem: { readTextFile: true, writeTextFile: true },
  terminal: { create: true, output: true, waitForExit: true, kill: true, release: true },
  permissions: { request: true },
  elicitation: { form: true, url: true },
  mcp: { forward: true },
}

const descriptor = { agentId: 'qodercn', label: 'Qoder CN', protocol: 'acp', command: 'qodercn', args: ['--acp'], enableV2: false }

function scriptedTransport(handler) {
  let lineListener = null
  const lines = []
  const emitLine = (frame) => lineListener?.(JSON.stringify(frame))
  const respond = (message) => lineListener?.(JSON.stringify(message))
  const transport = {
    write: (line) => {
      const frame = JSON.parse(line)
      lines.push(frame)
      queueMicrotask(() => handler(frame, respond))
    },
    onLine: (listener) => {
      lineListener = listener
      return () => {
        lineListener = null
      }
    },
    onExit: () => () => undefined,
    kill: () => Promise.resolve(),
    stderrTail: () => [],
  }
  return { transport, lines, emitLine }
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(5)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function withAdapter(options, fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-approval-binding-'))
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
    await fn({ adapter, manager })
    await adapter.close('test done')
  } finally {
    await store.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function permissionOptions() {
  return [
    { optionId: 'once', name: '允许一次', kind: 'allow_once' },
    { optionId: 'always', name: '始终允许', kind: 'allow_always' },
    { optionId: 'reject', name: '拒绝', kind: 'reject_once' },
  ]
}

test('handlePermission: 危险请求在 ingest 之前过滤 allow-always，响应 optionId 来自过滤后集合', async () => {
  const asked = []
  let pendingKinds = null
  let capturePending = () => []
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
  })
  await withAdapter(
    {
      transportFactory: () => agent.transport,
      host: {
        filterPermissionOptions: (request) => request.options.filter((option) => option.kind !== 'allow-always'),
        requestPermission: async (request) => {
          asked.push(request)
          pendingKinds = capturePending().flatMap((item) => item.options.map((option) => option.kind))
          // 危险请求下即使上层误给 allow-always，Adapter 也只能在过滤后的集合里选。
          return { outcome: 'allow-always', optionId: 'always' }
        },
      },
    },
    async ({ adapter, manager }) => {
      const backend = await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
      const snapshot = await manager.createSession(backend)
      const ref = snapshot.session.ref
      capturePending = () => manager.getSnapshot(ref)?.pendingPermissions ?? []

      agent.emitLine({
        jsonrpc: '2.0',
        id: 61,
        method: 'session/request_permission',
        params: { sessionId: 'sess-1', toolCall: { toolCallId: 'call-1', title: 'rm -rf /', kind: 'execute' }, options: permissionOptions() },
      })

      await waitFor(() => agent.lines.some((frame) => frame.id === 61 && frame.result), 'permission response')
      const response = agent.lines.find((frame) => frame.id === 61)
      assert.deepEqual(response.result, { outcome: { outcome: 'selected', optionId: 'once' } })
      assert.equal(asked.length, 1)
      assert.deepEqual(
        asked[0].options.map((option) => option.kind),
        ['allow-once', 'reject-once'],
      )
      assert.deepEqual(pendingKinds, ['allow-once', 'reject-once'])
      await waitFor(() => manager.getSnapshot(ref).pendingPermissions.length === 0, 'permission resolved')
    },
  )
})

test('handlePermission: 协议缺 title 时从工具投影补标题', async () => {
  const asked = []
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
  })
  await withAdapter(
    {
      transportFactory: () => agent.transport,
      host: {
        requestPermission: async (request) => {
          asked.push(request)
          return { outcome: 'allow-once', optionId: 'once' }
        },
      },
    },
    async ({ adapter, manager }) => {
      const backend = await adapter.backendFor({ projectId: 'proj-1', env: { kind: 'windows' }, cwd: 'D:/proj' })
      const snapshot = await manager.createSession(backend)
      const ref = snapshot.session.ref

      agent.emitLine({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call', toolCallId: 'call-9', title: '执行 npm test', kind: 'execute', status: 'in-progress' } },
      })
      await waitFor(() => manager.getSnapshot(ref).messages.some((message) => message.tool?.callId === 'call-9'), 'tool projection')

      agent.emitLine({ jsonrpc: '2.0', id: 62, method: 'session/request_permission', params: { sessionId: 'sess-1', toolCall: { toolCallId: 'call-9' }, options: permissionOptions() } })

      await waitFor(() => agent.lines.some((frame) => frame.id === 62 && frame.result), 'permission response')
      assert.equal(asked.length, 1)
      assert.equal(asked[0].title, '执行 npm test')
    },
  )
})
