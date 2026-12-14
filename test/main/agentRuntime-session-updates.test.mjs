import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { SessionNotificationBuffer } = loadTsModule('src/core/electron/main/agent-runtime/connection/session-updates.ts')
const { TerminalUpdateBuffer } = loadTsModule('src/core/electron/main/agent-runtime/connection/terminal-updates.ts')

test('SessionNotificationBuffer: 按 generation 回放，旧代通知丢弃', () => {
  const buffer = new SessionNotificationBuffer({ now: () => 1 })
  const first = buffer.beginGeneration() // 1
  buffer.push('s1', 'session/update', { n: 1 })
  buffer.push('s2', 'session/update', { n: 2 })

  const second = buffer.beginGeneration() // 2
  buffer.push('s1', 'session/update', { n: 3 })

  const older = buffer.take('s2', first)
  assert.deepEqual(
    older.map((entry) => entry.params.n),
    [2],
  )

  const newest = buffer.take('s1', second)
  assert.deepEqual(
    newest.map((entry) => entry.params.n),
    [3],
  )
  assert.equal(buffer.usage.entries, 0)
})

test('SessionNotificationBuffer: 失败请求的迟到通知按 generation 丢弃', () => {
  const buffer = new SessionNotificationBuffer()
  const generation = buffer.beginGeneration()
  buffer.push('s1', 'session/update', { n: 1 })
  assert.equal(buffer.discardGeneration(generation), 1)
  assert.equal(buffer.usage.entries, 0)
})

test('SessionNotificationBuffer: 超限丢弃最旧并回调', () => {
  const dropped = []
  const buffer = new SessionNotificationBuffer({ maxEntries: 2, onOverflow: (entries) => dropped.push(...entries) })
  buffer.push('s1', 'session/update', { n: 1 })
  buffer.push('s1', 'session/update', { n: 2 })
  buffer.push('s1', 'session/update', { n: 3 })
  assert.equal(buffer.usage.entries, 2)
  assert.equal(dropped.length, 1)
  assert.equal(dropped[0].params.n, 1)
})

test('TerminalUpdateBuffer: 缺口等待、补洞后按序输出、重复分片去重', () => {
  const buffer = new TerminalUpdateBuffer()
  buffer.begin('t1')
  buffer.push({ terminalId: 't1', seq: 1, data: 'B' })
  assert.deepEqual(buffer.drain('t1'), [])
  assert.equal(buffer.hasPending('t1'), true)

  buffer.push({ terminalId: 't1', seq: 0, data: 'A' })
  buffer.push({ terminalId: 't1', seq: 0, data: 'A' })
  buffer.push({ terminalId: 't1', seq: 2, data: 'C', exitCode: 0 })
  assert.deepEqual(
    buffer.drain('t1').map((fragment) => fragment.data),
    ['A', 'B', 'C'],
  )
  assert.deepEqual(buffer.drain('t1'), [])
})

test('TerminalUpdateBuffer: drop 清理单个终端', () => {
  const buffer = new TerminalUpdateBuffer()
  buffer.begin('t1')
  buffer.push({ terminalId: 't1', seq: 0, data: 'x' })
  buffer.drop('t1')
  assert.equal(buffer.hasPending('t1'), false)
  assert.deepEqual(buffer.usage, { terminals: 0, pendingFragments: 0 })
})
