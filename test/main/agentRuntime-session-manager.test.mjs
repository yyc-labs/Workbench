import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const capabilities = (overrides = {}) => ({
  protocol: 'acp',
  protocolVersion: 'v1',
  actions: { send: true, steer: false, cancel: true, rename: false },
  history: { list: true, load: true, resume: false, fork: false, close: false, subscribe: true },
  interactions: { permission: true, question: false, elicitation: false, plan: false, modes: true, configOptions: true },
  subagents: { visible: false, cancel: false },
  authentication: { terminal: false, browser: false },
  ...overrides,
})

class FakeBackend {
  constructor(options = {}) {
    this.options = options
    this.agentId = 'qodercn'
    this.connectionId = 'conn-1'
    this.projectId = 'proj-1'
    this.protocol = 'acp'
    this.capabilities = capabilities(options.capabilities)
    this.cwd = 'D:/proj'
    this.calls = []
    this.prompts = []
    this.promptIndex = 0
    this.steers = []
    this.promptWaiters = []
    this.loadSession = options.loadSession
  }

  createSession() {
    this.calls.push(['create'])
    return Promise.resolve({ agentId: this.agentId, connectionId: this.connectionId, projectId: this.projectId, sessionId: 'sess-1' })
  }

  sendPrompt(ref, input) {
    this.calls.push(['prompt', input])
    return new Promise((resolve, reject) => {
      this.prompts.push({ input, resolve, reject })
      for (const waiter of this.promptWaiters.splice(0)) waiter()
    })
  }

  nextPrompt() {
    if (this.prompts.length > this.promptIndex) return Promise.resolve(this.prompts[this.promptIndex++])
    return new Promise((resolve) =>
      this.promptWaiters.push(() => {
        resolve(this.prompts[this.promptIndex++])
      }),
    )
  }

  steer(ref, input) {
    this.steers.push(input)
    return Promise.resolve({ mode: 'steer', operationId: input.operationId })
  }

  cancel(ref) {
    this.calls.push(['cancel', ref.sessionId])
  }

  async setMode() {
    this.calls.push(['setMode'])
  }

  initialModels() {
    return this.options.models ? [{ id: 'm1', name: 'Model 1' }] : undefined
  }

  initialModel() {
    return this.options.models ? 'm1' : undefined
  }

  async setModel() {
    this.calls.push(['setModel'])
  }

  async setConfigOption() {
    this.calls.push(['setConfigOption'])
  }

  async close() {}
}

async function waitFor(predicate, label = 'condition') {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function withManager(fn, backendOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-session-'))
  try {
    const bus = new AgentEventBus()
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
    const channel = new FakeBackend(backendOptions)
    const manager = new AgentSessionManager({ store, bus })
    try {
      await fn({ manager, store, bus, backend: channel, root })
    } finally {
      await store.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('createSession: 生成会话元信息并落盘 session-updated', async () => {
  await withManager(async ({ manager, store, backend }) => {
    const snapshot = await manager.createSession(backend, { cwd: 'D:/proj' }, '标题')
    assert.equal(snapshot.session.title, '标题')
    assert.equal(manager.listSessions().length, 1)
    const read = await store.read(snapshot.session.ref)
    assert.equal(read.events.length, 1)
    assert.equal(read.events[0].eventType, 'session-updated')
  })
})

test('sendPrompt: 空闲立即发送，完成后 turn completed', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    const result = await manager.sendPrompt(ref, { text: '你好', operationId: 'op-1' })
    assert.equal(result.mode, 'sent')

    const prompt = await backend.nextPrompt()
    assert.equal(prompt.input.text, '你好')
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'running', 'running turn')

    prompt.resolve({ stopReason: 'end_turn' })
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'completed', 'completed turn')
    await waitFor(() => manager.getSnapshot(ref).queue.length === 0, 'empty queue')
  })
})

test('ACP prompt 返回 cancelled 但宿主未取消时重发一次，不产生空白 completed 轮次', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.sendPrompt(ref, { text: '继续', operationId: 'op-1' })

    const first = await backend.nextPrompt()
    first.resolve({ stopReason: 'cancelled' })
    const second = await backend.nextPrompt()
    assert.equal(backend.prompts.length, 2)
    assert.equal(second.input.text, '继续')
    second.resolve({ stopReason: 'end_turn' })

    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'completed', 'completed turn')
    const messages = manager.getSnapshot(ref).messages
    assert.equal(messages.filter((message) => message.role === 'user').length, 1)
  })
})

