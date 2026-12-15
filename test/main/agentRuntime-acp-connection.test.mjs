import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AcpConnection, AcpConnectionError, acpErrorMessageOf, agentOutputErrorText } = loadTsModule('src/core/electron/main/agent-runtime/connection/acp/acp-connection.ts')

const key = {
  agentId: 'qodercn',
  projectId: 'proj-1',
  env: { kind: 'windows' },
  cwd: 'D:\\proj',
  configFingerprint: 'cmd=qodercn|args=--acp',
}

const hostAdvertisement = {
  filesystem: { readTextFile: true, writeTextFile: true },
  terminal: { create: true, output: true, waitForExit: true, kill: true, release: true },
  permissions: { request: true },
  elicitation: { form: true, url: true },
  mcp: { forward: true },
}

function scriptedTransport(handler) {
  let lineListener = null
  let exitListener = null
  const lines = []
  const respond = (message) => lineListener?.(JSON.stringify(message))
  const transport = {
    write: (line) => {
      const frame = JSON.parse(line)
      lines.push(frame)
      queueMicrotask(() => handler(frame, respond, transport))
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
  return {
    transport,
    lines,
    respond,
    emitLine: (frame) => lineListener?.(JSON.stringify(frame)),
    exit: (info = { code: 0, signal: null }) => exitListener?.(info),
  }
}

function defaultAgent(agentCapabilities = { loadSession: true, sessionCapabilities: { list: true } }) {
  return (frame, respond) => {
    if (frame.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: frame.params.protocolVersion, agentCapabilities } })
      return
    }
    if (frame.method === 'session/new') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
      return
    }
    if (frame.method === 'session/prompt') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { stopReason: 'end_turn' } })
    }
  }
}

test('connect: initialize 成功后 ready，能力来自 Agent 声明', async () => {
  const agent = scriptedTransport(defaultAgent())
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  assert.equal(connection.status, 'ready')
  assert.equal(connection.protocolVersion, 'v1')
  assert.equal(connection.capabilities.history.load, true)
  assert.equal(connection.capabilities.history.list, true)
  assert.equal(connection.capabilities.actions.steer, false)
  assert.equal(agent.lines[0].method, 'initialize')
  assert.equal('fs' in agent.lines[0].params.clientCapabilities, false)
  assert.equal('terminal' in agent.lines[0].params.clientCapabilities, false)
  await connection.close()
})

test('connect: 开启 v2 但版本不符时回退 v1', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') {
      if (frame.params.protocolVersion === 2) {
        respond({ jsonrpc: '2.0', id: frame.id, error: { code: -32022, message: 'unsupported', data: { supported: [1] } } })
        return
      }
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    }
  })
  const connection = new AcpConnection({
    key,
    command: { command: 'qodercn', args: ['--acp'] },
    transport: agent.transport,
    hostAdvertisement,
    enableV2: true,
  })
  await connection.connect()
  assert.equal(connection.protocolVersion, 'v1')
  assert.equal(connection.status, 'ready')
  assert.equal(agent.lines.filter((frame) => frame.method === 'initialize').length, 2)
  await connection.close()
})

test('setSessionTitle: 声明 title 能力后发送 session/set_title，标题以 Agent 存储结果为准', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: frame.params.protocolVersion, agentCapabilities: { sessionCapabilities: { title: {} } } } })
      return
    }
    if (frame.method === 'session/new') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
      return
    }
    if (frame.method === 'session/set_title') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { title: 'Agent 存储的标题' } })
    }
  })
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  assert.equal(connection.capabilities.actions.rename, true)
  await connection.newSession()
  const stored = await connection.setSessionTitle('sess-1', '用户标题')
  assert.equal(stored, 'Agent 存储的标题')
  const frame = agent.lines.find((item) => item.method === 'session/set_title')
  assert.deepEqual(frame.params, { sessionId: 'sess-1', title: '用户标题' })
  await connection.close()
})

test('setSessionTitle: 未声明 title 能力时拒绝', async () => {
  const agent = scriptedTransport(defaultAgent())
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  await connection.newSession()
  await assert.rejects(connection.setSessionTitle('sess-1', 'x'), /session\/set_title/)
  await connection.close()
})

