import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { deriveSessionBadges, deriveComposerMode, derivePrimaryAction, deriveQueuedTurnActions, isSessionModeConfig, visibleConfigOptions } = loadTsModule('src/core/shared/agentRuntime/runtimeUi.ts')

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

const meta = (overrides = {}) => ({
  ref: { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' },
  title: '会话',
  state: 'active',
  connection: 'ready',
  auth: 'unknown',
  turn: { status: 'idle' },
  capabilities: capabilities(),
  createdAt: 1,
  updatedAt: 1,
  children: [],
  ...overrides,
})

const snapshot = (overrides = {}) => ({
  session: meta(overrides.session),
  authority: 'agent',
  replay: 'live',
  messages: [],
  children: [],
  pendingPermissions: [],
  queue: [],
})

test('徽标：四维状态分别派生，只读与会话状态互不覆盖', () => {
  assert.deepEqual(deriveSessionBadges(null), [])
  assert.deepEqual(
    deriveSessionBadges(meta({ turn: { status: 'running' } })).map((badge) => badge.kind),
    ['running'],
  )
  assert.deepEqual(
    deriveSessionBadges(meta({ state: 'archived', auth: 'required', connection: 'disconnected', turn: { status: 'failed' }, capabilities: capabilities({ actions: { send: false, steer: false, cancel: false, rename: false } }) })).map((badge) => badge.kind),
    ['archived', 'readonly', 'disconnected', 'auth-required', 'failed'],
  )
  assert.deepEqual(
    deriveSessionBadges(meta({ turn: { status: 'queued', queuePosition: 1, operationId: 'op' } })).map((badge) => badge.kind),
    ['queued'],
  )
  assert.deepEqual(
    deriveSessionBadges(meta({ turn: { status: 'waiting-approval', requestId: 'r', operationId: 'op' } })).map((badge) => badge.kind),
    ['waiting-approval'],
  )
})

test('输入区分流：只读 / 空闲发送 / 运行中插话或排队', () => {
  assert.equal(deriveComposerMode(null), 'hidden')
  assert.equal(deriveComposerMode(snapshot({ session: { capabilities: capabilities({ actions: { send: false, steer: false, cancel: false, rename: false } }) } })), 'readonly')
  assert.equal(deriveComposerMode(snapshot({ session: { turn: { status: 'idle' } } })), 'send')
  assert.equal(deriveComposerMode(snapshot({ session: { turn: { status: 'running', startedAt: 1, operationId: 'op', delivery: 'sent' }, capabilities: capabilities({ actions: { send: true, steer: true, cancel: true, rename: false } }) } })), 'steer')
  assert.equal(deriveComposerMode(snapshot({ session: { turn: { status: 'running', startedAt: 1, operationId: 'op', delivery: 'sent' } } })), 'queue')
  assert.equal(deriveComposerMode(snapshot({ session: { turn: { status: 'queued', queuePosition: 1, operationId: 'op' } } })), 'queue')
})

test('唯一主操作：运行中空输入是停止，有输入是发送', () => {
  assert.equal(derivePrimaryAction('send', false, 'idle'), 'send')
  assert.equal(derivePrimaryAction('steer', false, 'running'), 'stop')
  assert.equal(derivePrimaryAction('steer', true, 'running'), 'send')
  assert.equal(derivePrimaryAction('queue', false, 'running'), 'stop')
  assert.equal(derivePrimaryAction('readonly', true, 'idle'), 'none')
  assert.equal(derivePrimaryAction('hidden', true, 'idle'), 'none')
})

test('队列三态动作：queued 撤回、sending 停止、delivery-unknown 重发或丢弃', () => {
  assert.deepEqual(deriveQueuedTurnActions('queued'), ['withdraw'])
  assert.deepEqual(deriveQueuedTurnActions('sending'), ['cancel'])
  assert.deepEqual(deriveQueuedTurnActions('delivery-unknown'), ['resend', 'discard'])
})

test('配置项去重：已有模式清单时剔除重复的 Permission Mode', () => {
  const options = [
    { id: 'mode', name: 'Permission Mode', type: 'select' },
    { id: 'model', name: 'Model', type: 'select' },
    { id: 'effort', name: 'Reasoning Effort', type: 'select' },
  ]
  assert.equal(isSessionModeConfig(options[0]), true)
  assert.equal(isSessionModeConfig({ id: 'agent_mode', name: 'Agent' }), true)
  assert.equal(isSessionModeConfig(options[1]), false)
  assert.deepEqual(
    visibleConfigOptions(options, true).map((option) => option.id),
    ['model', 'effort'],
  )
  // 没有 modes 清单时保留配置里的模式项，作为唯一入口。
  assert.deepEqual(
    visibleConfigOptions(options, false).map((option) => option.id),
    ['mode', 'model', 'effort'],
  )
})