test('sendPrompt: 空闲首发直接派发，不先广播成 queued', async () => {
  await withManager(async ({ manager, backend, bus }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    const queueStates = []
    bus.subscribe(ref, (envelope) => {
      if (envelope.event.type === 'queue') queueStates.push(envelope.event.queue.map((turn) => turn.state))
    })

    const result = await manager.sendPrompt(ref, { text: '首发', operationId: 'op-1' })
    assert.equal(result.mode, 'sent')
    // 首发消息只应出现 sending，不能被短暂广播成排队项。
    assert.equal(
      queueStates.some((states) => states.includes('queued')),
      false,
    )

    const prompt = await backend.nextPrompt()
    prompt.resolve({ stopReason: 'end_turn' })
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'completed', 'completed turn')
  })
})

test('sendPrompt: 重开后遗留的 running 没有进程承载，首发按空闲直接派发', async () => {
  await withManager(async ({ manager, store, bus, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    // 模拟崩溃前最后一次事件停在 running：进程里没有任何执行中的 Turn。
    await manager.applyEvent(ref, { type: 'turn-updated', turn: { status: 'running', startedAt: Date.now(), operationId: 'op-crashed', delivery: 'sent' } })
    assert.equal(manager.getSnapshot(ref).session.turn.status, 'running')

    const restarted = new AgentSessionManager({ store, bus })
    const offline = new FakeBackend({ capabilities: { history: { list: true, load: false, resume: false, fork: false, close: false, subscribe: true } } })
    const restored = await restarted.loadSession(offline, ref.sessionId)
    assert.equal(restored.session.turn.status, 'failed')
    assert.equal(restored.session.turn.errorCode, 'interrupted')

    const result = await restarted.sendPrompt(ref, { text: '重开后的第一条', operationId: 'op-2' })
    assert.equal(result.mode, 'sent')
    const prompt = await offline.nextPrompt()
    assert.equal(prompt.input.text, '重开后的第一条')
    prompt.resolve({ stopReason: 'end_turn' })
    await waitFor(() => restarted.getSnapshot(ref).session.turn.status === 'completed', 'completed turn')
  })
})

test('ACP 发送把用户输入落成消息，实时回显不重复', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.sendPrompt(ref, { text: '你好', operationId: 'op-1' })
    await backend.nextPrompt()
    await waitFor(() => manager.getSnapshot(ref).messages.some((message) => message.role === 'user'), 'user message')

    const users = manager.getSnapshot(ref).messages.filter((message) => message.role === 'user')
    assert.equal(users.length, 1)
    assert.equal(users[0].content, '你好')

    // 运行中 Agent 回显的 user_message_chunk 只是同一条 prompt：不能再落一条用户消息。
    await manager.ingestAcpUpdate(ref, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '你好' } })
    const afterEcho = manager.getSnapshot(ref).messages.filter((message) => message.role === 'user')
    assert.equal(afterEcho.length, 1)
    assert.equal(afterEcho[0].id, users[0].id)
  })
})

test('不支持插话时运行中发送进入队列，当前轮结束后按序发送', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.sendPrompt(ref, { text: '第一轮', operationId: 'op-1' })
    const first = await backend.nextPrompt()
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'running', 'first running')

    const second = await manager.sendPrompt(ref, { text: '第二轮', operationId: 'op-2' })
    assert.equal(second.mode, 'queued')
    assert.deepEqual(
      manager.queuedTurns(ref).map((turn) => turn.state),
      ['sending', 'queued'],
    )
    // 排队项带正文预览：UI 队列面板不用暴露 operationId。
    assert.equal(manager.queuedTurns(ref).find((turn) => turn.state === 'queued')?.text, '第二轮')

    first.resolve({ stopReason: 'end_turn' })
    const next = await backend.nextPrompt()
    assert.equal(next.input.text, '第二轮')
    next.resolve({ stopReason: 'end_turn' })
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'completed', 'second completed')
    await waitFor(() => manager.queuedTurns(ref).length === 0, 'queue drained')
  })
})

test('支持插话时运行中发送走 steer，不进入队列', async () => {
  await withManager(async ({ manager }) => {
    const backend = new FakeBackend({ capabilities: { actions: { send: true, steer: true, cancel: true, rename: false } } })
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.sendPrompt(ref, { text: '第一轮', operationId: 'op-1' })
    await backend.nextPrompt()
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'running', 'running')

    const result = await manager.sendPrompt(ref, { text: '插话', operationId: 'op-2' })
    assert.equal(result.mode, 'steer')
    assert.equal(backend.steers.length, 1)
    assert.equal(backend.steers[0].text, '插话')
    assert.equal(manager.queuedTurns(ref).filter((turn) => turn.state === 'queued').length, 0)
  })
})

