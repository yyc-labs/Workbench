import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { SessionEventStore, MAX_EVENT_BYTES } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')
const { sessionStoragePath } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')

const FOUR_MIB = 4 * 1024 * 1024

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

test('flush 在途时追加: 新事件不会被当成重复事件丢弃', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 200 })
    const firstPromise = store.append({ sessionRef: ref, source: 'acp', eventType: 'message', payload: { index: 1 } })
    // flushSession 同步启动落盘并在 open 处让出事件循环；此时 pending 仍处于在途状态。
    const flushPromise = store.flushSession(ref)
    const secondPromise = store.append({ sessionRef: ref, source: 'acp', eventType: 'message', payload: { index: 2 } })
    const [first, second] = await Promise.all([firstPromise, secondPromise, flushPromise])
    assert.equal(first.seq, 1)
    assert.equal(second.seq, 2)
    assert.notEqual(second.eventId, first.eventId)
    const read = await store.read(ref)
    assert.deepEqual(
      read.events.map((event) => event.seq),
      [1, 2],
    )
    assert.equal(read.events[1].payload.index, 2)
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

test('内存上限：超过 maxEvents 自动压缩，释放内存事件并保留快照', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, maxEvents: 3 })
    for (let index = 0; index < 4; index += 1) {
      await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: `m${index}` } })
    }
    const stats = await store.stats(ref)
    assert.equal(stats.events, 0, '超限后内存事件应被清空')
    assert.equal(stats.seq, 4, 'seq 必须保持单调，不能被压缩重置')

    const read = await store.read(ref)
    assert.equal(read.events.length, 0)
    assert.equal(read.snapshot?.session?.mode, 'm3', '快照应含压缩前的全部事件')

    // 压缩后续写：seq 接续，重开进程能从快照恢复正文。
    const next = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'after' } })
    assert.equal(next.seq, 5)
    await store.close()

    const reopened = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, maxEvents: 3 })
    const recovered = await reopened.read(ref)
    assert.equal(recovered.snapshot?.session?.mode, 'm3')
    assert.equal(recovered.events.length, 1)
    assert.equal(recovered.events[0].payload.mode, 'after')
    await reopened.close()
  })
})

test('内存上限：超过 maxBytes 自动压缩', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, maxBytes: 1024 })
    const payload = { type: 'message-block', messageId: 'm', blockId: 'b', op: 'append', block: { blockId: 'b', kind: 'text', text: 'x'.repeat(400), status: 'streaming' } }
    for (let index = 0; index < 4; index += 1) {
      await store.append({ sessionRef: ref, source: 'acp', eventType: 'message-block', payload })
    }
    const stats = await store.stats(ref)
    assert.ok(stats.events < 4, '字节数超限后应发生过压缩，内存事件显著减少')
    assert.equal(stats.seq, 4)
    const read = await store.read(ref)
    assert.ok(read.snapshot, '压缩后应保留快照')
    await store.close()
  })
})

test('自动压缩：并发 append 不丢事件，seq 连续', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, maxEvents: 2 })
    const appends = Array.from({ length: 8 }, (_, index) => store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: `c${index}` } }))
    const events = await Promise.all(appends)
    assert.deepEqual(
      events.map((event) => event.seq),
      [1, 2, 3, 4, 5, 6, 7, 8],
    )
    await store.close()

    const reopened = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, maxEvents: 2 })
    const read = await reopened.read(ref)
    assert.equal(read.snapshot?.session?.mode, 'c7', '并发事件应全部进入快照，不丢最后一条')
    await reopened.close()
  })
})

test('隐私: 带 authorization 的事件落盘后为 [redacted]，发布帧同样脱敏', async () => {
  await withStore(async (root) => {
    const bus = new AgentEventBus()
    const published = []
    bus.subscribeAll((envelope) => published.push(envelope))
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
    const event = await store.append({
      sessionRef: ref,
      source: 'acp',
      eventType: 'tool-call',
      payload: { type: 'tool-call', authorization: 'Bearer top-secret', nested: { apiKey: 'sk-live-7' }, text: 'ok' },
    })
    await store.close()

    assert.equal(event.redacted, true)
    assert.deepEqual(event.payload, { type: 'tool-call', authorization: '[redacted]', nested: { apiKey: '[redacted]' }, text: 'ok' })
    assert.equal(published[0].event.authorization, '[redacted]')

    const file = await readFile(eventFile(root), 'utf8')
    assert.ok(!file.includes('top-secret'))
    assert.ok(!file.includes('sk-live-7'))
    assert.ok(file.includes('[redacted]'))
  })
})

