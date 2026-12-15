import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentRuntimeService } = loadTsModule('src/core/electron/main/agent-runtime/agent-runtime-service.ts')
const { SessionMetaStore, normalizePersistedSessionMeta } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-meta-store.ts')
const { sessionRefKey, sessionStoragePath } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')
const { conservativeCapabilities } = loadTsModule('src/core/shared/agentRuntime/capabilities.ts')

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeMeta(sessionId, overrides = {}) {
  return {
    ref: { agentId: 'qodercn', connectionId: 'c1', projectId: 'p1', sessionId },
    title: `会话 ${sessionId}`,
    state: 'active',
    connection: 'ready',
    auth: 'unknown',
    turn: { status: 'idle' },
    capabilities: conservativeCapabilities('acp'),
    createdAt: 1,
    updatedAt: 2,
    children: [],
    ...overrides,
  }
}

// ── 元数据存储 ─────────────────────────────────────────────

test('SessionMetaStore: 立即写入可按 ref 读回并列出', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-meta-'))
  try {
    const store = new SessionMetaStore({ rootDir: root })
    store.save(makeMeta('s1', { title: '历史会话' }), { immediate: true })
    store.save(makeMeta('s2', { title: '另一个会话' }), { immediate: true })
    await store.flush()

    const read = await store.read(makeMeta('s1').ref)
    assert.equal(read.title, '历史会话')
    const list = await store.list()
    assert.deepEqual(list.map((meta) => meta.ref.sessionId).sort(), ['s1', 's2'])
    // 重新建一个 store 模拟进程重启。
    const reopened = new SessionMetaStore({ rootDir: root })
    assert.equal((await reopened.list()).length, 2)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('SessionMetaStore: 防抖期间可读，flush 后落盘', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-meta-'))
  try {
    const store = new SessionMetaStore({ rootDir: root, debounceMs: 20 })
    store.save(makeMeta('s1', { title: '防抖会话' }))
    // 未落盘也能读到最新值（列表/打开不会滞后）。
    assert.equal((await store.read(makeMeta('s1').ref)).title, '防抖会话')
    assert.equal((await store.list())[0].title, '防抖会话')

    await store.flush()
    const file = join(root, sessionStoragePath(makeMeta('s1').ref), 'meta.json')
    assert.match(await readFile(file, 'utf8'), /防抖会话/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('normalizePersistedSessionMeta: ref 非法拒绝，缺字段回落默认', async () => {
  assert.equal(normalizePersistedSessionMeta(null), null)
  assert.equal(normalizePersistedSessionMeta({ ref: { agentId: 'x' } }), null)
  const meta = normalizePersistedSessionMeta({ ref: { agentId: 'qodercn', connectionId: 'c1', projectId: null, sessionId: 's9' }, state: 'bogus', turn: { status: 'nope' } })
  assert.equal(meta.ref.sessionId, 's9')
  assert.equal(meta.title, 's9')
  assert.equal(meta.state, 'active')
  assert.equal(meta.turn.status, 'idle')
  assert.equal(meta.capabilities.protocol, 'acp')
})

test('SessionMetaStore: 坏 meta.json 跳过，不影响其它会话', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-meta-'))
  try {
    const ref = makeMeta('bad').ref
    const dir = join(root, sessionStoragePath(ref))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'meta.json'), '{not json', 'utf8')
    const store = new SessionMetaStore({ rootDir: root })
    store.save(makeMeta('good'), { immediate: true })
    await store.flush()
    assert.deepEqual(
      (await store.list()).map((meta) => meta.ref.sessionId),
      ['good'],
    )
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('SessionMetaStore: 旧事件目录缺 meta.json 时按首条 ACP 事件回填', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-meta-'))
  try {
    const ref = makeMeta('legacy').ref
    const dir = join(root, sessionStoragePath(ref))
    await mkdir(dir, { recursive: true })
    const event = { eventId: 'acp:1', seq: 1, schemaVersion: 1, sessionRef: ref, source: 'acp', eventType: 'message', receivedAt: 50, payload: { type: 'message' } }
    await writeFile(join(dir, 'events.jsonl'), `${JSON.stringify(event)}\n`, 'utf8')

    const store = new SessionMetaStore({ rootDir: root })
    const listed = await store.list()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].ref.sessionId, 'legacy')
    assert.match(await readFile(join(dir, 'meta.json'), 'utf8'), /legacy/)

    // 原生 / transcript 事件不在这里造条目。
    const nativeRef = makeMeta('native-legacy').ref
    const nativeDir = join(root, sessionStoragePath(nativeRef))
    await mkdir(nativeDir, { recursive: true })
    await writeFile(join(nativeDir, 'events.jsonl'), `${JSON.stringify({ ...event, sessionRef: nativeRef, source: 'native' })}\n`, 'utf8')
    assert.equal((await new SessionMetaStore({ rootDir: root }).list()).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

// ── 服务级：重启与会话列表 / 本地回放 ───────────────────────

const descriptor = { agentId: 'qodercn', label: 'Qoder CN', protocol: 'acp', command: 'qodercn', args: ['--acp'], enableV2: false }

function scriptedTransport(handler) {
  let lineListener = null
  const lines = []
  const transport = {
    write: (line) => {
      const frame = JSON.parse(line)
      lines.push(frame)
      queueMicrotask(() => handler(frame, (message) => lineListener?.(JSON.stringify(message))))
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
  return {
    transport,
    lines,
    emitLine: (frame) => lineListener?.(JSON.stringify(frame)),
  }
}

function createService(root, overrides = {}) {
  return new AgentRuntimeService({
    eventsRootDir: join(root, 'sessions'),
    getEnv: () => ({ kind: 'windows' }),
    getProjectPath: (projectId) => (projectId === 'proj-1' ? join(root, 'proj') : null),
    listProjectPaths: () => [join(root, 'proj')],
    emit: () => undefined,
    acpDescriptors: [overrides.descriptor ?? descriptor],
    ...(overrides.transportFactory ? { acpTransportFactory: overrides.transportFactory } : {}),
    eventFlushIntervalMs: 0,
    queueDebounceMs: 0,
    preferencesPath: join(root, 'preferences.json'),
    pidDir: join(root, 'processes'),
    now: () => 100,
  })
}

async function waitUntil(predicate, label) {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(5)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

test('ACP 会话重启后仍在列表，并且可从本地事件回放历史正文', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-persist-'))
  try {
    await mkdir(join(root, 'proj'), { recursive: true })
    const agent = scriptedTransport((frame, respond) => {
      if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
      if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
    })
    const first = createService(root, { transportFactory: () => agent.transport })
    const created = await first.createSession({ agentId: 'qodercn', projectId: 'proj-1', title: '历史会话' })
    const ref = created.session.ref

    agent.emitLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '历史回复' } } },
    })
    await waitUntil(async () => (await first.getSnapshot(ref))?.messages.some((message) => (message.content ?? '').includes('历史回复')), 'live message')
    await first.dispose()

    // 第二个实例模拟重启；命令不存在 → Agent 连接失败，必须回落到本地事件。
    const second = createService(root, { descriptor: { ...descriptor, command: 'yworkbench-agent-missing-xyz' } })
    const page = await second.listSessions({ agentId: 'qodercn', projectId: 'proj-1', limit: 50 })
    const listed = page.items.find((item) => sessionRefKey(item.ref) === sessionRefKey(ref))
    assert.ok(listed, '重启后会话应仍在列表')
    assert.equal(listed.title, '历史会话')

    const restored = await second.getSnapshot(ref)
    assert.ok(restored, '重启后应能打开会话')
    assert.equal(restored.authority, 'local')
    assert.equal(restored.session.connection, 'disconnected')
    assert.ok(restored.messages.some((message) => (message.content ?? '').includes('历史回复')))
    await second.dispose()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('连接重建后的旧 ref：发送自动对齐到实际会话，不再 Unknown agent session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-ref-drift-'))
  try {
    await mkdir(join(root, 'proj'), { recursive: true })
    const makeAgent = () =>
      scriptedTransport((frame, respond) => {
        if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
        if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
        if (frame.method === 'session/load') respond({ jsonrpc: '2.0', id: frame.id, result: {} })
        if (frame.method === 'session/prompt') respond({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } })
      })

    const firstAgent = makeAgent()
    const first = createService(root, { transportFactory: () => firstAgent.transport })
    const created = await first.createSession({ agentId: 'qodercn', projectId: 'proj-1', title: '恢复会话' })
    const liveRef = created.session.ref
    await first.dispose()

    // 模拟重启后连接 id 被重新推导：调用方手里还是旧 ref。
    const secondAgent = makeAgent()
    const second = createService(root, { transportFactory: () => secondAgent.transport })
    try {
      const staleRef = { ...liveRef, connectionId: 'qodercn-stale000000' }
      const result = await second.sendPrompt(staleRef, { text: '继续', operationId: 'op-continue' })
      assert.equal(result.mode, 'sent')
      await waitUntil(() => secondAgent.lines.some((frame) => frame.method === 'session/prompt'), 'prompt delivered')

      // 目录收敛到实际 ref：旧 key 不残留成第二条会话。
      const page = await second.listSessions({ agentId: 'qodercn', projectId: 'proj-1', limit: 50 })
      const keys = page.items.map((item) => sessionRefKey(item.ref)).filter((key) => key.includes('sess-1'))
      assert.equal(keys.length, 1)
      assert.equal(keys[0], sessionRefKey(liveRef))
      // 等本轮收尾再关服务：避免 dispose 后仍有尾事件落盘。
      await waitUntil(async () => (await second.getSnapshot(liveRef))?.session.turn.status === 'completed', 'turn completed')
    } finally {
      await second.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('目录去重: 同一会话换了 connectionId 的旧 meta 不重复出现', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-dedupe-'))
  try {
    await mkdir(join(root, 'proj'), { recursive: true })
    const store = new SessionMetaStore({ rootDir: join(root, 'sessions') })
    const base = makeMeta('sess-dup')
    store.save({ ...base, ref: { ...base.ref, connectionId: 'qodercn-oldconn0000' }, updatedAt: 5 }, { immediate: true })
    store.save({ ...base, ref: { ...base.ref, connectionId: 'qodercn-newconn0000' }, updatedAt: 9 }, { immediate: true })
    await store.flush()

    const service = createService(root)
    try {
      const page = await service.listSessions({ agentId: 'qodercn', projectId: 'p1', limit: 50 })
      const items = page.items.filter((item) => item.ref.sessionId === 'sess-dup')
      assert.equal(items.length, 1)
      assert.equal(items[0].ref.connectionId, 'qodercn-newconn0000')
    } finally {
      await service.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
