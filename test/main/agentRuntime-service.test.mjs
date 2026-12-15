import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentRuntimeService } = loadTsModule('src/core/electron/main/agent-runtime/agent-runtime-service.ts')
const { SessionQueueStore } = loadTsModule('src/core/electron/main/agent-runtime/sessions/queue-store.ts')
const { SessionMetaStore } = loadTsModule('src/core/electron/main/agent-runtime/sessions/session-meta-store.ts')

const runSummary = (overrides = {}) => ({
  id: 'run-1',
  threadId: 'thread-1',
  projectId: 'proj-1',
  projectPath: 'D:/proj',
  title: '本机会话',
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

function createNativeSource() {
  const runs = [runSummary()]
  const details = [
    {
      summary: runs[0],
      changes: [],
      journal: [],
      messages: [
        { id: 'm1', role: 'user', content: '问', at: 10 },
        { id: 'm2', role: 'assistant', content: '答', at: 11 },
      ],
    },
  ]
  const source = {
    runs,
    details,
    calls: [],
    nextRunId: 'run-new',
    queued: [],
    removals: [],
    promotions: [],
    undoes: [],
    compressions: [],
    deletedThreads: [],
    listRuns: async (projectId) => (projectId ? runs.filter((run) => run.projectId === projectId) : [...runs]),
    getThread: async () => details,
    listArchivedThreads: async () => [],
    startRun: async (request) => {
      source.calls.push(request)
      runs.push(runSummary({ id: source.nextRunId, threadId: request.threadId, status: 'queued', endedAt: null }))
      return { ok: true, runId: source.nextRunId, threadId: request.threadId }
    },
    steerRun: async () => ({ accepted: true }),
    cancelRun: () => true,
    listQueued: async () => [...source.queued],
    removeQueued: async (projectId, runId) => {
      source.removals.push([projectId, runId])
      source.queued = source.queued.filter((id) => id !== runId)
      return { ok: true }
    },
    promoteQueued: async (projectId, runId) => {
      source.promotions.push([projectId, runId])
      return { ok: true }
    },
    undoRun: async (projectId, runId) => {
      source.undoes.push([projectId, runId])
      details[0].summary = { ...details[0].summary, status: 'undone', endedAt: 30 }
      return { ok: true, reverted: ['a.txt'], skipped: [] }
    },
    compressContext: async (projectId, threadId) => {
      source.compressions.push([projectId, threadId])
      return { ok: true, beforeMessages: 4, afterMessages: 2 }
    },
    getThreadPromptStatus: async (projectId, threadId) => ({ projectId, threadId, frozen: false, currentBrowserEnabled: false, currentSubagentEnabled: false, changed: true }),
    getRunContext: async () => ({ messages: [], delivered: true, sourceRunId: null, sourceAt: null }),
    getChangeDiff: async () => ({ ok: true, path: 'a.txt', kind: 'overwrite', original: '', backupMissing: false, modified: 'next', drifted: false }),
    previewCheckpoint: async () => ({ ok: true, files: [] }),
    restoreCheckpoint: async () => ({ ok: true, restored: [], removed: [], skipped: [] }),
    listCommandRules: () => ({ rules: [{ pattern: 'rm -rf', level: 'dangerous', sample: '', createdAt: 1 }], file: '.yworkbench/local-agent/command-rules.json' }),
    addCommandRules: (_projectId, rules) => rules,
    removeCommandRule: () => [],
    getStoragePaths: (_projectId, threadId) => ({ threadDir: threadId ? `store/${threadId}` : null, runDir: null }),
    deleteThread: async (projectId, threadId) => {
      source.deletedThreads.push([projectId, threadId])
      return { ok: true }
    },
    deleteRun: async () => ({ ok: true, threadId: 'thread-1', threadDeleted: false }),
    readSubagentTranscript: async () => ({ events: [] }),
  }
  return source
}

const transcriptSessions = [
  {
    sessionId: 'cli-1',
    agentKind: 'claude-code',
    projectId: 'proj-1',
    cwd: 'D:/proj',
    title: 'CLI 会话',
    firstAt: 1,
    lastActivityAt: 9,
    messageCount: 1,
  },
]

function createTranscriptSource() {
  return {
    listSessions: () => transcriptSessions,
    getSessionHistory: () => [{ id: 'c1', role: 'user', content: 'hi', at: 1 }],
  }
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function withService(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-'))
  const emitted = []
  const source = createNativeSource()
  const service = new AgentRuntimeService({
    eventsRootDir: join(root, 'sessions'),
    getEnv: () => ({ kind: 'windows' }),
    getProjectPath: (projectId) => (projectId === 'proj-1' ? 'D:/proj' : null),
    listProjectPaths: () => ['D:/proj'],
    emit: (payload) => emitted.push(payload),
    native: { source, resolveModelId: () => 'm1', resolveThreadSpend: () => ({ CNY: 2.5 }) },
    transcript: createTranscriptSource(),
    acpDescriptors: [],
    eventFlushIntervalMs: 0,
    now: () => 100,
  })
  try {
    await fn({ service, source, emitted })
  } finally {
    await service.dispose()
    await new Promise((resolve) => setTimeout(resolve, 120))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

test('listAgents：native 与 transcript 均可用，未注册 ACP 不出现', async () => {
  await withService(async ({ service }) => {
    const agents = await service.listAgents()
    assert.deepEqual(agents.map((agent) => agent.agentId).sort(), ['native', 'transcript'])
    assert.ok(agents.every((agent) => agent.available))
  })
})

test('listSessions：三源合并、按 agent/project 过滤并分页', async () => {
  await withService(async ({ service }) => {
    const page = await service.listSessions({ limit: 10 })
    assert.equal(page.items.length, 2)
    assert.deepEqual(page.items.map((item) => item.capabilities.protocol).sort(), ['native', 'transcript'])

    const nativeOnly = await service.listSessions({ agentId: 'native', limit: 10 })
    assert.equal(nativeOnly.items.length, 1)

    // 远程目录排除只读来源：CLI 转录历史不能占满分页。
    const withoutTranscript = await service.listSessions({ excludeProtocols: ['transcript'], limit: 10 })
    assert.deepEqual(
      withoutTranscript.items.map((item) => item.capabilities.protocol),
      ['native'],
    )

    const firstPage = await service.listSessions({ limit: 1 })
    assert.equal(firstPage.items.length, 1)
    assert.equal(firstPage.nextCursor, '1')
    const secondPage = await service.listSessions({ limit: 1, cursor: firstPage.nextCursor })
    assert.equal(secondPage.items.length, 1)
    assert.notEqual(secondPage.items[0].ref.sessionId, firstPage.items[0].ref.sessionId)
  })
})

test('listSessions：native 会话随 nativeThread 下发估算花费（手机列表金额）', async () => {
  await withService(async ({ service }) => {
    const native = (await service.listSessions({ agentId: 'native', limit: 10 })).items[0]
    // 装配层注入的 resolveThreadSpend 必须一路传到 Adapter，否则手机列表拿不到金额。
    assert.deepEqual(native.nativeThread?.spend, { CNY: 2.5 })
  })
})

test('native 队列：项目级读取、撤回与置顶走 LocalAgentService', async () => {
  await withService(async ({ service, source }) => {
    source.runs.push(runSummary({ id: 'run-q1', status: 'queued', queuePosition: 1, endedAt: null }), runSummary({ id: 'run-q2', threadId: 'thread-2', status: 'queued', queuePosition: 2, endedAt: null }))
    source.queued = ['run-q1', 'run-q2']

    const items = await service.listNativeQueue('proj-1')
    assert.deepEqual(
      items.map((item) => [item.runId, item.threadId, item.position]),
      [
        ['run-q1', 'thread-1', 0],
        ['run-q2', 'thread-2', 1],
      ],
    )
    assert.equal(items[0].ref.agentId, 'native')
    assert.equal(items[0].title, '本机会话')

    const ref = items[0].ref
    assert.equal(await service.promoteQueued(ref, 'run-q2'), true)
    assert.deepEqual(source.promotions[0], ['proj-1', 'run-q2'])

    assert.equal(await service.removeQueued(ref, 'run-q1'), true)
    assert.deepEqual(source.removals[0], ['proj-1', 'run-q1'])
    assert.deepEqual(source.queued, ['run-q2'])
  })
})

test('native 专属能力：撤销经统一门面转发并重新读盘刷新快照', async () => {
  await withService(async ({ service, source }) => {
    const meta = (await service.listSessions({ agentId: 'native', limit: 10 })).items[0]
    await service.loadSession(meta.ref)

    const result = await service.nativeUndoRun('proj-1', 'thread-1', 'run-1')

    assert.equal(result.ok, true)
    assert.deepEqual(source.undoes, [['proj-1', 'run-1']])
    assert.equal((await service.getSnapshot(meta.ref)).extras.runs[0].summary.status, 'undone')
  })
})

test('native 专属能力：压缩、prompt 状态、命令规则与存储路径走统一命名空间', async () => {
  await withService(async ({ service, source }) => {
    const compressed = await service.nativeCompressContext('proj-1', 'thread-1')
    assert.equal(compressed.ok, true)
    assert.deepEqual(source.compressions, [['proj-1', 'thread-1']])

    const promptStatus = await service.nativeThreadPromptStatus('proj-1', 'thread-1')
    assert.equal(promptStatus.changed, true)

    const rules = service.nativeListCommandRules('proj-1')
    assert.equal(rules.rules.length, 1)
    assert.equal(service.nativeAddCommandRules('proj-1', rules.rules).length, 1)
    assert.deepEqual(service.nativeRemoveCommandRule('proj-1', 'rm -rf'), [])

    assert.deepEqual(service.nativeStoragePaths('proj-1', 'thread-1'), { threadDir: 'store/thread-1', runDir: null })
  })
})

test('native 专属能力：删除会话后统一内存记录一并移除', async () => {
  await withService(async ({ service, source }) => {
    const meta = (await service.listSessions({ agentId: 'native', limit: 10 })).items[0]
    await service.loadSession(meta.ref)
    assert.equal(service.hasSession(meta.ref), true)

    const result = await service.nativeDeleteThread('proj-1', 'thread-1')

    assert.equal(result.ok, true)
    assert.deepEqual(source.deletedThreads, [['proj-1', 'thread-1']])
    assert.equal(service.hasSession(meta.ref), false)
  })
})

test('getSnapshot：native 与 transcript 走各自 Repository，消息结构统一', async () => {
  await withService(async ({ service }) => {
    const list = await service.listSessions({ limit: 10 })
    const nativeMeta = list.items.find((item) => item.capabilities.protocol === 'native')
    const transcriptMeta = list.items.find((item) => item.capabilities.protocol === 'transcript')
    const nativeSnapshot = await service.getSnapshot(nativeMeta.ref)
    assert.equal(nativeSnapshot.messages.length, 2)
    assert.equal(nativeSnapshot.authority, 'local')

    const transcriptSnapshot = await service.getSnapshot(transcriptMeta.ref)
    assert.equal(transcriptSnapshot.messages[0].content, 'hi')
    assert.equal(transcriptSnapshot.session.capabilities.actions.send, false)
  })
})

test('createSession + sendPrompt：本机会话进入统一记录，事件带 seq 广播，Turn 收尾', async () => {
  await withService(async ({ service, source, emitted }) => {
    const created = await service.createSession({ agentId: 'native', projectId: 'proj-1', title: '新会话' })
    assert.equal(created.session.title, '新会话')
    assert.equal(created.session.capabilities.protocol, 'native')
    assert.equal(service.hasSession(created.session.ref), true)

    const list = await service.listSessions({ agentId: 'native', limit: 10 })
    assert.ok(list.items.some((item) => item.ref.sessionId === created.session.ref.sessionId))

    const sendPromise = service.sendPrompt(created.session.ref, { text: '继续', operationId: 'op-1' })
    await waitFor(() => source.calls.length === 1, 'native startRun')
    assert.equal(source.calls[0].threadId, created.session.ref.sessionId)

    await service.ingestNativeEvent({ kind: 'status', projectId: 'proj-1', runId: 'run-new', status: 'success', threadId: created.session.ref.sessionId })
    const result = await sendPromise
    await waitFor(() => emitted.some((payload) => payload.kind === 'event' && payload.event.type === 'turn-updated' && payload.event.turn.status === 'completed'), 'completed turn event')

    assert.equal(result.mode, 'sent')
    const snapshot = await service.getSnapshot(created.session.ref)
    assert.equal(snapshot.session.turn.status, 'completed')
    const sequenced = emitted.filter((payload) => payload.kind === 'event')
    assert.ok(sequenced.length > 0)
    assert.ok(sequenced.every((payload) => typeof payload.seq === 'number' && payload.seq > 0 && payload.eventId))
  })
})

test('archive：会话状态切换并广播 session-updated', async () => {
  await withService(async ({ service, emitted }) => {
    const created = await service.createSession({ agentId: 'native', projectId: 'proj-1', title: '待归档' })
    await service.archive(created.session.ref, true)
    const snapshot = await service.getSnapshot(created.session.ref)
    assert.equal(snapshot.session.state, 'archived')
    await waitFor(() => emitted.some((payload) => payload.kind === 'event' && payload.event.type === 'session-updated'), 'session-updated event')
  })
})

test('只读 transcript 会话拒绝发送，但仍可读快照', async () => {
  await withService(async ({ service }) => {
    const list = await service.listSessions({ agentId: 'claude-code', limit: 10 })
    assert.equal(list.items.length, 1)
    const ref = list.items[0].ref
    const snapshot = await service.getSnapshot(ref)
    assert.equal(snapshot.messages.length, 1)
    await assert.rejects(() => service.sendPrompt(ref, { text: 'hi', operationId: 'op-2' }))
  })
})

test('debugSnapshot：没有 ACP 连接时返回空缓冲', async () => {
  await withService(async ({ service }) => {
    const debug = service.debugSnapshot({})
    assert.deepEqual(debug.connections, [])
    assert.deepEqual(debug.entries, [])
    assert.equal(debug.usage.entries, 0)
  })
})

test('启动恢复：遗留 queue.json 的 queued 项随服务启动进入调度器', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-restart-'))
  const createService = (source, emitted) =>
    new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: (projectId) => (projectId === 'proj-1' ? 'D:/proj' : null),
      listProjectPaths: () => ['D:/proj'],
      emit: (payload) => emitted.push(payload),
      native: { source, resolveModelId: () => 'm1' },
      acpDescriptors: [],
      eventFlushIntervalMs: 0,
      now: () => 100,
    })
  try {
    const setup = createService(createNativeSource(), [])
    const created = await setup.createSession({ agentId: 'native', projectId: 'proj-1', title: '恢复' })
    const ref = { ...created.session.ref }
    await setup.dispose()

    const queueStore = new SessionQueueStore({ rootDir: join(root, 'sessions'), debounceMs: 0 })
    queueStore.save(ref, [{ operationId: 'op-old', messageRef: 'op-old', enqueuedAt: 1, state: 'queued', prompt: { text: '遗留排队', operationId: 'op-old' } }])
    await queueStore.flush()
    await queueStore.close()

    const source = createNativeSource()
    const service = createService(source, [])
    try {
      await service.sendPrompt(ref, { text: '新消息', operationId: 'op-new' })
      await waitFor(() => source.calls.length === 1, 'restored startRun')
      assert.equal(source.calls[0].prompt, '遗留排队')
    } finally {
      await service.dispose()
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('启动恢复：meta.json 里遗留的 running 轮次按中断收尾，列表不再显示运行中', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-meta-'))
  const eventsRootDir = join(root, 'sessions')
  const ref = { agentId: 'codebuddy', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }
  const metaStore = new SessionMetaStore({ rootDir: eventsRootDir, debounceMs: 0 })
  metaStore.save(
    {
      ref,
      title: '卡住的会话',
      state: 'active',
      connection: 'ready',
      auth: 'unknown',
      turn: { status: 'running', startedAt: 10, operationId: 'op-1', delivery: 'sent' },
      capabilities: {
        protocol: 'acp',
        protocolVersion: 'v1',
        actions: { send: true, steer: false, cancel: true, rename: false },
        history: { list: true, load: true, resume: false, fork: false, close: false, subscribe: true },
        interactions: { permission: true, question: false, elicitation: false, plan: false, modes: false, configOptions: false },
        subagents: { visible: false, cancel: false },
        authentication: { terminal: false, browser: false },
      },
      createdAt: 1,
      updatedAt: 10,
      children: [],
    },
    { immediate: true },
  )
  await metaStore.flush()

  const service = new AgentRuntimeService({
    eventsRootDir,
    getEnv: () => ({ kind: 'windows' }),
    getProjectPath: (projectId) => (projectId === 'proj-1' ? 'D:/proj' : null),
    listProjectPaths: () => ['D:/proj'],
    emit: () => undefined,
    acpDescriptors: [],
    eventFlushIntervalMs: 0,
    now: () => 100,
  })
  try {
    const page = await service.listSessions({ limit: 10 })
    const restored = page.items.find((item) => item.ref.sessionId === 'sess-1')
    assert.equal(restored?.turn.status, 'failed')
    assert.equal(restored?.turn.errorCode, 'interrupted')
    // 收尾结果同步回写 meta.json：下次重启不会再闪回运行中（写入是异步排队的，轮询等待落盘）。
    let reread = null
    for (let attempt = 0; attempt < 100; attempt += 1) {
      reread = await new SessionMetaStore({ rootDir: eventsRootDir }).read(ref)
      if (reread?.turn.status === 'failed') break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(reread?.turn.status, 'failed')
    assert.equal(reread?.turn.errorCode, 'interrupted')
  } finally {
    await service.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

const ACP_DESCRIPTOR = { agentId: 'qodercn', label: 'Qoder CN', protocol: 'acp', command: 'qodercn', args: ['--acp'], enableV2: false }
/** 脚本化 ACP 传输：只覆盖本用例需要的 initialize / session/new / session/set_mode。 */
function scriptedAcpTransport(handler) {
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
  return { transport, lines }
}

test('ACP 新建会话沿用偏好模式，切换后写回偏好', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-prefs-'))
  try {
    const preferencesPath = join(root, 'preferences.json')
    await writeFile(preferencesPath, JSON.stringify({ version: 1, modes: { qodercn: 'ask' } }), 'utf8')
    const agent = scriptedAcpTransport((frame, respond) => {
      // 故意不在 initialize 里声明 modes：真实 Agent 常只在 session/new 返回模式清单。
      if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
      if (frame.method === 'session/new') {
        respond({
          jsonrpc: '2.0',
          id: frame.id,
          result: {
            sessionId: 'sess-1',
            modes: {
              availableModes: [
                { id: 'agent', name: 'Agent' },
                { id: 'ask', name: 'Ask' },
              ],
              currentModeId: 'agent',
            },
          },
        })
      }
      if (frame.method === 'session/set_mode') respond({ jsonrpc: '2.0', id: frame.id, result: {} })
    })
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      preferencesPath,
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      acpTransportFactory: () => agent.transport,
      eventFlushIntervalMs: 0,
    })
    try {
      const snapshot = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1' })
      assert.equal(snapshot.session.mode, 'ask')
      assert.deepEqual(
        agent.lines.filter((frame) => frame.method === 'session/set_mode').map((frame) => frame.params.modeId),
        ['ask'],
      )

      await service.setMode(snapshot.session.ref, 'agent')
      const saved = JSON.parse(await readFile(preferencesPath, 'utf8'))
      assert.equal(saved.modes.qodercn, 'agent')
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('ACP 重开旧对话沿用全局模式：session/load 回报 ask 时补回偏好', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-load-mode-'))
  try {
    const preferencesPath = join(root, 'preferences.json')
    await writeFile(preferencesPath, JSON.stringify({ version: 1, modes: { qodercn: 'auto' } }), 'utf8')
    const modes = {
      availableModes: [
        { id: 'agent', name: 'Agent' },
        { id: 'ask', name: 'Ask' },
        { id: 'auto', name: 'Auto' },
      ],
      // 模拟 Agent 在 load 里把模式报成自己的默认 ask。
      currentModeId: 'ask',
    }
    const agent = scriptedAcpTransport((frame, respond) => {
      if (frame.method === 'initialize') {
        respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { load: true } } } })
      }
      if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1', modes } })
      if (frame.method === 'session/load') respond({ jsonrpc: '2.0', id: frame.id, result: { modes } })
      if (frame.method === 'session/set_mode') respond({ jsonrpc: '2.0', id: frame.id, result: {} })
    })
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      preferencesPath,
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      acpTransportFactory: () => agent.transport,
      eventFlushIntervalMs: 0,
    })
    try {
      const created = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1' })
      const loaded = await service.loadSession(created.session.ref)
      assert.equal(loaded.session.mode, 'auto')
      const loadIndex = agent.lines.findIndex((frame) => frame.method === 'session/load')
      assert.ok(loadIndex >= 0)
      const modeAfterLoad = agent.lines
        .slice(loadIndex)
        .filter((frame) => frame.method === 'session/set_mode')
        .map((frame) => frame.params.modeId)
      assert.deepEqual(modeAfterLoad, ['auto'])
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('会话建立前到达的通知先缓冲回放：不抛 Unknown session，事件仍落入快照', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-early-'))
  try {
    const agent = scriptedAcpTransport((frame, respond) => {
      if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
      if (frame.method === 'session/new') {
        // 会话建立请求返回前先发一条 update：连接会缓冲，newSession 结束时再回放。
        respond({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '早期通知' } } } })
        respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
      }
    })
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      acpTransportFactory: () => agent.transport,
      eventFlushIntervalMs: 0,
    })
    try {
      const snapshot = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1', title: '早期会话' })
      assert.equal(snapshot.session.title, '早期会话')
      const deadline = Date.now() + 2000
      let early = false
      while (Date.now() < deadline && !early) {
        const current = await service.getSnapshot(snapshot.session.ref)
        early = Boolean(current?.messages.some((message) => message.content === '早期通知'))
        if (!early) await new Promise((resolve) => setTimeout(resolve, 5))
      }
      assert.equal(early, true)
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('浏览器 MCP：声明 http MCP 时注入 session/new，session/load 复用同一配置', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-browser-mcp-'))
  try {
    const agent = scriptedAcpTransport((frame, respond) => {
      if (frame.method === 'initialize') {
        respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { load: true } } } })
      }
      if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
      if (frame.method === 'session/load') respond({ jsonrpc: '2.0', id: frame.id, result: {} })
    })
    const issued = []
    const browserMcp = {
      issue: async (context) => {
        issued.push(context)
        return { type: 'http', name: 'workbench-browser', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: `Bearer token-${issued.length}` }] }
      },
      dispose: async () => undefined,
    }
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      acpTransportFactory: () => agent.transport,
      browserMcp,
      eventFlushIntervalMs: 0,
    })
    try {
      const snapshot = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1' })
      const newFrame = agent.lines.find((frame) => frame.method === 'session/new')
      assert.equal(newFrame.params.mcpServers.length, 1)
      assert.equal(newFrame.params.mcpServers[0].name, 'workbench-browser')
      assert.equal(issued.length, 1)
      assert.equal(issued[0].projectId, 'proj-1')
      assert.equal(issued[0].projectPath, 'D:/proj')

      await service.loadSession(snapshot.session.ref)
      const loadFrame = agent.lines.find((frame) => frame.method === 'session/load')
      assert.deepEqual(loadFrame.params.mcpServers, newFrame.params.mcpServers)
      assert.equal(issued.length, 1)
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('浏览器 MCP：重启后 load 旧会话，ask_user 仍绑定到该会话', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-mcp-rebind-'))
  try {
    const transportFor = () =>
      scriptedAcpTransport((frame, respond) => {
        if (frame.method === 'initialize') {
          respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { load: true } } } })
        }
        if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
        if (frame.method === 'session/load') respond({ jsonrpc: '2.0', id: frame.id, result: {} })
      })
    const issued = []
    const browserMcp = {
      issue: async (context) => {
        issued.push(context)
        return { type: 'http', name: 'workbench-browser', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: `Bearer token-${issued.length}` }] }
      },
      dispose: async () => undefined,
    }
    const baseOptions = {
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      browserMcp,
      eventFlushIntervalMs: 0,
    }
    const firstAgent = transportFor()
    const first = new AgentRuntimeService({ ...baseOptions, acpTransportFactory: () => firstAgent.transport })
    let ref
    try {
      const created = await first.createSession({ agentId: 'qodercn', projectId: 'proj-1' })
      ref = created.session.ref
      assert.ok(issued[0].sessionRef(), '新会话创建后 ask_user 应已绑定')
    } finally {
      await first.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }

    // 模拟重启：全新 service 的内存缓存为空，只加载旧会话
    const secondAgent = transportFor()
    const second = new AgentRuntimeService({ ...baseOptions, acpTransportFactory: () => secondAgent.transport })
    try {
      await second.loadSession(ref)
      const bound = issued.at(-1).sessionRef()
      assert.ok(bound, '旧会话 load 后 ask_user 应绑定到会话')
      assert.equal(bound.sessionId, 'sess-1')
      assert.equal(bound.projectId, 'proj-1')
    } finally {
      await second.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

const { collectSessionHostRoots } = loadTsModule('src/core/electron/main/agent-runtime/agent-runtime-service.ts')

test('collectSessionHostRoots: 已识别会话只返回所属项目与会话 cwd，不 realpath 其它项目根', () => {
  const roots = collectSessionHostRoots({
    sessionRef: { agentId: 'qodercn', connectionId: 'c1', projectId: 'proj-1', sessionId: 'sess-1' },
    sessionCwd: 'D:/proj',
    requestScope: { projectId: 'proj-other', cwd: 'D:/other/zzh' },
    resolveProjectPath: (projectId) => (projectId === 'proj-1' ? 'D:/proj' : null),
  })
  assert.deepEqual(roots, ['D:/proj'])

  const withCustomCwd = collectSessionHostRoots({
    sessionRef: { agentId: 'qodercn', connectionId: 'c1', projectId: 'proj-1', sessionId: 'sess-1' },
    sessionCwd: 'D:/proj/sub',
    resolveProjectPath: () => 'D:/proj',
  })
  assert.deepEqual(withCustomCwd, ['D:/proj', 'D:/proj/sub'])
})

test('collectSessionHostRoots: 会话不可识别时用连接 scope 兜底，不回落任意项目', () => {
  const roots = collectSessionHostRoots({
    sessionRef: null,
    requestScope: { projectId: 'proj-1', cwd: 'D:/proj/packages/app' },
    resolveProjectPath: (projectId) => (projectId === 'proj-1' ? 'D:/proj' : null),
  })
  assert.deepEqual(roots, ['D:/proj', 'D:/proj/packages/app'])

  const scopeOnlyCwd = collectSessionHostRoots({
    sessionRef: null,
    requestScope: { projectId: 'stale-project', cwd: 'C:/repos/zzh/proj' },
    resolveProjectPath: () => null,
  })
  assert.deepEqual(scopeOnlyCwd, ['C:/repos/zzh/proj'])

  const unresolved = collectSessionHostRoots({ sessionRef: null, resolveProjectPath: () => null })
  assert.deepEqual(unresolved, [])
})

test('ask_user 提问期间 turn 切成 waiting-approval，回答后恢复 running', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-ask-user-'))
  try {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    let ref
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      native: { source: createNativeSource(), resolveModelId: () => 'm1', resolveThreadSpend: () => ({ CNY: 2.5 }) },
      transcript: createTranscriptSource(),
      acpDescriptors: [],
      approvals: {
        question: async () => {
          assert.equal(service.manager.getSessionMeta(ref).turn.status, 'waiting-approval')
          await gate
          return { approved: true, remember: false, answers: [['red']], supplement: '' }
        },
      },
      eventFlushIntervalMs: 0,
      now: () => 100,
    })
    try {
      const snapshot = await service.createSession({ agentId: 'native', projectId: 'proj-1' })
      ref = snapshot.session.ref
      await service.manager.applyEvent(ref, { type: 'turn-updated', turn: { status: 'running', startedAt: 100, operationId: 'op-1', delivery: 'sent' } })

      const asking = service.askUserViaMcp(ref, { questions: [{ question: 'red or blue?', options: ['red', 'blue'] }] })
      // 审批回调里已断言 turn 为 waiting-approval；先放行再 await，避免与 gate 互相等待。
      await new Promise((resolve) => setTimeout(resolve, 50))
      release()
      const result = await asking
      assert.equal(result.isError, false)
      assert.equal(service.manager.getSessionMeta(ref).turn.status, 'running')
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('ACP：同项目同种 Agent 可新建多个，但同时只允许一个在跑', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-dup-'))
  try {
    let seq = 0
    const agent = scriptedAcpTransport((frame, respond) => {
      if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: `sess-${++seq}` } })
      if (frame.method === 'session/prompt') respond({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } })
    })
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      acpTransportFactory: () => agent.transport,
      eventFlushIntervalMs: 0,
    })
    try {
      // 停掉的会话 state 仍是 active，不能因「已存在」挡住新建。
      const first = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1' })
      const second = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1' })

      // 把第一个会话置为运行中：第二个会话此时不能开跑。
      await service.manager.applyEvent(first.session.ref, { type: 'turn-updated', turn: { status: 'running', startedAt: 100, operationId: 'op-1', delivery: 'sent' } })
      await assert.rejects(service.sendPrompt(second.session.ref, { text: 'hi', operationId: 'op-2' }), (error) => error.message === 'ACP_SESSION_BUSY')

      // 第一个结束后，第二个可以正常跑。
      await service.manager.applyEvent(first.session.ref, { type: 'turn-updated', turn: { status: 'completed', finishedAt: 200 } })
      await service.sendPrompt(second.session.ref, { text: 'hi', operationId: 'op-3' })
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('ACP 总开关关闭：列出灰显条目、不拉起进程，新建/预热被拦而本地 Agent 可用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-acp-off-'))
  try {
    const agent = scriptedAcpTransport((frame, respond) => {
      if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
      if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
    })
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: [ACP_DESCRIPTOR],
      acpEnabled: () => false,
      acpTransportFactory: () => agent.transport,
      eventFlushIntervalMs: 0,
      native: { source: createNativeSource(), resolveModelId: () => 'm1' },
    })
    try {
      const acp = (await service.listAgents()).find((item) => item.agentId === 'qodercn')
      assert.ok(acp)
      assert.equal(acp.available, false)
      assert.equal(acp.acp, true)
      // 灰显条目来自描述符：探测/建连都不发生。
      assert.equal(agent.lines.length, 0)
      assert.equal(await service.warmConnection('qodercn', 'proj-1'), false)
      await assert.rejects(service.createSession({ agentId: 'qodercn', projectId: 'proj-1' }), (error) => error.message === 'ACP_DISABLED')
      assert.equal(agent.lines.length, 0)
      // 本地 Agent 不依赖 ACP 进程，仍可用。
      const local = await service.createSession({ agentId: 'native', projectId: 'proj-1', title: '本地会话' })
      assert.equal(local.session.ref.agentId, 'native')
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('ACP 总开关从开到关：adapter 释放、旧会话续发被拦，重开恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-service-acp-toggle-'))
  try {
    let enabled = true
    const agent = scriptedAcpTransport((frame, respond) => {
      if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
      if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
      if (frame.method === 'session/prompt') respond({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } })
    })
    const service = new AgentRuntimeService({
      eventsRootDir: join(root, 'sessions'),
      getEnv: () => ({ kind: 'windows' }),
      getProjectPath: () => 'D:/proj',
      listProjectPaths: () => ['D:/proj'],
      emit: () => undefined,
      acpDescriptors: () => [ACP_DESCRIPTOR],
      acpEnabled: () => enabled,
      acpTransportFactory: () => agent.transport,
      eventFlushIntervalMs: 0,
    })
    try {
      const created = await service.createSession({ agentId: 'qodercn', projectId: 'proj-1' })
      assert.equal((await service.listAgents()).find((item) => item.agentId === 'qodercn').available, true)

      enabled = false
      service.refreshAcpAdapters()
      assert.equal((await service.listAgents()).find((item) => item.agentId === 'qodercn').available, false)
      await assert.rejects(service.sendPrompt(created.session.ref, { text: '继续', operationId: 'op-off' }), (error) => error.message === 'ACP_DISABLED')

      enabled = true
      service.refreshAcpAdapters()
      assert.equal((await service.listAgents()).find((item) => item.agentId === 'qodercn').available, true)
    } finally {
      await service.dispose()
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
