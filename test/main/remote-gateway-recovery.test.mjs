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
  assert.equal(snapshot.watermarkSeq, bridge.newestSeq())
  assert.deepEqual(snapshot.nextCursor, { projectId: 'p1', threadId: 't2' })
  assert.equal(snapshot.runs.length, 2)
  for (const entry of snapshot.runs) assert.equal(entry.watermarkSeq, bridge.newestSeq())
  const truncated = snapshot.runs.find((entry) => entry.summary.threadId === 't1')
  assert.equal(truncated.messages.length, 40)
  assert.equal(truncated.messagesTruncated, true)
  assert.equal(truncated.journal.length, 20)
  assert.equal(truncated.journalTruncated, true)
})

test('snapshot budget drops oversized messages instead of returning an over-limit frame', async () => {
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
  const entry = snapshot.runs[0]
  assert.ok(entry, 'keeps the run summary even when messages must be dropped')
  assert.ok(entry.messages.length < 40)
  assert.equal(entry.messagesTruncated, true)
  assert.ok(JSON.stringify(entry).length <= 64 * 1024 - 8 * 1024)
})

test('snapshot pagination advances when the frame budget stops mid-thread', async () => {
  const bridge = new GatewayEventBridge({ now: () => 1_000 })
  const runs = []
  const details = new Map()
  for (const threadId of ['t1', 't2']) {
    const threadRuns = [0, 1].map((index) => ({
      id: `${threadId}-run-${index}`,
      threadId,
      projectId: 'p1',
      projectPath: 'D:/projects/p1',
      title: threadId,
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
    }))
    runs.push(...threadRuns)
    details.set(
      threadId,
      threadRuns.map((summary) => ({
        summary,
        messages: [{ id: `${summary.id}-m`, role: 'assistant', content: 'z'.repeat(30_000), createdAt: 1, updatedAt: 1 }],
        changes: [],
        journal: [],
      })),
    )
  }
  const localAgent = {
    listRuns: async () => runs,
    listArchivedThreads: async () => [],
    getThread: async (projectId, threadId) => details.get(threadId) ?? [],
  }
  const seen = []
  let cursor
  for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
    const page = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge }, { projectIds: ['p1'], maxThreads: 2, ...(cursor ? { cursor } : {}) })
    seen.push(...page.runs.map((entry) => entry.summary.threadId))
    if (!page.nextCursor) break
    assert.notDeepEqual(page.nextCursor, cursor, 'cursor must move forward')
    cursor = page.nextCursor
  }
  assert.deepEqual([...new Set(seen)].sort(), ['t1', 't2'])
})

test('snapshot pagination walks every thread exactly once and ends with nextCursor=null', async () => {
  const bridge = new GatewayEventBridge({ now: () => 1_000 })
  const runs = []
  const details = new Map()
  for (let index = 0; index < 5; index += 1) {
    const threadId = `t${index}`
    const summary = {
      id: `run-${index}`,
      threadId,
      projectId: 'p1',
      projectPath: 'D:/projects/p1',
      title: `Thread ${index}`,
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
    }
    runs.push(summary)
    details.set(threadId, [{ summary, messages: [{ id: `m${index}`, role: 'assistant', content: 'ok', createdAt: index, updatedAt: index }], changes: [], journal: [] }])
  }
  const localAgent = {
    listRuns: async () => runs,
    listArchivedThreads: async () => [],
    getThread: async (projectId, threadId) => details.get(threadId) ?? [],
  }
  const seen = []
  let cursor
  let pages = 0
  while (pages < 10) {
    const page = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge }, { projectIds: ['p1'], maxThreads: 2, perThreadLimit: 10, ...(cursor ? { cursor } : {}) })
    pages += 1
    for (const entry of page.runs) seen.push(entry.summary.threadId)
    if (!page.nextCursor) {
      assert.equal(page.complete, true)
      break
    }
    cursor = page.nextCursor
  }
  assert.deepEqual(seen.sort(), ['t0', 't1', 't2', 't3', 't4'])
  assert.equal(pages, 3)
})

test('snapshot since only includes threads updated at or after the cutoff and pages within that set', async () => {
  const bridge = new GatewayEventBridge({ now: () => 1_000 })
  const endedAtByThread = { t1: 1_000, t2: 2_000, t3: 3_000, t4: 4_000 }
  const runs = []
  const details = new Map()
  for (const [threadId, endedAt] of Object.entries(endedAtByThread)) {
    const summary = {
      id: `${threadId}-run`,
      threadId,
      projectId: 'p1',
      projectPath: 'D:/projects/p1',
      title: threadId,
      modelId: 'model',
      modelName: 'Model',
      model: 'provider/model',
      status: 'success',
      step: 1,
      startedAt: endedAt - 100,
      endedAt,
      changeCount: 0,
      error: null,
      contextTokens: null,
    }
    runs.push(summary)
    details.set(threadId, [{ summary, messages: [{ id: `${threadId}-m`, role: 'assistant', content: 'ok', createdAt: 1, updatedAt: 1 }], changes: [], journal: [] }])
  }
  const localAgent = {
    listRuns: async () => runs,
    listArchivedThreads: async () => [],
    getThread: async (projectId, threadId) => details.get(threadId) ?? [],
  }

  const page = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge }, { projectIds: ['p1'], since: 3_000 })
  assert.deepEqual(
    page.runs.map((entry) => entry.summary.threadId),
    ['t4', 't3'],
  )
  assert.equal(page.complete, true)
  assert.equal(page.nextCursor, null)

  const firstPage = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge }, { projectIds: ['p1'], since: 3_000, maxThreads: 1 })
  assert.deepEqual(
    firstPage.runs.map((entry) => entry.summary.threadId),
    ['t4'],
  )
  assert.equal(firstPage.complete, false)
  assert.deepEqual(firstPage.nextCursor, { projectId: 'p1', threadId: 't4' })

  const secondPage = await buildAgentSnapshot({ localAgent, config: { projects: [] }, bridge }, { projectIds: ['p1'], since: 3_000, maxThreads: 1, cursor: firstPage.nextCursor })
  assert.deepEqual(
    secondPage.runs.map((entry) => entry.summary.threadId),
    ['t3'],
  )
  assert.equal(secondPage.complete, true)
  assert.equal(secondPage.nextCursor, null)
})