test('connect: initialize 失败标记 failed 并抛出协商错误', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, error: { code: -32022, message: 'nope', data: { supported: [2] } } })
  })
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await assert.rejects(connection.connect(), /nope/)
  assert.equal(connection.status, 'failed')
})

test('newSession: 会话建立前到达的未知通知按 generation 回放', async () => {
  const agent = scriptedTransport(defaultAgent())
  const received = []
  const connection = new AcpConnection({
    key,
    command: { command: 'qodercn', args: ['--acp'] },
    transport: agent.transport,
    hostAdvertisement,
    onSessionNotification: (notification) => received.push(notification),
  })
  await connection.connect()
  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk' } } })
  assert.equal(connection.pendingNotifications, 1)

  const ref = await connection.newSession({ cwd: 'D:\\proj' })
  assert.equal(ref.sessionId, 'sess-1')
  assert.equal(received.length, 1)
  assert.equal(received[0].sessionRef.connectionId, connection.connectionId)
  assert.equal(received[0].sessionRef.projectId, 'proj-1')
  assert.equal(connection.pendingNotifications, 0)
  await connection.close()
})

test('prompt / cancel: 文本块与取消通知按 ACP 方法发送', async () => {
  const agent = scriptedTransport(defaultAgent())
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  const ref = await connection.newSession()

  const result = await connection.prompt(ref.sessionId, { text: '你好', operationId: 'op-1' })
  assert.deepEqual(result, { stopReason: 'end_turn' })
  const promptFrame = agent.lines.find((frame) => frame.method === 'session/prompt')
  assert.deepEqual(promptFrame.params.prompt, [{ type: 'text', text: '你好' }])

  connection.cancel(ref.sessionId)
  const cancelFrame = agent.lines.find((frame) => frame.method === 'session/cancel')
  assert.deepEqual(cancelFrame.params, { sessionId: 'sess-1' })
  await connection.close()
})

test('prompt: 取消后的冷却窗口内下一条 prompt 延后发送', async () => {
  const agent = scriptedTransport(defaultAgent())
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement, cancelCooldownMs: 80 })
  await connection.connect()
  const ref = await connection.newSession()

  connection.cancel(ref.sessionId)
  const startedAt = Date.now()
  const result = await connection.prompt(ref.sessionId, { text: '继续', operationId: 'op-2' })
  assert.equal(result.stopReason, 'end_turn')
  assert.ok(Date.now() - startedAt >= 60, 'prompt should wait for cancel cooldown')
  await connection.close()
})

test('未知能力: 未声明 load 时 loadSession 返回 unsupported', async () => {
  const agent = scriptedTransport(defaultAgent({ sessionCapabilities: { list: true } }))
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  await assert.rejects(connection.loadSession('sess-1'), (error) => error instanceof AcpConnectionError && error.code === 'unsupported')
  await connection.close()
})

test('Agent 请求: permission 委托给 Host，缺省返回 cancelled', async () => {
  const agent = scriptedTransport(defaultAgent())
  const seen = []
  const connection = new AcpConnection({
    key,
    command: { command: 'qodercn', args: ['--acp'] },
    transport: agent.transport,
    hostAdvertisement,
    onPermissionRequest: async (params, requestId) => {
      seen.push([params.toolCall?.title, requestId])
      return { outcome: { outcome: 'selected', optionId: 'allow' } }
    },
  })
  await connection.connect()
  agent.emitLine({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: 'sess-1', toolCall: { title: '执行命令' }, options: [] } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(seen, [['执行命令', 99]])
  const response = agent.lines.find((frame) => frame.id === 99)
  assert.deepEqual(response.result, { outcome: { outcome: 'selected', optionId: 'allow' } })
  await connection.close()
})

test('进程退出: 状态变 disconnected，未完成请求被拒绝', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1 } })
    if (frame.method === 'session/new') respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
    // session/prompt 故意不响应
  })
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  const ref = await connection.newSession()
  const pending = connection.prompt(ref.sessionId, { text: 'x', operationId: 'op-2' })
  agent.exit()
  await assert.rejects(pending, /exited/)
  assert.equal(connection.status, 'disconnected')
})

