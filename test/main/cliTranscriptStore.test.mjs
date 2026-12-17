import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CliTranscriptStore, isSubagentTranscriptPath, sliceCompleteLines } = loadTsModule('src/core/electron/main/cli-transcript/cliTranscriptStore.ts')

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-store-'))
}

function claudeLine(text, id, ts = '2026-12-01T16:12:29Z') {
  return JSON.stringify({
    type: 'user',
    uuid: id,
    timestamp: ts,
    sessionId: 'sess-1',
    cwd: 'D:\\proj',
    message: { role: 'user', content: text },
  })
}

// ── sliceCompleteLines ──────────────────────────────────────
test('sliceCompleteLines 切完整行，半行留在 pending', () => {
  const r = sliceCompleteLines('line1\nline2\npartial', '')
  assert.deepEqual(r.lines, ['line1', 'line2'])
  assert.equal(r.pending, 'partial')
})

test('sliceCompleteLines 把 pending 拼到下次，CRLF 去 \\r', () => {
  const r = sliceCompleteLines('_done\r\nnext\nmore', 'partial')
  assert.deepEqual(r.lines, ['partial_done', 'next'])
  assert.equal(r.pending, 'more')
})

// ── 增量消费 ────────────────────────────────────────────────
test('consumeFile 只读新增行，重复调用不重复计数', () => {
  const dir = tmpDir()
  const cursorPath = path.join(dir, 'cursor.json')
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(cursorPath)
    store.registerFile('claude-code', file)

    fs.writeFileSync(file, `${claudeLine('第一条', 'u1')}\n`)
    assert.equal(store.consumeFile(file), 1)
    assert.equal(store.getSessionHistory('sess-1').length, 1)

    // 重复消费，无新增
    assert.equal(store.consumeFile(file), 0)
    assert.equal(store.getSessionHistory('sess-1').length, 1)

    // 追加两行
    fs.appendFileSync(file, `${claudeLine('第二条', 'u2')}\n${claudeLine('第三条', 'u3')}\n`)
    assert.equal(store.consumeFile(file), 2)
    assert.equal(store.getSessionHistory('sess-1').length, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('consumeFile 半行保护：不完整的行等下次补齐', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)

    const line = claudeLine('完整', 'u1')
    fs.writeFileSync(file, `${line}\n${line.slice(0, 20)}`) // 一行完整 + 半行
    assert.equal(store.consumeFile(file), 1)
    assert.equal(store.getSessionHistory('sess-1').length, 1)

    // 补齐半行
    fs.appendFileSync(file, `${line.slice(20)}\n`)
    assert.equal(store.consumeFile(file), 1)
    assert.equal(store.getSessionHistory('sess-1').length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('consumeFile 文件截断后 offset 归零重读', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    fs.writeFileSync(file, `${claudeLine('旧', 'u1')}\n`)
    store.consumeFile(file)

    // 文件被轮转重写：内容明显更短（size < offset），可靠触发归零重读。
    fs.writeFileSync(file, `${claudeLine('x', 'u2')}\n`)
    assert.equal(store.consumeFile(file), 1)
    const history = store.getSessionHistory('sess-1')
    assert.equal(history[history.length - 1].content, 'x')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 游标持久化 ──────────────────────────────────────────────
test('saveCursors 后新 store 全量重扫重建内存索引', () => {
  const dir = tmpDir()
  const cursorPath = path.join(dir, 'cursor.json')
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    fs.writeFileSync(file, `${claudeLine('第一条', 'u1')}\n`)
    const store1 = new CliTranscriptStore(cursorPath)
    store1.registerFile('claude-code', file)
    store1.consumeFile(file)
    store1.saveCursors()

    // sessions/messages 只在内存，重启后必须从头重读才能重建索引。
    const store2 = new CliTranscriptStore(cursorPath)
    store2.registerFile('claude-code', file)
    assert.equal(store2.consumeFile(file), 1)
    assert.equal(store2.getSessionHistory('sess-1').length, 1)

    // 重建后新内容仍能被增量读到
    fs.appendFileSync(file, `${claudeLine('第二条', 'u2')}\n`)
    assert.equal(store2.consumeFile(file), 1)
    assert.equal(store2.getSessionHistory('sess-1').length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 归属 ────────────────────────────────────────────────────
test('Hook markCurrent 后 isCurrent / projectId 生效，endCurrent 后清除', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    fs.writeFileSync(file, `${claudeLine('hi', 'u1')}\n`)
    store.consumeFile(file)

    store.markCurrent('proj-a', 'sess-1')
    assert.equal(store.getSession('sess-1').isCurrent, true)
    assert.equal(store.getSession('sess-1').projectId, 'proj-a')
    assert.equal(store.listSessions('proj-a').length, 1)
    assert.equal(store.listSessions('proj-b').length, 0)

    store.endCurrent('proj-a', 'sess-1')
    assert.equal(store.getSession('sess-1').isCurrent, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 远程订阅：会话反查 + 增量回吐 ──────────────────────────
test('findFileBySessionId 反查源文件，getSessionMessageCount 返回条数', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    assert.equal(store.findFileBySessionId('sess-1'), file)
    assert.equal(store.findFileBySessionId('unknown'), null)
    assert.equal(store.getSessionMessageCount('sess-1'), 0)

    fs.writeFileSync(file, `${claudeLine('第一条', 'u1')}\n`)
    store.consumeFile(file)
    assert.equal(store.getSessionMessageCount('sess-1'), 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('consumeFile 只回吐本次新增；无新增与轮转重读都不回吐', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    const batches = []
    const collect = (sessionId, messages) => batches.push({ sessionId, messages })

    fs.writeFileSync(file, `${claudeLine('第一条', 'u1')}\n`)
    assert.equal(store.consumeFile(file, collect), 1)
    assert.equal(batches.length, 1)
    assert.equal(batches[0].sessionId, 'sess-1')
    assert.deepEqual(
      batches[0].messages.map((m) => m.content),
      ['第一条'],
    )

    store.consumeFile(file, collect)
    assert.equal(batches.length, 1)

    fs.appendFileSync(file, `${claudeLine('第二条', 'u2')}\n`)
    store.consumeFile(file, collect)
    assert.equal(batches.length, 2)
    assert.deepEqual(
      batches[1].messages.map((m) => m.content),
      ['第二条'],
    )

    // 轮转重写属历史重建：回吐整段历史会让订阅者收到重复推送。
    fs.writeFileSync(file, `${claudeLine('新内容', 'u3')}\n`)
    store.consumeFile(file, collect)
    assert.equal(batches.length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 子代理目录：不登记为独立会话 ────────────────────────────
test('isSubagentTranscriptPath 识别两种分隔符与大小写', () => {
  assert.equal(isSubagentTranscriptPath('C:/x/proj/s1/subagents/agent-abc/a.jsonl'), true)
  assert.equal(isSubagentTranscriptPath('C:\\x\\proj\\s1\\SubAgents\\agent-abc\\a.jsonl'), true)
  assert.equal(isSubagentTranscriptPath('C:/x/proj/s1/tool-results/a.jsonl'), false)
  assert.equal(isSubagentTranscriptPath('C:/x/proj/s1/a.jsonl'), false)
})

test('registerFile 拒绝子代理文件，不产生游标', () => {
  const dir = tmpDir()
  const cursorPath = path.join(dir, 'cursor.json')
  const subagent = path.join(dir, 's1', 'subagents', 'agent-abc', 'a.jsonl')
  const normal = path.join(dir, 's1', 'main.jsonl')
  try {
    const store = new CliTranscriptStore(cursorPath)
    assert.equal(store.registerFile('codebuddy', subagent), false)
    assert.equal(store.findFileBySessionId('agent-abc'), null)
    assert.equal(store.registerFile('codebuddy', normal), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('loadCursors 丢弃存量子代理游标，saveCursors 后从磁盘清除', () => {
  const dir = tmpDir()
  const cursorPath = path.join(dir, 'cursor.json')
  const subagent = path.join(dir, 's1', 'subagents', 'agent-abc', 'a.jsonl')
  const normal = path.join(dir, 's1', 'main.jsonl')
  try {
    fs.writeFileSync(
      cursorPath,
      JSON.stringify({
        [subagent]: { agentKind: 'codebuddy', sessionId: 'agent-abc', offset: 100, pending: '' },
        [normal]: { agentKind: 'codebuddy', sessionId: 'main', offset: 0, pending: '' },
      }),
    )
    const store = new CliTranscriptStore(cursorPath)
    assert.equal(store.findFileBySessionId('agent-abc'), null)
    assert.equal(store.registerFile('codebuddy', subagent), false)
    store.saveCursors()
    const saved = JSON.parse(fs.readFileSync(cursorPath, 'utf8'))
    assert.equal(Object.keys(saved).length, 1)
    assert.equal(saved[normal].sessionId, 'main')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('consumeFile 回吐使用内容里的真实 sessionId（rekey 之后）', () => {
  const dir = tmpDir()
  // 文件名推断出 derived，内容声明 real-1：消费时会 rekey 到真实 id。
  const file = path.join(dir, 'derived.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    const batches = []
    const line = JSON.stringify({
      type: 'user',
      uuid: 'u1',
      timestamp: '2026-12-01T16:12:29Z',
      sessionId: 'real-1',
      cwd: 'D:\\proj',
      message: { role: 'user', content: 'hi' },
    })
    fs.writeFileSync(file, `${line}\n`)
    store.consumeFile(file, (sessionId, messages) => batches.push({ sessionId, messages }))

    assert.equal(batches.length, 1)
    assert.equal(batches[0].sessionId, 'real-1')
    assert.equal(store.findFileBySessionId('real-1'), file)
    assert.equal(store.findFileBySessionId('derived'), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 按需分页：正文不常驻内存 ────────────────────────────────
test('会话统计正确，正文按需从磁盘分页读取', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    const line = (text, id, at) =>
      JSON.stringify({
        type: 'user',
        uuid: id,
        timestamp: at,
        sessionId: 'sess-1',
        cwd: 'D:/proj',
        message: { role: 'user', content: text },
      })
    fs.writeFileSync(file, `${line('一', 'u1', 1_000)}\n${line('二', 'u2', 2_000)}\n${line('三', 'u3', 3_000)}\n`)
    store.consumeFile(file)

    assert.equal(store.getSessionMessageCount('sess-1'), 3)
    const session = store.getSession('sess-1')
    assert.equal(session.title, '一')
    assert.equal(session.firstAt, 1_000)
    assert.equal(session.lastActivityAt, 3_000)

    assert.deepEqual(
      store.getSessionHistory('sess-1', undefined, 2).map((m) => m.content),
      ['二', '三'],
    )
    assert.deepEqual(
      store.getSessionHistory('sess-1', 3_000, 2).map((m) => m.content),
      ['一', '二'],
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('getSessionHistory 直接读盘：未 consume 的文件也能取到正文，文件缺失返回空', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'sess-1.jsonl')
  try {
    const store = new CliTranscriptStore(path.join(dir, 'cursor.json'))
    store.registerFile('claude-code', file)
    fs.writeFileSync(file, `${claudeLine('落盘了', 'u1')}\n`)
    // 不调用 consumeFile，验证查询是按需从磁盘解析，而不是依赖内存里的消息数组。
    assert.deepEqual(
      store.getSessionHistory('sess-1').map((m) => m.content),
      ['落盘了'],
    )

    fs.rmSync(file)
    assert.deepEqual(store.getSessionHistory('sess-1'), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
