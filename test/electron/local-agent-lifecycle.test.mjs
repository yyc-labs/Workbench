import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { mapLocalAgentLifecycleEvent } = loadTsModule('src/core/electron/main/hooks/local-agent-lifecycle.ts')
const { AgentHookGateway } = loadTsModule('src/core/electron/main/hooks/agent-hook-gateway.ts')
const { DesktopNotifier } = loadTsModule('src/core/electron/main/hooks/desktop-notifier.ts')

test('maps ask-user approval to question canonical event', () => {
  const spec = mapLocalAgentLifecycleEvent({
    kind: 'ask-user',
    projectId: 'p1',
    projectPath: 'D:\\repo\\demo',
    approval: {
      id: 'a1',
      source: 'local-agent',
      kind: 'question',
      command: '选 A 还是 B',
      cwd: '.',
      timeoutSec: 0,
      createdAt: 1,
      context: { projectId: 'p1', runId: 'r1', threadId: 't1' },
      questions: [{ question: '选 A 还是 B', options: ['A', 'B'] }],
    },
  })
  assert.equal(spec.providerEvent, 'AskUser')
  assert.equal(spec.canonicalEvent, 'question')
  assert.equal(spec.toolName, 'ask_user')
  assert.equal(spec.sessionId, 't1')
  assert.equal(spec.turnId, 'r1')
  assert.equal(spec.cwd, 'D:\\repo\\demo')
  assert.deepEqual(spec.raw.questions, [{ question: '选 A 还是 B', options: ['A', 'B'] }])
})

test('maps command approval to permission-request with danger mode', () => {
  const spec = mapLocalAgentLifecycleEvent({
    kind: 'approval',
    projectId: 'p1',
    projectPath: '/repo',
    approval: {
      id: 'a2',
      source: 'local-agent',
      kind: 'command',
      command: 'rm -rf out',
      cwd: '/repo',
      timeoutSec: 60,
      createdAt: 2,
      context: { projectId: 'p1', runId: 'r2' },
      danger: true,
    },
  })
  assert.equal(spec.canonicalEvent, 'permission-request')
  assert.equal(spec.toolName, 'command')
  assert.equal(spec.permissionMode, 'danger')
  assert.equal(spec.turnId, 'r2')
  assert.equal(spec.sessionId, undefined)
})

test('maps run terminal statuses', () => {
  const success = mapLocalAgentLifecycleEvent({ kind: 'run-finished', projectId: 'p1', projectPath: '/repo', runId: 'r1', threadId: 't1', status: 'success' })
  assert.equal(success.canonicalEvent, 'stop')
  assert.equal(success.providerEvent, 'Stop')
  const failed = mapLocalAgentLifecycleEvent({ kind: 'run-finished', projectId: 'p1', projectPath: '/repo', runId: 'r1', status: 'failed', error: 'boom' })
  assert.equal(failed.canonicalEvent, 'stop-failure')
  assert.equal(failed.raw.error, 'boom')
  const cancelled = mapLocalAgentLifecycleEvent({ kind: 'run-finished', projectId: 'p1', projectPath: '/repo', runId: 'r1', status: 'cancelled' })
  assert.equal(cancelled.canonicalEvent, 'session-end')
  const running = mapLocalAgentLifecycleEvent({ kind: 'run-finished', projectId: 'p1', projectPath: '/repo', runId: 'r1', status: 'running' })
  assert.equal(running, null)
})

test('gateway emitLocalEvent pushes envelope and respects localAgent.enabled gate', () => {
  const events = []
  let config = { localAgent: { enabled: true } }
  const gateway = new AgentHookGateway({
    getConfig: () => config,
    onEvent: (event) => events.push(event),
  })
  gateway.emitLocalEvent({ providerEvent: 'Stop', canonicalEvent: 'stop', turnId: 'r1', cwd: '/repo', raw: { status: 'success' } })
  assert.equal(events.length, 1)
  assert.equal(events[0].provider, 'local-agent')
  assert.equal(events[0].canonicalEvent, 'stop')
  assert.ok(events[0].eventId)
  const first = gateway.getRecentEvents()[0]
  assert.equal(first.provider, 'local-agent')

  config = { localAgent: { enabled: false } }
  gateway.emitLocalEvent({ providerEvent: 'Stop', canonicalEvent: 'stop', raw: {} })
  assert.equal(events.length, 1)

  config = {}
  gateway.emitLocalEvent({ providerEvent: 'AskUser', canonicalEvent: 'question', raw: {} })
  assert.equal(events.length, 2)
  assert.equal(events[1].canonicalEvent, 'question')
})

