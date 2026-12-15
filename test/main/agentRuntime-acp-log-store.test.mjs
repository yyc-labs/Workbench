import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AcpLogStore, redactAcpLogPayload, MAX_LOG_STRING } = loadTsModule('src/core/electron/main/agent-runtime/debug/acp-log-store.ts')
const { AcpLogFileWriter } = loadTsModule('src/core/electron/main/agent-runtime/debug/acp-log-file.ts')

test('redactAcpLogPayload: 秘密字段与文件正文脱敏', () => {
  const result = redactAcpLogPayload(
    {
      authorization: 'Bearer secret',
      nested: { apiKey: 'sk-1', token: 't' },
      params: { content: 'file body', path: 'a.ts' },
    },
    'fs/read_text_file',
  )
  assert.equal(result.redacted, true)
  assert.deepEqual(result.value, {
    authorization: '[redacted]',
    nested: { apiKey: '[redacted]', token: '[redacted]' },
    params: { content: '[redacted file content: 9 chars]', path: 'a.ts' },
  })
})

test('redactAcpLogPayload: 普通消息正文与超长字符串', () => {
  const normal = redactAcpLogPayload({ content: 'hello' }, 'session/update')
  assert.equal(normal.redacted, false)
  assert.equal(normal.value.content, 'hello')

  const long = redactAcpLogPayload({ text: 'x'.repeat(MAX_LOG_STRING + 10) })
  assert.match(long.value.text, /\[truncated 10 chars\]$/)
})

test('AcpLogStore: 环形缓冲按条数淘汰，序号单调', () => {
  const store = new AcpLogStore({ maxEntries: 3, now: () => 100 })
  for (let index = 0; index < 5; index += 1) store.append({ direction: 'incoming', kind: 'notification', method: 'm', payload: { index } })
  const entries = store.snapshot()
  assert.equal(entries.length, 3)
  assert.deepEqual(
    entries.map((entry) => entry.seq),
    [3, 4, 5],
  )
  assert.equal(entries[0].at, 100)
})

test('AcpLogStore: 字节上限淘汰最旧条目', () => {
  const store = new AcpLogStore({ maxEntries: 100, maxBytes: 1024 })
  store.append({ direction: 'incoming', kind: 'response', payload: { text: 'a'.repeat(600) } })
  store.append({ direction: 'incoming', kind: 'response', payload: { text: 'b'.repeat(600) } })
  assert.equal(store.usage.entries, 1)
  assert.equal(store.usage.bytes <= 1024, true)
})

test('AcpLogStore: 过滤与 stderr 尾部', () => {
  const store = new AcpLogStore()
  store.append({ direction: 'outgoing', kind: 'request', method: 'session/new', payload: { a: 1 } })
  store.appendStderr('panic: boom')
  store.append({ direction: 'incoming', kind: 'notification', method: 'session/update', payload: { b: 2 } })

  assert.equal(store.snapshot({ direction: 'stderr' }).length, 1)
  assert.equal(store.snapshot({ method: 'session/new' }).length, 1)
  assert.equal(store.snapshot({ contains: 'BOOM' }).length, 1)
  assert.equal(store.snapshot({ kind: 'notification' }).length, 1)
})

test('AcpLogStore: 写入时即脱敏，原文不进缓冲', () => {
  const store = new AcpLogStore()
  const entry = store.append({ direction: 'incoming', kind: 'request', method: 'fs/write_text_file', payload: { content: 'secret body' } })
  assert.equal(entry.redacted, true)
  assert.ok(!entry.payloadText.includes('secret body'))
  assert.match(entry.payloadText, /redacted file content/)
})

test('AcpLogStore: 关闭态零开销，落盘态不进内存', () => {
  const off = new AcpLogStore({ disabled: true })
  off.append({ direction: 'incoming', kind: 'notification', payload: { secret: 'x' } })
  assert.equal(off.snapshot().length, 0)
  assert.equal(off.usage.entries, 0)

  const written = []
  const on = new AcpLogStore({ sink: (entry) => written.push(entry) })
  on.append({ direction: 'outgoing', kind: 'request', method: 'session/prompt', payload: { a: 1 } })
  assert.equal(written.length, 1)
  assert.equal(written[0].method, 'session/prompt')
  assert.equal(on.usage.entries, 0)
})

test('AcpLogFileWriter: 写 JSONL（可解析、带 agentId）并按大小轮转', () => {
  const dir = join(tmpdir(), `acp-log-test-${process.pid}`)
  const filePath = join(dir, 'acp-trace.jsonl')
  const writer = new AcpLogFileWriter(filePath, { maxBytes: 200, keep: 2 })
  for (let index = 0; index < 8; index += 1) {
    writer.append({ seq: index, at: 1700000000000, direction: 'outgoing', kind: 'request', method: 'session/prompt', payloadText: `payload-${index}-${'x'.repeat(40)}`, payloadBytes: 60, redacted: false }, 'codebuddy')
  }
  const first = readFileSync(filePath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(first[0].agentId, 'codebuddy')
  assert.equal(first[0].method, 'session/prompt')
  assert.equal(first[0].iso, new Date(1700000000000).toISOString())
  assert.ok(readFileSync(`${filePath}.1`, 'utf8').length > 0)
  rmSync(dir, { recursive: true, force: true })
})
