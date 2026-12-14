import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AcpConnection, AcpConnectionError } = loadTsModule('src/core/electron/main/agent-runtime/connection/acp/acp-connection.ts')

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
  assert.deepEqual(agent.lines[0].params.clientCapabilities.fs, { readTextFile: true, writeTextFile: true })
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
