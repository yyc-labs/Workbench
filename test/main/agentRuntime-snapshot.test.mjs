import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { shouldCompact, planDiskEviction, DEFAULT_SNAPSHOT_POLICY } = loadTsModule('src/core/electron/main/agent-runtime/events/snapshot.ts')

test('shouldCompact: 条数或字节任一超阈值', () => {
  assert.equal(shouldCompact({ events: 10, bytes: 10 }), false)
  assert.equal(shouldCompact({ events: DEFAULT_SNAPSHOT_POLICY.maxEvents + 1, bytes: 0 }), true)
  assert.equal(shouldCompact({ events: 0, bytes: DEFAULT_SNAPSHOT_POLICY.maxBytes + 1 }), true)
})

test('planDiskEviction: 预算内不回收', () => {
  const entries = [{ sessionRef: { agentId: 'a', connectionId: 'c', projectId: null, sessionId: 's' }, bytes: 10, archived: true, lastUsedAt: 1, active: false }]
  assert.deepEqual(planDiskEviction(entries, { maxEvents: 1, maxBytes: 1, diskBudgetBytes: 100 }), [])
})

test('planDiskEviction: 只回收已归档且非活动会话，按最久未用排序', () => {
  const make = (sessionId, bytes, archived, lastUsedAt, active = false) => ({
    sessionRef: { agentId: 'a', connectionId: 'c', projectId: null, sessionId },
    bytes,
    archived,
    lastUsedAt,
    active,
  })
  const entries = [make('active', 100, true, 1, true), make('recent', 100, true, 30), make('old', 100, true, 10), make('live', 100, false, 5)]
  const evicted = planDiskEviction(entries, { maxEvents: 1, maxBytes: 1, diskBudgetBytes: 250 })
  assert.deepEqual(
    evicted.map((ref) => ref.sessionId),
    ['old', 'recent'],
  )
})