test('close: 结束连接后方法返回 exited 错误', async () => {
  const agent = scriptedTransport(defaultAgent())
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  await connection.close()
  await assert.rejects(connection.newSession(), (error) => error instanceof AcpConnectionError && error.code === 'exited')
})

// ── CodeBuddy 相位兜底：输出完成、不回 session/prompt 响应 ──

const phaseUpdate = (phase, turnKey) => ({
  sessionUpdate: 'session_info_update',
  _meta: { 'codebuddy.ai/agentPhase': { phase }, 'codebuddy.ai/messageRequestId': turnKey },
})

const codeBuddyPhaseOf = (update) => {
  const meta = update._meta
  const phase = meta?.['codebuddy.ai/agentPhase']?.phase
  if (typeof phase !== 'string') return null
  const turnKey = meta?.['codebuddy.ai/messageRequestId']
  return { phase: phase === 'idle' ? 'idle' : 'active', ...(typeof turnKey === 'string' ? { turnKey } : {}) }
}

function phaseAgent() {
  return scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
      return
    }
    if (frame.method === 'session/new') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
    }
    // session/prompt 故意不响应（真实 CodeBuddy 的已知行为）
  })
}

test('prompt: Agent 只发 idle 相位时兜底收尾，且不向 Agent 补发取消通知', async () => {
  const agent = phaseAgent()
  const connection = new AcpConnection({ key, command: { command: 'codebuddy', args: ['--acp'] }, transport: agent.transport, hostAdvertisement, turnPhaseOf: codeBuddyPhaseOf })
  await connection.connect()
  const ref = await connection.newSession()

  let settled = false
  const pending = connection.prompt(ref.sessionId, { text: '你好', operationId: 'op-1' }).then((value) => {
    settled = true
    return value
  })

  // prompt 发出瞬间可能先到「上一轮 idle」：还没看到活动相位时不能结算。
  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: phaseUpdate('idle', 'turn-1') } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(settled, false)

  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: phaseUpdate('preparing', 'turn-1') } })
  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: phaseUpdate('idle', 'turn-1') } })
  assert.deepEqual(await pending, { stopReason: 'end_turn' })
  // 本地收尾是一致性兜底，不能把取消请求真的发给 Agent。
  assert.equal(
    agent.lines.some((frame) => frame.method === '$/cancel_request'),
    false,
  )
  await connection.close()
})

test('prompt: idle 相位属于另一轮时不结算当前轮', async () => {
  const agent = phaseAgent()
  const connection = new AcpConnection({ key, command: { command: 'codebuddy', args: ['--acp'] }, transport: agent.transport, hostAdvertisement, turnPhaseOf: codeBuddyPhaseOf })
  await connection.connect()
  const ref = await connection.newSession()

  let settled = false
  const pending = connection.prompt(ref.sessionId, { text: '你好', operationId: 'op-1' }).then((value) => {
    settled = true
    return value
  })
  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: phaseUpdate('model_streaming', 'turn-1') } })
  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: phaseUpdate('idle', 'turn-other') } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(settled, false)

  agent.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: phaseUpdate('idle', 'turn-1') } })
  assert.deepEqual(await pending, { stopReason: 'end_turn' })
  await connection.close()
})

test('loadSession: 回放通知被捕获而不直接路由，本地可按需取回', async () => {
  const received = []
  let agentRef = null
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
      return
    }
    if (frame.method === 'session/load') {
      agentRef.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '历史' } } } })
      agentRef.emitLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '正文' } } } })
      respond({ jsonrpc: '2.0', id: frame.id, result: {} })
    }
  })
  agentRef = agent
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement, onSessionNotification: (notification) => received.push(notification) })
  await connection.connect()

  const ref = await connection.loadSession('sess-1')
  assert.equal(ref.sessionId, 'sess-1')
  // 回放不能直接进事件流：本地已有历史时会被重复追加。
  assert.equal(received.length, 0)
  const replay = connection.takeReplayedNotifications('sess-1')
  assert.equal(replay.length, 2)
  assert.equal(replay[0].sessionRef.sessionId, 'sess-1')
  assert.deepEqual(connection.takeReplayedNotifications('sess-1'), [])
  await connection.close()
})

