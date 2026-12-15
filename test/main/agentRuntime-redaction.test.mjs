import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { redactAgentPayload, byteLength } = loadTsModule('src/core/shared/agentRuntime/redaction.ts')
const { SessionEventStore } = loadTsModule('src/core/electron/main/agent-runtime/events/event-store.ts')
const { AgentEventBus } = loadTsModule('src/core/electron/main/agent-runtime/events/event-bus.ts')
const { sessionStoragePath } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')

const ref = { agentId: 'qodercn', connectionId: 'conn-1', projectId: 'proj-1', sessionId: 'sess-1' }

async function withStore(fn) {
  const root = await mkdtemp(join(tmpdir(), 'agent-runtime-redaction-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function eventFile(root) {
  return join(root, sessionStoragePath(ref), 'events.jsonl')
}

test('redactAgentPayload: 秘密键名大小写与连字符变体都替换为 [redacted]', () => {
  const result = redactAgentPayload({
    authorization: 'Bearer abc',
    API_KEY: 'sk-1',
    nested: { 'proxy-authorization': 'Basic zzz', clientSecret: 'cs', refresh_token: 'rt', password: 'p' },
    safe: { path: 'a.ts', text: 'hello' },
  })
  assert.equal(result.redacted, true)
  assert.deepEqual(result.value, {
    authorization: '[redacted]',
    API_KEY: '[redacted]',
    nested: { 'proxy-authorization': '[redacted]', clientSecret: '[redacted]', refresh_token: '[redacted]', password: '[redacted]' },
    safe: { path: 'a.ts', text: 'hello' },
  })
})

test('redactAgentPayload: URL 查询参数里的 token 类值被替换，其余文本保留', () => {
  const line = 'GET https://api.test/v1/items?access_token=abc123&page=2&api_key=sk-9&q=hello#frag'
  const result = redactAgentPayload({ command: line })
  assert.equal(result.redacted, true)
  assert.equal(result.value.command, 'GET https://api.test/v1/items?access_token=[redacted]&page=2&api_key=[redacted]&q=hello#frag')
  assert.ok(!JSON.stringify(result.value).includes('abc123'))
  assert.ok(!JSON.stringify(result.value).includes('sk-9'))
})

test('redactAgentPayload: MCP headers 的 Authorization value 被替换', () => {
  const result = redactAgentPayload({
    mcpServers: [
      {
        type: 'http',
        name: 'workbench-browser',
        url: 'http://127.0.0.1:9/mcp',
        headers: [
          { name: 'Authorization', value: 'Bearer secret-token' },
          { name: 'X-Trace', value: 'ok' },
        ],
      },
    ],
  })
  assert.equal(result.redacted, true)
  assert.equal(result.value.mcpServers[0].headers[0].value, '[redacted]')
  assert.equal(result.value.mcpServers[0].headers[1].value, 'ok')
})

test('redactAgentPayload: 普通文本与问号不误伤', () => {
  const plain = redactAgentPayload({ text: 'why? because & so', list: ['a?b', 'c&d'] })
  assert.equal(plain.redacted, false)
  assert.equal(plain.value.text, 'why? because & so')
  assert.deepEqual(plain.value.list, ['a?b', 'c&d'])
})

test('redactAgentPayload: 默认不隐藏文件正文，只有 redactFileContent=true 且方法命中时才隐藏', () => {
  const body = 'const secret = 1\n'
  const kept = redactAgentPayload({ content: body, path: 'a.ts' }, { method: 'fs/write_text_file' })
  assert.equal(kept.redacted, false)
  assert.equal(kept.value.content, body)

  const hidden = redactAgentPayload({ content: body, path: 'a.ts' }, { redactFileContent: true, method: 'fs/read_text_file' })
  assert.equal(hidden.redacted, true)
  assert.equal(hidden.value.content, `[redacted file content: ${body.length} chars]`)
  assert.equal(hidden.value.path, 'a.ts')

  const otherMethod = redactAgentPayload({ content: body }, { redactFileContent: true, method: 'session/update' })
  assert.equal(otherMethod.redacted, false)
  assert.equal(otherMethod.value.content, body)
})

test('redactAgentPayload: 循环引用替换为 [circular]', () => {
  const payload = { type: 'x', list: [] }
  payload.self = payload
  payload.list.push(payload)
  const result = redactAgentPayload(payload)
  assert.equal(result.value.self, '[circular]')
  assert.equal(result.value.list[0], '[circular]')
  assert.doesNotThrow(() => JSON.stringify(result.value))
})

test('byteLength: UTF-8 字节数', () => {
  assert.equal(byteLength('abc'), 3)
  assert.equal(byteLength('中文'), 6)
  assert.equal(byteLength('😀'), 4)
})

test('SessionEventStore: 事件入库前脱敏，落盘与回放都不含明文凭据', async () => {
  await withStore(async (root) => {
    const bus = new AgentEventBus()
    const published = []
    bus.subscribeAll((envelope) => published.push(envelope))
    const store = new SessionEventStore({ rootDir: root, bus, flushIntervalMs: 0 })
    const event = await store.append({
      sessionRef: ref,
      source: 'acp',
      eventType: 'tool-call',
      payload: {
        type: 'tool-call',
        toolName: 'fetch',
        arguments: { url: 'https://api.test/v1?token=tok-123&page=1', authorization: 'Bearer top-secret', headers: { apiKey: 'sk-live-1' } },
        content: 'normal file body',
      },
    })
    await store.close()

    assert.equal(event.redacted, true)
    assert.equal(event.payload.arguments.authorization, '[redacted]')
    assert.equal(event.payload.arguments.headers.apiKey, '[redacted]')
    assert.equal(event.payload.arguments.url, 'https://api.test/v1?token=[redacted]&page=1')
    // 正文不被隐藏
    assert.equal(event.payload.content, 'normal file body')

    assert.equal(published.length, 1)
    assert.equal(published[0].event.arguments.authorization, '[redacted]')
    assert.equal(published[0].event.arguments.url, 'https://api.test/v1?token=[redacted]&page=1')

    const file = await readFile(eventFile(root), 'utf8')
    assert.ok(!file.includes('top-secret'))
    assert.ok(!file.includes('sk-live-1'))
    assert.ok(!file.includes('tok-123'))
    assert.ok(file.includes('normal file body'))

    const replayed = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const read = await replayed.read(ref)
    assert.equal(read.events.length, 1)
    assert.deepEqual(read.events[0].payload, event.payload)
    assert.equal(read.events[0].redacted, true)
    await replayed.close()
  })
})

test('SessionEventStore: 未命中秘密键的事件不写 redacted 标记', async () => {
  await withStore(async (root) => {
    const store = new SessionEventStore({ rootDir: root, flushIntervalMs: 0 })
    const event = await store.append({ sessionRef: ref, source: 'acp', eventType: 'message', payload: { type: 'message', text: 'plain text?yes&no' } })
    assert.equal(event.redacted, undefined)
    assert.deepEqual(event.payload, { type: 'message', text: 'plain text?yes&no' })
    await store.close()
  })
})