test('上限: 5MiB 文本事件被截断并标注，单条序列化不超过 4MiB', async () => {
  assert.equal(MAX_EVENT_BYTES, FOUR_MIB)
  await withStore(async (root) => {
    const bus = new AgentEventBus()
    const published = []
    bus.subscribeAll((envelope) => published.push(envelope))
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
    const payload = { type: 'terminal-output', terminalId: 'term-1', data: 'x'.repeat(5 * 1024 * 1024) }
    const event = await store.append({ sessionRef: ref, source: 'acp', eventType: 'terminal-output', payload })
    const followUp = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'b' } })
    await store.close()

    assert.equal(event.truncated, true)
    assert.equal(event.payload.truncated, true)
    assert.equal(event.payload.type, 'terminal-output')
    assert.equal(event.payload.terminalId, 'term-1')
    assert.match(event.payload.data, /…\[truncated \d+ bytes\]$/)
    assert.ok(Buffer.byteLength(JSON.stringify(event)) <= FOUR_MIB)

    // 正常事件不受影响，seq 连续
    assert.equal(followUp.seq, 2)
    assert.equal(followUp.truncated, undefined)
    assert.deepEqual(followUp.payload, { type: 'mode', mode: 'b' })

    // 广播复用同一份截断事件
    assert.equal(published.length, 2)
    assert.equal(published[0].event.truncated, true)
    assert.ok(Buffer.byteLength(JSON.stringify(published[0])) <= FOUR_MIB)

    // 落盘单行同样不超限，且可回放 / 归约
    const content = await readFile(eventFile(root), 'utf8')
    const lines = content.split('\n').filter(Boolean)
    assert.equal(lines.length, 2)
    for (const line of lines) assert.ok(Buffer.byteLength(line) <= FOUR_MIB)

    const replayed = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const read = await replayed.read(ref)
    assert.deepEqual(
      read.events.map((item) => item.seq),
      [1, 2],
    )
    assert.equal(read.truncatedTail, false)
    assert.deepEqual(read.events[0].payload, event.payload)
    assert.equal(read.events[0].truncated, true)
    assert.match(read.events[0].payload.data, /…\[truncated \d+ bytes\]$/)
    await replayed.close()
  })
})

test('上限: 纯字符串 payload 截断后仍可直接读取', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const event = await store.append({ sessionRef: ref, source: 'native', eventType: 'stdout', payload: 'y'.repeat(5 * 1024 * 1024) })
    await store.close()

    assert.equal(event.truncated, true)
    assert.equal(typeof event.payload, 'string')
    assert.match(event.payload, /…\[truncated \d+ bytes\]$/)
    assert.ok(Buffer.byteLength(JSON.stringify(event)) <= FOUR_MIB)

    const replayed = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const read = await replayed.read(ref)
    assert.equal(read.events.length, 1)
    assert.equal(read.events[0].payload, event.payload)
    await replayed.close()
  })
})

test('健壮性: 循环引用 payload 入库不抛错，落盘可正常回放', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const payload = { type: 'tool-call' }
    payload.self = payload
    const event = await store.append({ sessionRef: ref, source: 'acp', eventType: 'tool-call', payload })
    await store.close()

    assert.equal(event.truncated, undefined)
    assert.equal(event.payload.self, '[circular]')
    const read = await store.read(ref)
    assert.equal(read.events.length, 1)
    assert.equal(read.events[0].payload.self, '[circular]')
  })
})

test('正常事件: payload 原样落盘，不写脱敏 / 截断标记', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const payload = { type: 'mode', mode: 'a', meta: { nested: [1, 2, 3], label: 'hello world' } }
    const event = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload })
    await store.close()

    assert.equal(event.redacted, undefined)
    assert.equal(event.truncated, undefined)
    assert.deepEqual(event.payload, payload)

    const raw = JSON.parse((await readFile(eventFile(root), 'utf8')).split('\n').filter(Boolean)[0])
    assert.deepEqual(raw.payload, payload)
    assert.equal('redacted' in raw, false)
    assert.equal('truncated' in raw, false)
  })
})

test('releaseIdle: 空闲会话压缩落盘并释放内存状态，再次读取从磁盘恢复', async () => {
  await withStore(async (root) => {
    let now = 1000
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0, now: () => now })
    await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'a' } })
    await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'b' } })
    await new Promise((resolve) => setTimeout(resolve, 5))

    assert.equal(await store.releaseIdle(ref, 500), false)
    now += 600
    assert.equal(await store.releaseIdle(ref, 500), true)

    const read = await store.read(ref)
    assert.deepEqual(read.events, [])
    assert.notEqual(read.snapshot, null)
    assert.equal(read.snapshotSeq, 2)

    const next = await store.append({ sessionRef: ref, source: 'acp', eventType: 'mode', payload: { type: 'mode', mode: 'c' } })
    assert.equal(next.seq, 3)
    await store.close()
  })
})
