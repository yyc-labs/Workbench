import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { attributionFromHook } = loadTsModule('src/core/electron/main/cli-transcript/cliHookAttribution.ts')

function envelope(overrides = {}) {
  return {
    schemaVersion: 1,
    provider: 'claude-code',
    providerEvent: 'SessionStart',
    canonicalEvent: 'session-start',
    eventId: 'e1',
    receivedAt: Date.now(),
    sessionId: 'sess-1',
    cwd: 'D:\\proj',
    raw: {},
    ...overrides,
  }
}

const mapCwd = (cwd) => (cwd === 'D:\\proj' ? 'proj-a' : undefined)

test('SessionStart → start action（含 projectId/sessionId/cwd）', () => {
  const result = attributionFromHook(envelope(), mapCwd)
  assert.deepEqual(result, { type: 'start', projectId: 'proj-a', sessionId: 'sess-1', cwd: 'D:\\proj' })
})

test('SessionEnd → end action', () => {
  const result = attributionFromHook(envelope({ canonicalEvent: 'session-end', providerEvent: 'SessionEnd' }), mapCwd)
  assert.deepEqual(result, { type: 'end', projectId: 'proj-a', sessionId: 'sess-1' })
})

test('非会话事件返回 null', () => {
  assert.equal(attributionFromHook(envelope({ canonicalEvent: 'pre-tool-use' }), mapCwd), null)
  assert.equal(attributionFromHook(envelope({ canonicalEvent: 'stop' }), mapCwd), null)
})

test('缺 sessionId / cwd 无法映射 → null', () => {
  assert.equal(attributionFromHook(envelope({ sessionId: undefined }), mapCwd), null)
  assert.equal(attributionFromHook(envelope({ cwd: undefined }), mapCwd), null)
  assert.equal(attributionFromHook(envelope({ cwd: 'E:\\unknown' }), mapCwd), null)
})
