import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { AcpConnection } = loadTsModule('src/core/electron/main/agent-runtime/connection/acp/acp-connection.ts')
const { AgentProcessManager } = loadTsModule('src/core/electron/main/agent-runtime/connection/process-manager.ts')

const fixturePath = resolveFromRepo('test/fixtures/acp-test-agent/index.mjs')

const hostAdvertisement = {
  filesystem: { readTextFile: true, writeTextFile: true },
  terminal: { create: true, output: true, waitForExit: true, kill: true, release: true },
  permissions: { request: true },
  elicitation: { form: true, url: true },
  mcp: { forward: true },
}

const key = {
  agentId: 'acp-test-agent',
  projectId: 'proj-1',
  env: { kind: 'windows' },
  cwd: resolveFromRepo('.'),
  configFingerprint: 'node fixture',
}

async function withConnection(env, fn, options = {}) {
  const processManager = new AgentProcessManager({ stderrTailLines: 20 })
  const notifications = []
  const connection = new AcpConnection({
    key,
    command: { command: process.execPath, args: [fixturePath], env },
    processManager,
    hostAdvertisement,
    enableV2: options.enableV2,
    onSessionNotification: (notification) => notifications.push(notification),
    onPermissionRequest: options.onPermissionRequest,
  })
  try {
    await connection.connect()
    await fn({ connection, notifications, processManager })
  } finally {
    await connection.close('test done')
    await processManager.stopAll('test done')
  }
}

function updates(notifications) {
  return notifications.map((notification) => notification.params.update)
}

test('ACP Test Agent: initialize / session/new / prompt 全链路', async () => {
  await withConnection({ ACP_TEST_SCENARIO: 'happy' }, async ({ connection, notifications }) => {
    assert.equal(connection.status, 'ready')
    assert.equal(connection.protocolVersion, 'v1')
    assert.equal(connection.capabilities.history.load, true)

    const ref = await connection.newSession({ cwd: resolveFromRepo('.') })
    assert.equal(ref.sessionId, 's-1')
    assert.equal(ref.projectId, 'proj-1')
    assert.equal(ref.connectionId, connection.connectionId)

    const result = await connection.prompt(ref.sessionId, { text: '你好', operationId: 'op-1' })
    assert.deepEqual(result, { stopReason: 'end_turn' })

    const kinds = updates(notifications).map((update) => update.sessionUpdate)
    assert.ok(kinds.includes('user_message_chunk'))
    assert.ok(kinds.includes('agent_message_chunk'))
    assert.ok(kinds.includes('usage_update'))
    const text = updates(notifications)
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => update.content.text)
      .join('')
    assert.equal(text, '收到：完成')
    assert.ok(notifications.every((notification) => notification.sessionRef.connectionId === connection.connectionId))
  })
})

test('ACP Test Agent: 工具状态更新被完整转发', async () => {
  await withConnection({ ACP_TEST_SCENARIO: 'tool' }, async ({ connection, notifications }) => {
    const ref = await connection.newSession()
    await connection.prompt(ref.sessionId, { text: '跑工具', operationId: 'op-tool' })
    const toolUpdates = updates(notifications).filter((update) => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
    assert.equal(toolUpdates.length, 2)
    assert.equal(toolUpdates[0].toolCallId, 'tc-2')
    assert.equal(toolUpdates[1].status, 'completed')
  })
})

test('ACP Test Agent: 未知 sessionUpdate 原样透传，不丢消息', async () => {
  await withConnection({ ACP_TEST_SCENARIO: 'unknown' }, async ({ connection, notifications }) => {
    const ref = await connection.newSession()
    await connection.prompt(ref.sessionId, { text: '未知', operationId: 'op-unknown' })
    const unknown = updates(notifications).find((update) => update.sessionUpdate === 'future_update')
    assert.ok(unknown)
    assert.equal(unknown.content.type, 'hologram')
  })
})

test('ACP Test Agent: 权限请求走 Host 回调并回写 selected', async () => {
  const seen = []
  await withConnection(
    { ACP_TEST_SCENARIO: 'permission' },
    async ({ connection, notifications }) => {
      const ref = await connection.newSession()
      await connection.prompt(ref.sessionId, { text: '需要权限', operationId: 'op-perm' })
      assert.equal(seen.length, 1)
      assert.equal(seen[0].toolCall.title, '执行命令')
      const text = updates(notifications)
        .filter((update) => update.sessionUpdate === 'agent_message_chunk')
        .map((update) => update.content.text)
        .join('')
      assert.ok(text.includes('权限:allow'))
    },
    {
      onPermissionRequest: async (params) => {
        seen.push(params)
        return { outcome: { outcome: 'selected', optionId: 'allow' } }
      },
    },
  )
})

test('ACP Test Agent: v2 被拒时回退 v1', async () => {
  await withConnection(
    { ACP_TEST_SCENARIO: 'happy', ACP_TEST_REJECT_V2: '1' },
    async ({ connection }) => {
      assert.equal(connection.protocolVersion, 'v1')
      assert.equal(connection.status, 'ready')
    },
    { enableV2: true },
  )
})

test('ACP Test Agent: 初始化前崩溃时 connect 失败且状态 failed', async () => {
  const processManager = new AgentProcessManager({ stderrTailLines: 10 })
  const connection = new AcpConnection({
    key,
    command: { command: process.execPath, args: [fixturePath], env: { ACP_TEST_SCENARIO: 'init-crash' } },
    processManager,
    hostAdvertisement,
  })
  try {
    await assert.rejects(connection.connect())
    assert.equal(connection.status, 'failed')
  } finally {
    await connection.close('test done')
    await processManager.stopAll('test done')
  }
})
