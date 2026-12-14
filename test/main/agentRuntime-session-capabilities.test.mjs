import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const capabilities = {
  protocol: 'acp',
  protocolVersion: 'v1',
  actions: { send: true, steer: false, cancel: true, rename: false },
  history: { list: false, load: true, resume: false, fork: false, close: false, subscribe: true },
  interactions: { permission: true, question: false, elicitation: false, plan: false, modes: false, configOptions: false },
  subagents: { visible: false, cancel: false },
  authentication: { terminal: false, browser: false },
}

const ref = { agentId: 'codebuddy', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

function createBackend() {
  return {
    agentId: 'codebuddy',
    connectionId: 'conn-1',
    projectId: 'proj-1',
    protocol: 'acp',
    cwd: 'D:/proj',
    capabilities,
    initialModes: () => [{ id: 'plan', name: 'Plan' }],
    sessionCapabilities: () => ({ interactions: { modes: true } }),
    createSession: async () => ref,
    sendPrompt: async () => undefined,
    cancel: () => undefined,
    close: async () => undefined,
  }
}

async function withManager(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-session-caps-'))
  const bus = new AgentEventBus()
  const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
  const manager = new AgentSessionManager({ store, bus, now: () => 10 })
  try {
    await fn(manager)
  } finally {
    await store.close()
    await new Promise((resolve) => setTimeout(resolve, 100))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('会话级能力：session/new 声明的 modes 写入 meta 与模式清单', async () => {
  await withManager(async (manager) => {
    const snapshot = await manager.createSession(createBackend(), {})
    assert.equal(snapshot.session.capabilities.interactions.modes, true)
    assert.deepEqual(snapshot.session.availableModes, [{ id: 'plan', name: 'Plan' }])
  })
})

test('事件升级：mode/config 通知把对应能力置 true，其他能力保持不变', async () => {
  await withManager(async (manager) => {
    await manager.createSession(createBackend(), {})
    await manager.applyEvent(ref, { type: 'mode', mode: 'plan' })
    let snapshot = manager.getSnapshot(ref)
    assert.equal(snapshot.session.mode, 'plan')
    assert.equal(snapshot.session.capabilities.interactions.modes, true)
    assert.equal(snapshot.session.capabilities.interactions.configOptions, false)
    assert.equal(snapshot.session.capabilities.actions.steer, false)

    await manager.applyEvent(ref, { type: 'config', options: [{ id: 'mode', name: 'Permission Mode', type: 'select' }] })
    snapshot = manager.getSnapshot(ref)
    assert.equal(snapshot.session.capabilities.interactions.configOptions, true)
    assert.deepEqual(snapshot.session.configOptions, [{ id: 'mode', name: 'Permission Mode', type: 'select' }])
  })
})