test('ingestAcpUpdate: 事件先落盘再归约，文本块增量', async () => {
  await withManager(async ({ manager, store, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.ingestAcpUpdate(ref, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你' } })
    await manager.ingestAcpUpdate(ref, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } })
    const messages = manager.getSnapshot(ref).messages.filter((message) => message.role === 'assistant')
    assert.equal(messages.length, 1)
    assert.equal(messages[0].content, '你好')

    const read = await store.read(ref)
    assert.equal(read.events.filter((event) => event.eventType === 'message-block').length, 2)
  })
})

test('权限与 Elicitation: 请求进入快照，解决后移除', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    const request = { requestId: 'perm-1', sessionRef: ref, title: '执行命令', options: [], raw: {}, createdAt: 1 }
    await manager.ingestPermissionRequest(request)
    assert.equal(manager.getSnapshot(ref).pendingPermissions.length, 1)
    await manager.resolvePermission(ref, 'perm-1', true)
    assert.equal(manager.getSnapshot(ref).pendingPermissions.length, 0)

    const elicitation = { requestId: 'el-1', sessionRef: ref, mode: 'form', message: '补充', fields: [], raw: {}, createdAt: 1 }
    await manager.ingestElicitation(elicitation)
    assert.equal(manager.getSnapshot(ref).pendingElicitations.length, 1)
    await manager.resolveElicitation(ref, 'el-1')
    assert.equal(manager.getSnapshot(ref).pendingElicitations.length, 0)
  })
})

test('models: session/new 声明的模型写入 meta，setModel 同步', async () => {
  await withManager(
    async ({ manager, backend }) => {
      const snapshot = await manager.createSession(backend)
      assert.deepEqual(snapshot.session.availableModels, [{ id: 'm1', name: 'Model 1' }])
      assert.equal(snapshot.session.model, 'm1')
      await manager.setModel(snapshot.session.ref, 'm2')
      assert.equal(manager.getSessionMeta(snapshot.session.ref).model, 'm2')
      assert.ok(backend.calls.some(([name]) => name === 'setModel'))
    },
    { models: true },
  )
})

test('rename / archive / mode / config: 元信息与事件同步', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.rename(ref, '新标题')
    assert.equal(manager.getSessionMeta(ref).title, '新标题')

    await manager.archive(ref, true)
    assert.equal(manager.getSessionMeta(ref).state, 'archived')

    await manager.setMode(ref, 'plan')
    assert.equal(manager.getSessionMeta(ref).mode, 'plan')

    await manager.ingestAcpUpdate(ref, {
      sessionUpdate: 'config_option_update',
      configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: 'a' }],
    })
    await manager.setConfigOption(ref, 'model', 'x')
    assert.equal(manager.getSessionMeta(ref).configOptions[0].currentValue, 'x')
  })
})

test('rename: 用户改名写入 titleLocked，Agent 自动标题不再覆盖', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.rename(ref, '用户标题', { locked: true })
    assert.equal(manager.getSessionMeta(ref).title, '用户标题')
    assert.equal(manager.getSessionMeta(ref).titleLocked, true)

    assert.equal(await manager.applyAgentTitle(ref, 'Agent 标题'), false)
    await manager.ingestAcpUpdate(ref, { sessionUpdate: 'session_info_update', title: 'Agent 标题' })
    assert.equal(manager.getSessionMeta(ref).title, '用户标题')
  })
})

test('applyAgentTitle: 未锁定时采用 Agent 标题', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    assert.equal(await manager.applyAgentTitle(ref, 'Agent 标题'), true)
    assert.equal(manager.getSessionMeta(ref).title, 'Agent 标题')
    assert.equal(manager.getSessionMeta(ref).titleLocked, undefined)
  })
})

test('loadSession: 无 load 能力时用本地事件重建并标注 authority=local', async () => {
  await withManager(async ({ manager, store, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.ingestAcpUpdate(ref, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '历史' } })
    await store.flushSession(ref)

    const offline = new FakeBackend({ capabilities: { history: { list: true, load: false, resume: false, fork: false, close: false, subscribe: true } } })
    const restored = await manager.loadSession(offline, ref.sessionId, { title: '恢复' })
    assert.equal(restored.authority, 'local')
    assert.equal(restored.session.title, '恢复')
  })
})

