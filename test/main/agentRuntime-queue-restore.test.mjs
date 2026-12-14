import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')
const { SessionQueueStore } = loadTsModule('src/core/electron/main/agent-runtime/sessions/queue-store.ts')

const capabilities = {
  protocol: 'acp',
  protocolVersion: 'v1',
  actions: { send: true, steer: false, cancel: true, rename: false },
  history: { list: true, load: true, resume: false, fork: false, close: false, subscribe: true },
  interactions: { permission: true, question: false, elicitation: false, plan: false, modes: true, configOptions: true },
  subagents: { visible: false, cancel: false },
  authentication: { terminal: false, browser: false },
}

class BlockingBackend {
  constructor() {
    this.agentId = 'qodercn'
    this.connectionId = 'conn-1'
    this.projectId = 'proj-1'
    this.protocol = 'acp'
    this.capabilities = capabilities
    this.cwd = 'D:/proj'
    this.prompts = []
    this.waiters = []
  }

  createSession() {
    return Promise.resolve({ agentId: this.agentId, connectionId: this.connectionId, projectId: this.projectId, sessionId: 'sess-1' })
  }

  sendPrompt(ref, input) {
    return new Promise((resolve, reject) => {
      this.prompts.push({ input, resolve, reject })
      for (const waiter of this.waiters.splice(0)) waiter()
    })
  }

  nextPrompt(index) {
    if (this.prompts.length > index) return Promise.resolve(this.prompts[index])
    return new Promise((resolve) => {
      const check = () => (this.prompts.length > index ? resolve(this.prompts[index]) : this.waiters.push(check))
      check()
    })
  }

  cancel() {}

  async close() {}
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function buildManager(root, backend) {
  const bus = new AgentEventBus()
  const store = new SessionEventStore({ rootDir: join(root, 'sessions'), bus, flushIntervalMs: 0 })
  const queueStore = new SessionQueueStore({ rootDir: join(root, 'sessions'), debounceMs: 0 })
  const manager = new AgentSessionManager({ store, bus, queueStore })
  return { manager, store, queueStore, backend }
}

test('重启恢复: sending 降级 delivery-unknown，queued 保留并在下次发送时先执行', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-restore-'))
  try {
    const first = await buildManager(root, new BlockingBackend())
    const snapshot = await first.manager.createSession(first.backend)
    const ref = { ...snapshot.session.ref }
    await first.manager.sendPrompt(ref, { text: '第一轮', operationId: 'op-1' })
    await waitFor(() => first.manager.getSnapshot(ref).session.turn.status === 'running', 'first running')
    await first.manager.sendPrompt(ref, { text: '第二轮', operationId: 'op-2' })
    await first.queueStore.flush()

    await first.manager.closeAll('restart')
    await first.store.close()

    const second = await buildManager(root, new BlockingBackend())
    second.manager.restoreQueues(await second.queueStore.loadAll())
    const restored = await second.manager.loadSession(second.backend, ref.sessionId)
    assert.deepEqual(
      restored.queue.map((turn) => turn.state),
      ['queued', 'delivery-unknown'],
    )
    assert.equal(restored.queue[0].messageRef, 'op-2')
    // 队列项带正文预览：面板直接展示用户写的内容。
    assert.equal(restored.queue[0].text, '第二轮')
    assert.equal(restored.session.turn.status, 'failed')
    assert.equal(restored.session.turn.errorCode, 'interrupted')

    const result = await second.manager.sendPrompt(ref, { text: '第三轮', operationId: 'op-3' })
    // 恢复的 queued 先派发，第三条排在其后：受理解果是 queued，而不是 sent。
    assert.equal(result.mode, 'queued')
    const firstPrompt = await second.backend.nextPrompt(0)
    assert.equal(firstPrompt.input.text, '第二轮')
    firstPrompt.resolve({ stopReason: 'end_turn' })
    const secondPrompt = await second.backend.nextPrompt(1)
    assert.equal(secondPrompt.input.text, '第三轮')
    secondPrompt.resolve({ stopReason: 'end_turn' })

    await second.store.close()
    await second.queueStore.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('队列撤回与丢弃后不再被恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-restore-'))
  try {
    const first = await buildManager(root, new BlockingBackend())
    const snapshot = await first.manager.createSession(first.backend)
    const ref = { ...snapshot.session.ref }
    await first.manager.sendPrompt(ref, { text: '第一轮', operationId: 'op-1' })
    await waitFor(() => first.manager.getSnapshot(ref).session.turn.status === 'running', 'running')
    await first.manager.sendPrompt(ref, { text: '待撤回', operationId: 'op-2' })
    await first.manager.removeQueued(ref, 'op-2')
    await first.queueStore.flush()
    await first.manager.closeAll('restart')
    await first.store.close()

    const second = await buildManager(root, new BlockingBackend())
    second.manager.restoreQueues(await second.queueStore.loadAll())
    const restored = await second.manager.loadSession(second.backend, ref.sessionId)
    // 只剩发送中被降级的 delivery-unknown，没有可自动执行的 queued。
    assert.deepEqual(
      restored.queue.map((turn) => turn.state),
      ['delivery-unknown'],
    )
    await second.manager.resolveDeliveryUnknown(ref, 'op-1')
    const after = second.manager.getSnapshot(ref)
    assert.deepEqual(after.queue, [])
    await second.store.close()
    await second.queueStore.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
