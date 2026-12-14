import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CliTranscriptStore, sliceCompleteLines } = loadTsModule('src/core/electron/main/cli-transcript/cliTranscriptStore.ts')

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