function createEnvelope(overrides) {
  return {
    schemaVersion: 1,
    provider: 'local-agent',
    providerEvent: 'Stop',
    canonicalEvent: 'stop',
    eventId: `evt-${overrides.canonicalEvent}`,
    receivedAt: Date.now(),
    raw: {},
    ...overrides,
  }
}

function createNotifierClient(desktopConfig) {
  const shown = []
  const notifier = new DesktopNotifier({
    getConfig: () => ({ desktop: desktopConfig }),
    getLocale: () => 'zh-CN',
    showNotification: (payload) => shown.push(payload),
  })
  return { notifier, shown }
}

test('desktop notifier defaults to question + permission-request only', () => {
  const { notifier, shown } = createNotifierClient({ enabled: true })
  notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'question', providerEvent: 'AskUser', cwd: '/repo/demo', raw: { projectId: 'p1', questions: [{ question: '选 A 还是 B', options: ['A', 'B'] }] }, sessionId: 't1' }))
  notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'permission-request', providerEvent: 'PermissionRequest', cwd: '/repo/demo', raw: { projectId: 'p1', kind: 'command', command: 'git push' } }))
  notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'stop', cwd: '/repo/demo', raw: { projectId: 'p1' } }))
  assert.equal(shown.length, 2)
  assert.ok(shown[0].body.includes('选 A 还是 B'))
  assert.deepEqual(shown[0].target, { projectId: 'p1', threadId: 't1' })
  assert.ok(shown[1].body.includes('git push'))
})

test('desktop notifier honors notifyOn for completion events and file-write wording', () => {
  const completionOnly = createNotifierClient({ enabled: true, notifyOn: ['stop'] })
  completionOnly.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'stop', cwd: '/home/u/mini-app', raw: { projectId: 'p1' } }))
  completionOnly.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'permission-request', eventId: 'evt-perm', cwd: '/home/u/mini-app', raw: { projectId: 'p1', kind: 'command', command: 'git push' } }))
  assert.equal(completionOnly.shown.length, 1, 'only checked events notify')

  const client = createNotifierClient({ enabled: true, notifyOn: ['stop', 'stop-failure', 'question', 'permission-request'] })
  client.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'stop', eventId: 'evt-stop', cwd: '/home/u/mini-app', raw: { projectId: 'p1' } }))
  client.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'stop-failure', eventId: 'evt-fail', cwd: '/home/u/mini-app', raw: { projectId: 'p1', error: 'boom' } }))
  client.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'permission-request', eventId: 'evt-file', cwd: '/home/u/mini-app', raw: { projectId: 'p1', kind: 'file-write', command: '/etc/hosts' } }))
  client.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'stop', eventId: 'evt-stop', cwd: '/home/u/mini-app', raw: {} }))
  assert.equal(client.shown.length, 3, 'duplicate eventId is deduped')
  assert.ok(client.shown[0].body.includes('mini-app'))
  assert.ok(client.shown[1].body.includes('boom'))
  assert.equal(client.shown[2].title, '需要确认文件写入')
})

test('desktop notifier respects disabled channel and unsupported canonical events', () => {
  const disabled = createNotifierClient({ enabled: false })
  disabled.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'question', raw: { questions: [] } }))
  assert.equal(disabled.shown.length, 0)

  const enabled = createNotifierClient({ enabled: true, notifyOn: ['stop', 'stop-failure', 'session-end', 'permission-request', 'question'] })
  enabled.notifier.notifyIfNeeded(createEnvelope({ canonicalEvent: 'unknown', eventId: 'evt-unknown' }))
  assert.equal(enabled.shown.length, 0)
})
