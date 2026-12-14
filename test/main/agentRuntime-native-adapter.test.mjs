import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { NativeAgentAdapter } = loadTsModule('src/core/electron/main/agent-runtime/adapters/native/native-adapter.ts')
const { AgentSessionManager } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-manager.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')

const runSummary = (overrides = {}) => ({
  id: 'run-1',
  threadId: 'thread-1',
  projectId: 'proj-1',
  projectPath: 'D:/proj',
  title: '标题',
  status: 'success',
  modelId: 'm1',
  modelName: 'M1',
  model: 'm1',
  step: 0,
  startedAt: 10,
  endedAt: 20,
  error: null,
  changeCount: 0,
  commandCount: 0,
  ...overrides,
})

const runs = [runSummary(), runSummary({ id: 'run-2', status: 'running', startedAt: 30, endedAt: null })]

const details = [
  {
    summary: runs[0],
    changes: [],
    journal: [],
    messages: [
      { id: 'm1', role: 'user', content: '问题', at: 10 },
      { id: 'm2', role: 'assistant', content: '回答', reasoning: '思考', at: 11 },
      { id: 'm3', role: 'tool', content: '', at: 12, tool: { callId: 'call-1', name: 'Bash', source: 'builtin', status: 'success' } },
    ],
  },
  { summary: runs[1], changes: [], journal: [], messages: [] },
]

