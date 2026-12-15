import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { reduceAgentRuntimeBroadcast, upsertSessionMeta } = loadTsModule('src/core/renderer/stores/agentRuntimeReducer.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

const capabilities = {
  protocol: 'acp',
  protocolVersion: 'v1',
  actions: { send: true, steer: false, cancel: true, rename: false },
  history: { list: true, load: true, resume: false, fork: false, close: false, subscribe: true },
  interactions: { permission: true, question: false, elicitation: false, plan: false, modes: true, configOptions: true },
  subagents: { visible: false, cancel: false },
  authentication: { terminal: false, browser: false },
}

const meta = (overrides = {}) => ({
  ref,
  title: '会话',
  state: 'active',
  connection: 'ready',
  auth: 'unknown',
  turn: { status: 'idle' },
  capabilities,
  createdAt: 1,
  updatedAt: 1,
  children: [],
  ...overrides,
})

const snapshot = { session: meta(), authority: 'agent', replay: 'live', messages: [], children: [], pendingPermissions: [], queue: [] }

function emptyState() {
  return { agentRuntimeAgents: [], agentRuntimeSessions: [], agentRuntimeSnapshots: {}, agentRuntimeSnapshotStatus: {}, agentRuntimeLastSeq: {} }
}

test('快照广播：写入快照、状态 ready 并同步列表', () => {
  const patch = reduceAgentRuntimeBroadcast(emptyState(), { kind: 'snapshot', snapshot })
  assert.equal(patch.agentRuntimeSnapshotStatus['qodercn\u0000conn-1\u0000proj-1\u0000sess-1'], 'ready')
  assert.equal(patch.agentRuntimeSnapshots['qodercn\u0000conn-1\u0000proj-1\u0000sess-1'].session.title, '会话')
  assert.equal(patch.agentRuntimeSessions.length, 1)
})

test('事件归约：无快照时忽略；有快照时按 seq 单调应用并去重', () => {
  const base = { ...emptyState(), agentRuntimeSnapshots: { [key()]: snapshot }, agentRuntimeSnapshotStatus: { [key()]: 'ready' } }
  assert.deepEqual(reduceAgentRuntimeBroadcast({ ...base, agentRuntimeSnapshots: {} }, event(2, { type: 'turn-updated', turn: { status: 'running', startedAt: 2, operationId: 'op', delivery: 'sent' } })), {})

  const first = reduceAgentRuntimeBroadcast(base, event(2, { type: 'turn-updated', turn: { status: 'running', startedAt: 2, operationId: 'op', delivery: 'sent' } }))
  assert.equal(first.agentRuntimeSnapshots[key()].session.turn.status, 'running')
  assert.equal(first.agentRuntimeLastSeq[key()], 2)

  const same = { ...base, ...first }
  assert.deepEqual(reduceAgentRuntimeBroadcast(same, event(2, { type: 'turn-updated', turn: { status: 'completed', finishedAt: 3 } })), {})
  assert.deepEqual(reduceAgentRuntimeBroadcast(same, event(1, { type: 'turn-updated', turn: { status: 'completed', finishedAt: 3 } })), {})

  const next = reduceAgentRuntimeBroadcast(same, event(3, { type: 'turn-updated', turn: { status: 'completed', finishedAt: 3 } }))
  assert.equal(next.agentRuntimeSnapshots[key()].session.turn.status, 'completed')
  assert.equal(next.agentRuntimeLastSeq[key()], 3)
})

test('会话元信息广播：更新列表与已有快照的 session', () => {
  const base = { ...emptyState(), agentRuntimeSnapshots: { [key()]: snapshot } }
  const patch = reduceAgentRuntimeBroadcast(base, { kind: 'session-meta', meta: meta({ title: '改名' }) })
  assert.equal(patch.agentRuntimeSessions[0].title, '改名')
  assert.equal(patch.agentRuntimeSnapshots[key()].session.title, '改名')
})

test('认证广播：按 agentId 更新会话与快照的认证维度，不覆盖连接状态', () => {
  const base = { ...emptyState(), agentRuntimeSessions: [meta({ connection: 'ready' })], agentRuntimeSnapshots: { [key()]: snapshot } }
  const patch = reduceAgentRuntimeBroadcast(base, { kind: 'auth', agentId: 'qodercn', result: { ok: false, auth: 'required' } })
  assert.equal(patch.agentRuntimeSessions[0].auth, 'required')
  assert.equal(patch.agentRuntimeSessions[0].connection, 'ready')
  assert.equal(patch.agentRuntimeSnapshots[key()].session.auth, 'required')
})

test('native 信号：压缩进度 / 重连 / 命令规则候选，会话推进后清除重连', () => {
  const base = emptyState()
  const compress = reduceAgentRuntimeBroadcast(base, { kind: 'native-signal', signal: { kind: 'compress-progress', projectId: 'p', threadId: 't', content: '摘要' } })
  assert.equal(compress.agentRuntimeCompressProgress.content, '摘要')

  const retry = reduceAgentRuntimeBroadcast(base, { kind: 'native-signal', signal: { kind: 'retry', projectId: 'p', threadId: 't', runId: 'r', attempt: 1, maxRetries: 3, delayMs: 2_000, errorCode: 'network' } })
  assert.equal(retry.agentRuntimeRetryByThread['p:t'].attempt, 1)
  assert.ok(retry.agentRuntimeRetryByThread['p:t'].until > 0)

  const signal = { kind: 'command-rules-suggested', projectId: 'p', runId: 'r', item: { command: 'rm', pattern: 'rm', cwd: '' } }
  const suggestion = reduceAgentRuntimeBroadcast(base, { kind: 'native-signal', signal })
  assert.equal(suggestion.agentRuntimeCommandSuggestions.r.length, 1)
  assert.deepEqual(reduceAgentRuntimeBroadcast({ ...base, ...suggestion }, { kind: 'native-signal', signal }), {})

  const nativeMeta = meta({ ref: { agentId: 'native', connectionId: 'c', projectId: 'p', sessionId: 't' }, turn: { status: 'running', startedAt: 1, operationId: 'r', delivery: 'sent' } })
  const cleared = reduceAgentRuntimeBroadcast({ ...base, ...retry }, { kind: 'session-meta', meta: nativeMeta })
  assert.equal('p:t' in cleared.agentRuntimeRetryByThread, false)
})

test('upsertSessionMeta：同 ref 替换、不同 ref 前置插入', () => {
  const other = meta({ ref: { ...ref, sessionId: 'sess-2' }, title: '第二个' })
  const list = upsertSessionMeta([meta()], other)
  assert.equal(list.length, 2)
  assert.equal(list[0].title, '第二个')
  const replaced = upsertSessionMeta(list, meta({ title: '第一个改名' }))
  assert.equal(replaced.length, 2)
  assert.equal(replaced.find((item) => item.ref.sessionId === 'sess-1').title, '第一个改名')
})

function key() {
  return 'qodercn\u0000conn-1\u0000proj-1\u0000sess-1'
}

function event(seq, payload) {
  return { kind: 'event', sessionRef: ref, event: payload, seq, eventId: `e-${seq}`, receivedAt: 10 }
}

test('upsertSessionMeta: 同一会话换了 connectionId 时按 thread 收敛，不留两条', () => {
  const stale = meta({ ref: { ...ref, connectionId: 'conn-old' } })
  const live = meta({ ref: { ...ref, connectionId: 'conn-new' }, updatedAt: 2 })
  const next = upsertSessionMeta([stale], live)
  assert.equal(next.length, 1)
  assert.equal(next[0].ref.connectionId, 'conn-new')
})
