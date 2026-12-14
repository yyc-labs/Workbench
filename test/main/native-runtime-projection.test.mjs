import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { nativeThreadOf, nativeTurnsOf } = loadTsModule('src/core/renderer/pages/agent/nativeRuntimeProjection.ts')
const { runtimeMetaInSessions, runtimeTurnDetailOf, workspaceThreadOf } = loadTsModule('src/core/renderer/pages/agent/runtimeWorkspaceProjection.ts')

const nativeThread = {
  id: 'thread-1',
  projectId: 'p1',
  projectPath: 'D:/proj',
  title: '会话标题',
  status: 'success',
  createdAt: 10,
  updatedAt: 20,
  lastRunId: 'run-1',
  runCount: 2,
  changeCount: 3,
  activeRunStartedAt: null,
  modelId: 'm1',
  modelName: 'M1',
  model: 'm1',
  error: null,
  contextTokens: null,
  titleLocked: true,
  archivedAt: null,
}

function meta(overrides = {}) {
  return {
    ref: { agentId: 'native', connectionId: 'c1', projectId: 'p1', sessionId: 'thread-1' },
    title: '会话标题',
    state: 'active',
    connection: 'ready',
    auth: 'authenticated',
    turn: { status: 'completed', finishedAt: 20 },
    capabilities: { protocol: 'native' },
    createdAt: 10,
    updatedAt: 20,
    children: [],
    nativeThread,
    ...overrides,
  }
}

test('nativeThreadOf 沿用 Adapter 摘要，状态/归档以实时 meta 为准，缺省时按 meta 兜底', () => {
  const live = nativeThreadOf(meta({ turn: { status: 'running', startedAt: 30, operationId: 'run-9', delivery: 'sent' } }))
  assert.equal(live.id, 'thread-1')
  assert.equal(live.status, 'running')
  assert.equal(live.activeRunStartedAt, 30)
  // 标题/模型/计数来自摘要，但 updatedAt 跟实时 meta 走。
  assert.equal(live.title, '会话标题')
  assert.equal(live.modelId, 'm1')
  assert.equal(live.updatedAt, 20)
  const fallback = nativeThreadOf(meta({ nativeThread: undefined, state: 'archived', turn: { status: 'failed', errorCode: 'timeout' } }))
  assert.equal(fallback.id, 'thread-1')
  assert.equal(fallback.status, 'failed')
  assert.equal(fallback.error, 'timeout')
  assert.equal(fallback.archivedAt, 20)
})

test('nativeTurnsOf 从 extras 还原轮次、消息与改动', () => {
  const snapshot = {
    session: meta(),
    authority: 'local',
    replay: 'live',
    messages: [
      { id: 'm1', role: 'user', content: '你好', at: 11 },
      { id: 'm2', role: 'assistant', content: '你好！', reasoning: '思考', at: 12 },
    ],
    children: [],
    pendingPermissions: [],
    queue: [],
    extras: {
      runs: [
        {
          summary: { id: 'run-1', status: 'success', startedAt: 10, endedAt: 20, title: '会话标题' },
          messageIds: ['m1', 'm2'],
          changes: [{ path: 'a.ts', kind: 'update', added: 1, removed: 0, scope: 'project' }],
          journal: [{ id: 'j1' }],
        },
      ],
    },
  }
  const turns = nativeTurnsOf(snapshot)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].summary.id, 'run-1')
  assert.deepEqual(
    turns[0].messages.map((message) => message.id),
    ['m1', 'm2'],
  )
  assert.equal(turns[0].messages[1].reasoning, '思考')
  assert.equal(turns[0].changes[0].path, 'a.ts')
  assert.equal(turns[0].journal[0].id, 'j1')
})

test('nativeTurnsOf: messageIds 缺失时按 message.runId 回退，extras 之外的新消息补一条实时轮次', () => {
  const snapshot = {
    session: meta({ turn: { status: 'running', startedAt: 5, operationId: 'run-2', delivery: 'sent' } }),
    authority: 'local',
    replay: 'live',
    messages: [
      { id: 'm1', role: 'user', content: 'hi', at: 1, runId: 'run-1' },
      { id: 'm2', role: 'user', content: '继续', at: 6, runId: 'run-2' },
      { id: 'm3', role: 'assistant', content: 'ok', at: 7, runId: 'run-2' },
      // 插话标记要保留：桌面「立即发送」按 interjection + 内容做落地对账。
      { id: 'm4', role: 'user', content: '补充', at: 8, runId: 'run-2', interjection: true },
    ],
    children: [],
    pendingPermissions: [],
    queue: [],
    extras: { runs: [{ summary: { id: 'run-1', status: 'success', startedAt: 1 }, messageIds: [], changes: [], journal: [] }] },
  }
  const turns = nativeTurnsOf(snapshot)
  assert.deepEqual(
    turns[0].messages.map((message) => message.id),
    ['m1'],
  )
  // 运行中的当前轮：extras 还没刷新，这里按 runId + 会话 turn 状态补出实时轮次。
  assert.equal(turns.length, 2)
  assert.equal(turns[1].summary.id, 'run-2')
  assert.equal(turns[1].summary.status, 'running')
  assert.equal(turns[1].summary.startedAt, 5)
  assert.equal(turns[1].summary.title, '继续')
  assert.deepEqual(
    turns[1].messages.map((message) => message.id),
    ['m2', 'm3', 'm4'],
  )
  assert.equal(turns[1].messages[2].interjection, true)
})

