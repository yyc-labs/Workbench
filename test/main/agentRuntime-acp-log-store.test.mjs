import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AcpLogStore, redactAcpLogPayload, MAX_LOG_STRING } = loadTsModule('src/core/electron/main/agent-runtime/debug/acp-log-store.ts')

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