test('newSession/loadSession: 会话 cwd 存入会话并在 load 时沿用', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
      return
    }
    if (frame.method === 'session/new') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'sess-1' } })
      return
    }
    if (frame.method === 'session/load') {
      respond({ jsonrpc: '2.0', id: frame.id, result: {} })
    }
  })
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  await connection.newSession({ cwd: 'D:\\proj\\packages\\app', additionalDirectories: ['D:\\proj\\libs'] })
  const newFrame = agent.lines.find((frame) => frame.method === 'session/new')
  assert.equal(newFrame.params.cwd, 'D:\\proj\\packages\\app')
  assert.deepEqual(newFrame.params.additionalDirectories, ['D:\\proj\\libs'])
  assert.equal(connection.cwdForSession('sess-1'), 'D:\\proj\\packages\\app')

  await connection.loadSession('sess-1')
  const loadFrame = agent.lines.find((frame) => frame.method === 'session/load')
  assert.equal(loadFrame.params.cwd, 'D:\\proj\\packages\\app')
  await connection.close()
})

test('listSessionSummaries: 丢弃 cwd 不在本连接根下的跨项目会话', async () => {
  const agent = scriptedTransport((frame, respond) => {
    if (frame.method === 'initialize') {
      respond({ jsonrpc: '2.0', id: frame.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {} } } } })
      return
    }
    if (frame.method === 'session/list') {
      respond({
        jsonrpc: '2.0',
        id: frame.id,
        result: {
          sessions: [{ sessionId: 'sess-root', cwd: 'D:\\proj' }, { sessionId: 'sess-sub', cwd: 'D:\\proj\\sub' }, { sessionId: 'sess-other', cwd: 'D:\\other' }, { sessionId: 'sess-no-cwd' }],
        },
      })
    }
  })
  const connection = new AcpConnection({ key, command: { command: 'qodercn', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  const summaries = await connection.listSessionSummaries()
  assert.deepEqual(summaries.map((summary) => summary.ref.sessionId).sort(), ['sess-no-cwd', 'sess-root', 'sess-sub'])
  await connection.close()
})

// ── 配额/限流错误：CodeBuddy 不发 prompt 响应也不发 idle，必须接住并让 Turn 失败 ──

test('acpErrorMessageOf: 识别带 userMessageId 的配额错误并保留完整原文', () => {
  const detail = '429 您的使用量已超出频率限制，将在 2026-12-16 10:10:59 UTC+8 重置，您也可以切换其他模型继续使用。'
  const params = {
    sessionId: 'sess-1',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `Quota exceeded: ${detail}` },
      _meta: { 'codebuddy.ai/userMessageId': 'msg-1' },
    },
  }
  assert.equal(acpErrorMessageOf(params), `Quota exceeded: ${detail}`)
  // 普通消息即使带 userMessageId 也不能误判成失败。
  assert.equal(acpErrorMessageOf({ ...params, update: { ...params.update, content: { type: 'text', text: '你好' } } }), null)
  // stderr 里的限流文字同样只认 429 + 限流语义的组合。
  assert.equal(agentOutputErrorText(`Quota exceeded: ${detail}`), `Quota exceeded: ${detail}`)
  assert.equal(agentOutputErrorText('normal progress output'), null)
})

test('prompt: CodeBuddy 配额错误通知让挂起的 prompt 带原文失败', async () => {
  const agent = phaseAgent()
  const connection = new AcpConnection({ key, command: { command: 'codebuddy', args: ['--acp'] }, transport: agent.transport, hostAdvertisement })
  await connection.connect()
  await connection.newSession()

  const detail = '429 您的使用量已超出频率限制，将在 2026-12-16 10:10:59 UTC+8 重置'
  const pending = connection.prompt('sess-1', { text: '你好', operationId: 'op-1' })
  agent.emitLine({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Quota exceeded: ${detail}` }, _meta: { 'codebuddy.ai/userMessageId': 'msg-1' } } },
  })
  await assert.rejects(pending, (error) => error instanceof Error && error.message.includes(detail))
  await connection.close()
})
