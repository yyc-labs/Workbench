import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')
const { sessionStoragePath } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

async function withStore(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-events-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function eventFile(root) {
  return join(root, sessionStoragePath(ref), 'events.jsonl')
}

test('append: 先落盘再发布，seq 连续', async () => {
  await withStore(async (root) => {
    const bus = new AgentEventBus()
    const published = []
    bus.subscribeAll((envelope) => published.push(envelope))
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0, now: () => 10 })
    const first = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'a' } })
    const second = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'b' } })
    assert.equal(first.seq, 1)
    assert.equal(second.seq, 2)
    assert.equal(published.length, 2)
    assert.equal(published[1].event.mode, 'b')

    const read = await store.read(ref)
    assert.deepEqual(
      read.events.map((event) => event.seq),
      [1, 2],
    )
    assert.equal(read.truncatedTail, false)
    await store.close()
  })
})

test('append: eventId / protocolEventId 重复提交返回首次事件，不重复落盘', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const first = await store.append({ sessionRef: ref, source: 'acp', eventType: 'usage', payload: { type: 'usage' }, eventId: 'e-1', protocolEventId: 'p-1' })
    const duplicateId = await store.append({ sessionRef: ref, source: 'acp', eventType: 'usage', payload: { type: 'usage' }, eventId: 'e-1' })
    const duplicateProtocol = await store.append({ sessionRef: ref, source: 'acp', eventType: 'usage', payload: { type: 'usage' }, protocolEventId: 'p-1' })
    assert.equal(duplicateId.seq, first.seq)
    assert.equal(duplicateProtocol.seq, first.seq)
    const read = await store.read(ref)
    assert.equal(read.events.length, 1)
    await store.close()
  })
})

test('并发 append: seq 不重复且顺序稳定', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const events = await Promise.all(Array.from({ length: 5 }, (_, index) => store.append({ sessionRef: ref, source: 'native', eventType: 'message', payload: { index } })))
    assert.deepEqual(
      events.map((event) => event.seq),
      [1, 2, 3, 4, 5],
    )
    await store.close()
  })
})

test('崩溃恢复: 丢弃半行尾记录并截断，后续 seq 继续', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'a' } })
    await store.close()

    const path = eventFile(root)
    const original = await readFile(path, 'utf8')
    await writeFile(path, `${original}{"half":"line"`, 'utf8')

    const diagnostics = []
    const recovered = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, onTruncatedTail: (_ref, info) => diagnostics.push(info) })
    const read = await recovered.read(ref)
    assert.equal(read.events.length, 1)
    assert.equal(read.truncatedTail, true)
    assert.equal(diagnostics.length, 1)
    assert.ok(diagnostics[0].droppedBytes > 0)

    const next = await recovered.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'b' } })
    assert.equal(next.seq, 2)
    await recovered.close()

    const content = await readFile(path, 'utf8')
    assert.ok(content.endsWith('\n'))
    assert.equal(content.split('\n').filter(Boolean).length, 2)
  })
})

test('compact: 写快照、清空事件日志，seq 保持单调', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'a' } })
    await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'b' } })
    await store.compact(ref, { messages: 1 })
    const read = await store.read(ref)
    assert.deepEqual(read.events, [])
    assert.deepEqual(read.snapshot, { messages: 1 })
    assert.equal(read.snapshotSeq, 2)

    const next = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'c' } })
    assert.equal(next.seq, 3)
    await store.close()
  })
})

test('stats: 统计事件数与字节数', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'a' } })
    const stats = await store.stats(ref)
    assert.equal(stats.events, 1)
    assert.equal(stats.seq, 1)
    assert.ok(stats.bytes > 0)
    await store.close()
  })
})