test('loadSession: 本地无历史时消费 Agent 回放重建，有历史时丢弃回放不重复追加', async () => {
  await withManager(async ({ store, bus }) => {
    const ref = { agentId: 'codebuddy', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }
    const manager = new AgentSessionManager({ store, bus })
    const loader = new FakeBackend()
    loader.loadSession = async () => ref
    const persistCalls = []
    loader.consumeLoadReplay = async (targetRef, persist) => {
      persistCalls.push(persist)
      if (!persist) return false
      await manager.ingestAcpUpdate(targetRef, { sessionUpdate: 'agent_message_chunk', messageId: 'hist-1', content: { type: 'text', text: '历史正文' } })
      return true
    }

    // 本地事件库为空（首次从 Agent 侧导入）：回放落盘成事件并重建正文。
    const first = await manager.loadSession(loader, ref.sessionId)
    assert.deepEqual(persistCalls, [true])
    assert.equal(first.messages.filter((message) => message.role === 'assistant').length, 1)
    assert.equal(first.messages.find((message) => message.role === 'assistant').content, '历史正文')

    // 再次打开：本地已有历史，回放必须丢弃，正文不能翻倍。
    const again = await manager.loadSession(loader, ref.sessionId)
    assert.deepEqual(persistCalls, [true, false])
    assert.equal(again.messages.filter((message) => message.role === 'assistant').length, 1)
    assert.equal(again.messages.find((message) => message.role === 'assistant').content, '历史正文')
  })
})

test('重开后续发：轮次序号接续，历史用户消息不被覆盖', async () => {
  await withManager(async ({ manager, store, bus, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.sendPrompt(ref, { text: '第一轮', operationId: 'op-1' })
    const first = await backend.nextPrompt()
    first.resolve({ stopReason: 'end_turn' })
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'completed', 'first completed')
    await waitFor(() => manager.getSnapshot(ref).messages.some((message) => message.role === 'user' && message.content === '第一轮'), 'first user message')

    // 模拟重启：用同一事件库重建记录，再发下一轮。
    const offline = new FakeBackend({ capabilities: { history: { list: true, load: false, resume: false, fork: false, close: false, subscribe: true } } })
    const restarted = new AgentSessionManager({ store, bus })
    await restarted.loadSession(offline, ref.sessionId)
    await restarted.sendPrompt(ref, { text: '第二轮', operationId: 'op-2' })
    const second = await offline.nextPrompt()
    second.resolve({ stopReason: 'end_turn' })
    await waitFor(() => restarted.getSnapshot(ref).session.turn.status === 'completed', 'second completed')
    assert.deepEqual(
      restarted
        .getSnapshot(ref)
        .messages.filter((message) => message.role === 'user')
        .map((message) => message.content),
      ['第一轮', '第二轮'],
    )
  })
})

test('cancel: 调用 Backend.cancel 并落盘取消状态', async () => {
  await withManager(async ({ manager, backend }) => {
    const snapshot = await manager.createSession(backend)
    const ref = snapshot.session.ref
    await manager.sendPrompt(ref, { text: 'x', operationId: 'op-1' })
    await backend.nextPrompt()
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'running', 'running')
    await manager.cancel(ref)
    assert.equal(manager.getSnapshot(ref).session.turn.status, 'cancelled')
    assert.deepEqual(
      backend.calls.find((call) => call[0] === 'cancel'),
      ['cancel', ref.sessionId],
    )
  })
})

test('空闲回收: 卸载完整快照，迟到通知按需从事件存储恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-idle-'))
  try {
    const bus = new AgentEventBus()
    let now = 2000
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0, now: () => now })
    const backend = new FakeBackend()
    const manager = new AgentSessionManager({ store, bus, now: () => now })
    try {
      const snapshot = await manager.createSession(backend, { cwd: 'D:/proj' }, '原标题')
      const ref = snapshot.session.ref
      await manager.applyEvent(ref, { type: 'message', message: { id: `${ref.sessionId}:user:0`, role: 'user', content: '你好', at: now } })
      await new Promise((resolve) => setTimeout(resolve, 5))

      // 活跃期内不满足空闲条件。
      assert.equal(manager.listIdleSessions(1000, now).length, 0)
      assert.equal(manager.unloadIdleSession(ref, 1000, now), false)

      now += 5000
      assert.equal(manager.listIdleSessions(1000, now).length, 1)
      assert.equal(await store.releaseIdle(ref, 1000), true)
      assert.equal(manager.unloadIdleSession(ref, 1000, now), true)
      assert.equal(manager.hasLiveRecord(ref), false)
      assert.equal(manager.getSnapshot(ref), null)
      assert.equal(manager.getSessionMeta(ref)?.title, '原标题')
      assert.equal(manager.listSessions().length, 1)

      // 迟到的 Agent 标题通知会先恢复历史，再应用新标题。
      await manager.ingestAcpUpdate(ref, { sessionUpdate: 'session_info_update', title: '新标题' })
      assert.equal(manager.hasLiveRecord(ref), true)
      const restored = manager.getSnapshot(ref)
      assert.equal(restored.session.title, '新标题')
      assert.equal(restored.messages.length, 1)
      assert.equal(restored.messages[0].content, '你好')
    } finally {
      await store.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