test('nativeTurnsOf: 无 extras 时也能从消息实时投影；没有消息返回 null', () => {
  const snapshot = {
    session: meta(),
    authority: 'local',
    replay: 'live',
    messages: [{ id: 'm1', role: 'user', content: '新会话', at: 3, runId: 'run-9' }],
    children: [],
    pendingPermissions: [],
    queue: [],
  }
  const turns = nativeTurnsOf(snapshot)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].summary.id, 'run-9')
  assert.equal(turns[0].summary.status, 'success')
  assert.equal(nativeTurnsOf({ ...snapshot, messages: [] }), null)
})

test('runtimeMetaInSessions 按项目/线程命中全部来源，并优先本机', () => {
  const sessions = [meta(), meta({ ref: { agentId: 'qodercn', connectionId: 'c2', projectId: 'p1', sessionId: 'thread-1' }, capabilities: { protocol: 'acp' } })]
  assert.equal(runtimeMetaInSessions(sessions, 'p1', 'thread-1').ref.agentId, 'native')
  assert.equal(runtimeMetaInSessions(sessions, 'p2', 'thread-1'), null)
  assert.equal(runtimeMetaInSessions([sessions[1]], 'p1', 'thread-1').capabilities.protocol, 'acp')
})

test('workspaceThreadOf: 非本机来源按 meta 兜底出摘要，并带来源标记', () => {
  const acpMeta = meta({
    ref: { agentId: 'qodercn', connectionId: 'c2', projectId: 'p1', sessionId: 'acp-1' },
    title: 'ACP 会话',
    capabilities: { protocol: 'acp' },
    cwd: 'D:/proj',
    turn: { status: 'running', startedAt: 30, operationId: 'op-1', delivery: 'sent' },
    nativeThread: undefined,
  })
  const thread = workspaceThreadOf(acpMeta)
  assert.equal(thread.id, 'acp-1')
  assert.equal(thread.source, 'acp')
  assert.equal(thread.status, 'running')
  assert.equal(thread.activeRunStartedAt, 30)
  assert.equal(thread.projectPath, 'D:/proj')
  assert.equal(workspaceThreadOf(meta()).source, 'native')
})

test('runtimeTurnDetailOf: ACP 快照合成只读轮次，工具状态/内容块进入工具卡', () => {
  const acpMeta = meta({
    ref: { agentId: 'qodercn', connectionId: 'c2', projectId: 'p1', sessionId: 'acp-1' },
    title: 'ACP 会话',
    capabilities: { protocol: 'acp' },
    cwd: 'D:/proj',
    turn: { status: 'completed', finishedAt: 40 },
    nativeThread: undefined,
  })
  const snapshot = {
    session: acpMeta,
    authority: 'agent',
    replay: 'live',
    messages: [
      { id: 'u1', role: 'user', content: '跑一下测试', at: 11 },
      {
        id: 'tool:t1',
        role: 'tool',
        content: '',
        at: 12,
        tool: { callId: 't1', name: 'Run tests', source: 'external', status: 'success', summary: 'Run tests' },
        blocks: [{ blockId: 'b1', kind: 'terminal', terminalId: 't1', output: 'ok', status: 'complete' }],
      },
      { id: 'a1', role: 'assistant', content: '测试通过', at: 13 },
    ],
    children: [],
    pendingPermissions: [],
    queue: [],
  }
  const detail = runtimeTurnDetailOf(snapshot)
  assert.equal(detail.summary.projectId, 'p1')
  assert.equal(detail.summary.status, 'success')
  assert.deepEqual(
    detail.messages.map((message) => message.id),
    ['u1', 'tool:t1', 'a1'],
  )
  const tool = detail.messages[1]
  assert.equal(tool.role, 'tool')
  assert.equal(tool.tool.callId, 't1')
  assert.equal(tool.tool.status, 'success')
  assert.equal(tool.tool.detail, 'ok')
})
