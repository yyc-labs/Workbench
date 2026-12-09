import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { EventRingBuffer } = loadTsModule('src/core/electron/main/remote-gateway/protocol/buffer.ts')
const { GatewayEventBridge } = loadTsModule('src/core/electron/main/remote-gateway/protocol/event-bridge.ts')
const { buildAgentSnapshot } = loadTsModule('src/core/electron/main/remote-gateway/snapshot.ts')

test('replay buffer returns events after the cursor, reports misses and prunes by age', () => {
  const clock = { value: 1_000 }
  const buffer = new EventRingBuffer({ maxEntries: 3, maxAgeMs: 10_000, now: () => clock.value })
  for (let seq = 1; seq <= 5; seq += 1) buffer.push({ seq, ts: clock.value, event: `e${seq}`, data: {}, scope: null })

  // 前两条已被挤出：游标落在缺口之前必须转快照重同步。
  assert.equal(buffer.replayAfter(0), null)
  assert.deepEqual(
    buffer.replayAfter(2)?.map((entry) => entry.seq),
    [3, 4, 5],
  )
  assert.deepEqual(
    buffer.replayAfter(4)?.map((entry) => entry.seq),
    [5],
  )
  assert.deepEqual(buffer.replayAfter(5), [])

  clock.value += 10_001
  // 缓冲被时间窗清空后，非零游标无法续接，必须转快照。
  assert.equal(buffer.replayAfter(5), null)
  assert.equal(buffer.newestSeq(), 0)
})

test('snapshot watermark matches the event stream and partial snapshots are explicit', async () => {
  const clock = { value: 5_000 }
  const bridge = new GatewayEventBridge({ now: () => clock.value })
  for (let index = 0; index < 3; index += 1) bridge.publish('agent.status', { index }, 'agent:read')

  const runs = new Map()
  const details = new Map()
  const localAgent = {
    listRuns: async () => [...runs.values()],
    listArchivedThreads: async () => [],
    getThread: async (projectId, threadId) => details.get(`${projectId}:${threadId}`) ?? [],
  }

  const makeRun = (projectId, threadId, index) => ({
    id: `${threadId}-run-${index}`,
    threadId,
    projectId,
    projectPath: `D:/projects/${projectId}`,
    title: `Thread ${threadId}`,
    modelId: 'model',
    modelName: 'Model',
    model: 'provider/model',
    status: 'success',
    step: 1,
    startedAt: 1_000 + index,
    endedAt: 2_000 + index,
    changeCount: 0,
    error: null,
    contextTokens: null,
  })

  for (const threadId of ['t1', 't2', 't3']) {
    const summary = makeRun('p1', threadId, 0)
    runs.set(summary.id, summary)
    details.set(`p1:${threadId}`, [
      {
        summary,
        messages: Array.from({ length: threadId === 't1' ? 45 : 2 }, (_, index) => ({ id: `${threadId}-m${index}`, role: 'assistant', content: 'x', createdAt: index, updatedAt: index })),
        changes: [],
        journal: Array.from({ length: threadId === 't1' ? 25 : 2 }, (_, index) => ({ seq: index + 1, ts: 1_000 + index, type: 'tool.result' })),
      },
    ])
  }

  const snapshot = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge, now: () => clock.value }, { projectIds: ['p1'], maxThreads: 2 })
  assert.equal(snapshot.streamId, bridge.streamId)
  assert.deepEqual(snapshot.scope, { projectIds: ['p1'] })
  assert.equal(snapshot.complete, false)
  assert.equal(snapshot.runs.length, 2)
  for (const entry of snapshot.runs) assert.equal(entry.watermarkSeq, bridge.newestSeq())
  const truncated = snapshot.runs.find((entry) => entry.summary.threadId === 't1')
  assert.equal(truncated.messages.length, 40)
  assert.equal(truncated.messagesTruncated, true)
  assert.equal(truncated.journal.length, 20)
  assert.equal(truncated.journalTruncated, true)
})

test('snapshot budget drops oversized runs instead of returning an over-limit frame', async () => {
  const bridge = new GatewayEventBridge({ now: () => 1_000 })
  const summary = {
    id: 'run-1',
    threadId: 'thread-1',
    projectId: 'p1',
    projectPath: 'D:/projects/p1',
    title: 'Thread',
    modelId: 'model',
    modelName: 'Model',
    model: 'provider/model',
    status: 'success',
    step: 1,
    startedAt: 1_000,
    endedAt: 2_000,
    changeCount: 0,
    error: null,
    contextTokens: null,
  }
  const localAgent = {
    listRuns: async () => [summary],
    listArchivedThreads: async () => [],
    getThread: async () => [
      {
        summary,
        messages: Array.from({ length: 40 }, (_, index) => ({ id: `m${index}`, role: 'assistant', content: 'y'.repeat(4_000), createdAt: index, updatedAt: index })),
        changes: [],
        journal: [],
      },
    ],
  }
  const snapshot = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge }, { projectIds: ['p1'] })
  assert.equal(snapshot.complete, false)
  assert.equal(snapshot.runs.length, 0)
})
