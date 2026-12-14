import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CliTranscriptService, CLI_HISTORY_RETENTION_MS } = loadTsModule('src/core/electron/main/cli-transcript/cliTranscriptService.ts')

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

function writeSession(dir, messages) {
  const file = path.join(dir, 'sess-1.jsonl')
  const lines = messages.map((m) =>
    JSON.stringify({
      type: 'message',
      role: 'user',
      id: m.id,
      timestamp: m.at,
      sessionId: 'sess-1',
      cwd: 'D:\\proj',
      content: [{ type: 'input_text', text: m.text }],
    }),
  )
  fs.writeFileSync(file, `${lines.join('\n')}\n`)
  return file
}

function makeService(dir, roots) {
  return new CliTranscriptService({ cursorPath: path.join(dir, 'cursor.json'), roots, now: () => NOW })
}

// service 用 watcher 扫描 roots 下的 .jsonl；这里直接构造一个最小 root。
function tinyRoot(dir) {
  return { kind: 'codebuddy', path: dir, filePattern: '.jsonl' }
}

test('getSessionHistory 只返回最近 7 天的消息', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-svc-'))
  try {
    writeSession(dir, [
      { id: 'old', at: NOW - 8 * DAY, text: '八天前' },
      { id: 'edge', at: NOW - 6 * DAY, text: '六天前' },
      { id: 'new', at: NOW - DAY, text: '一天前' },
    ])
    const service = makeService(dir, [tinyRoot(dir)])
    service.start()
    const msgs = service.getSessionHistory('sess-1')
    const ids = msgs.map((m) => m.id)
    assert.ok(!ids.includes('old'), '超过 7 天的消息应被服务端过滤')
    assert.ok(ids.includes('edge') && ids.includes('new'))
    service.dispose()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('getSessionHistory 用 before 游标取更早的一页', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-svc-'))
  try {
    const times = [NOW - 5 * DAY, NOW - 4 * DAY, NOW - 3 * DAY, NOW - 2 * DAY, NOW - DAY]
    writeSession(
      dir,
      times.map((at, i) => ({ id: `m${i}`, at, text: `msg${i}` })),
    )
    const service = makeService(dir, [tinyRoot(dir)])
    service.start()
    const newest = service.getSessionHistory('sess-1', undefined, 2)
    assert.deepEqual(
      newest.map((m) => m.id),
      ['m3', 'm4'],
    )
    const earlier = service.getSessionHistory('sess-1', newest[0].at, 2)
    assert.deepEqual(
      earlier.map((m) => m.id),
      ['m1', 'm2'],
    )
    service.dispose()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI_HISTORY_RETENTION_MS 为 7 天', () => {
  assert.equal(CLI_HISTORY_RETENTION_MS, 7 * 24 * 60 * 60 * 1000)
})