function createSource() {
  const source = {
    calls: [],
    steers: [],
    cancels: [],
    listRuns: async (projectId) => (projectId ? runs.filter((run) => run.projectId === projectId) : [...runs]),
    getThread: async () => details,
    listArchivedThreads: async () => [],
    startRun: async (request) => {
      source.calls.push(request)
      const threadId = request.threadId ?? 'thread-1'
      runs.push(runSummary({ id: 'run-3', threadId, status: 'queued', endedAt: null }))
      return { ok: true, runId: 'run-3', threadId }
    },
    steerRun: async (projectId, runId, input) => {
      source.steers.push([projectId, runId, input])
      return { accepted: true, messageId: 'm-steer' }
    },
    cancelRun: (projectId, runId) => {
      source.cancels.push([projectId, runId])
      return true
    },
  }
  return source
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function withAdapter(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-native-'))
  const bus = new AgentEventBus()
  const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
  const manager = new AgentSessionManager({ store, bus })
  try {
    const source = createSource()
    const adapter = new NativeAgentAdapter({ source, sessionManager: manager, resolveModelId: () => 'model-1', now: () => 100 })
    await fn({ adapter, manager, source, store })
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 150))
    await store.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('repository: 线程聚合、消息映射与归档状态', async () => {
  await withAdapter(async ({ adapter }) => {
    const page = await adapter.repository.list({ limit: 10, projectId: 'proj-1' })
    assert.equal(page.items.length, 1)
    const meta = page.items[0]
    assert.equal(meta.title, '标题')
    assert.equal(meta.turn.status, 'running')
    assert.equal(meta.capabilities.actions.steer, true)
    assert.equal(meta.nativeThread.id, 'thread-1')
    assert.equal(meta.nativeThread.runCount, 2)

    const snapshot = await adapter.repository.get(meta.ref)
    assert.equal(snapshot.authority, 'local')
    assert.equal(snapshot.messages.length, 3)
    assert.equal(snapshot.messages[1].reasoning, '思考')
    assert.equal(snapshot.messages[2].tool.callId, 'call-1')
    assert.equal(snapshot.session.turn.status, 'running')
    // 轮次归属与 native 扩展：桌面工作台迁移后靠它还原改动/日志/撤销信息。
    assert.equal(snapshot.messages[0].runId, 'run-1')
    assert.equal(snapshot.extras.runs.length, 2)
    assert.equal(snapshot.extras.runs[0].summary.id, 'run-1')
    assert.deepEqual(snapshot.extras.runs[0].messageIds, ['m1', 'm2', 'm3'])
    assert.deepEqual(snapshot.extras.runs[0].changes, [])
  })
})

test('sendPrompt: startRun 带入 threadId 与模型，运行中事件可归约', async () => {
  await withAdapter(async ({ adapter, manager, source }) => {
    const backend = adapter.backendFor('proj-1', 'D:/proj')
    const snapshot = await manager.loadSession(backend, 'thread-1')
    const ref = snapshot.session.ref
    assert.equal(snapshot.messages.length, 3)

    // 输入区允许逐轮换模型：本轮带上来的 modelId 优先于项目默认模型。
    const result = await manager.sendPrompt(ref, { text: '继续', operationId: 'op-1', modelId: 'model-2' })
    assert.equal(result.mode, 'sent')
    await waitFor(() => source.calls.length === 1, 'startRun call')
    assert.equal(source.calls.length, 1)
    assert.equal(source.calls[0].threadId, 'thread-1')
    assert.equal(source.calls[0].modelId, 'model-2')

    await adapter.ingestNativeEvent({ kind: 'message', projectId: 'proj-1', runId: 'run-3', message: { id: 'm4', role: 'assistant', content: '增量回答', at: 40 } })
    assert.equal(manager.getSnapshot(ref).messages.at(-1).content, '增量回答')

    await adapter.ingestNativeEvent({ kind: 'status', projectId: 'proj-1', runId: 'run-3', threadId: 'thread-1', status: 'success' })
    assert.equal(manager.getSnapshot(ref).session.turn.status, 'completed')
  })
})

test('steer / cancel: 走现有 LocalAgentService 通道', async () => {
  await withAdapter(async ({ adapter, manager, source }) => {
    const backend = adapter.backendFor('proj-1', 'D:/proj')
    const snapshot = await manager.loadSession(backend, 'thread-1')
    const ref = snapshot.session.ref

    // 先发一轮，记录活跃 runId
    await manager.sendPrompt(ref, { text: '第一轮', operationId: 'op-1' })
    await waitFor(() => manager.getSnapshot(ref).session.turn.status === 'running', 'running turn')
    await waitFor(() => source.calls.length === 1, 'startRun call')
    await waitFor(() => backend.activeRuns.size > 0, 'active run')

    // 插话与首轮同一套输入：图片/文件/上下文备注都要原样带进 LocalAgentService。
    const steer = await manager.sendPrompt(ref, {
      text: '插话',
      operationId: 'op-2',
      attachments: [{ id: 'img-1', name: 'a.png', mimeType: 'image/png', width: 1, height: 1, dataUrl: 'data:image/png;base64,AA==', path: 'D:/proj/.agent/a.png' }],
      files: [{ id: 'f-1', name: 'a.ts', path: 'D:/proj/a.ts', relativePath: 'a.ts', kind: 'file' }],
      contextNotes: [{ id: 'n-1', kind: 'browser-tab', title: '页面', text: '标注内容' }],
    })
    assert.equal(steer.mode, 'steer')
    const [steerProject, steerRun, steerInput] = source.steers[0]
    assert.equal(steerProject, 'proj-1')
    assert.equal(steerRun, 'run-3')
    assert.equal(steerInput.text, '插话')
    assert.equal(steerInput.attachments?.[0]?.id, 'img-1')
    assert.equal(steerInput.files?.[0]?.relativePath, 'a.ts')
    assert.equal(steerInput.contextNotes?.[0]?.id, 'n-1')

    await manager.cancel(ref)
    assert.deepEqual(source.cancels[0], ['proj-1', 'run-3'])
  })
})

test('cancel: 外部发起的轮次按当前轮 runId 取消', async () => {
  await withAdapter(async ({ adapter, manager, source }) => {
    const backend = adapter.backendFor('proj-1', 'D:/proj')
    const snapshot = await manager.loadSession(backend, 'thread-1')
    const ref = snapshot.session.ref
    // 需求派发 / 旧 IPC / 远程发起：只有状态事件，没有经过本进程统一层的 sendPrompt。
    runs.push(runSummary({ id: 'run-ext', status: 'running', startedAt: 50, endedAt: null }))
    await adapter.ingestNativeEvent({ kind: 'status', projectId: 'proj-1', runId: 'run-ext', threadId: 'thread-1', status: 'running', startedAt: 50 })
    assert.equal(manager.getSnapshot(ref).session.turn.status, 'running')
    await manager.cancel(ref)
    assert.deepEqual(source.cancels.at(-1), ['proj-1', 'run-ext'])
  })
})
