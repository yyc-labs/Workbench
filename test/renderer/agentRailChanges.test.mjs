import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { aggregateSessionChanges, changePreviewTarget } = loadTsModule('src/core/renderer/pages/agent/agentRail.changes.ts')

function makeTurn(runId, overrides = {}) {
  return {
    summary: { id: runId, projectId: 'p1', status: 'success', ...overrides.summary },
    messages: [],
    journal: [],
    changes: overrides.changes ?? [],
  }
}

function makeChange(seq, path, extra = {}) {
  return { seq, path, kind: 'overwrite', beforeSha: 'b', afterSha: `a${seq}`, added: 1, removed: 1, at: seq * 100, ...extra }
}

test('同一路径跨多轮聚合：first/last 定位、行数累计', () => {
  const turns = [makeTurn('r1', { changes: [makeChange(1, 'a.ts', { added: 10, removed: 2, at: 100 })] }), makeTurn('r2', { changes: [makeChange(3, 'a.ts', { added: 5, removed: 7, at: 300 })] })]
  const result = aggregateSessionChanges('p1', turns)
  assert.equal(result.length, 1)
  const [item] = result
  assert.equal(item.path, 'a.ts')
  assert.equal(item.firstRunId, 'r1')
  assert.equal(item.firstSeq, 1)
  assert.equal(item.lastRunId, 'r2')
  assert.equal(item.lastSeq, 3)
  assert.equal(item.added, 15)
  assert.equal(item.removed, 9)
  assert.equal(item.at, 300)
})

test('kind 取最早一次：create 之后 overwrite 仍是 create', () => {
  const turns = [makeTurn('r1', { changes: [makeChange(1, 'new.ts', { kind: 'create', at: 100 })] }), makeTurn('r2', { changes: [makeChange(2, 'new.ts', { kind: 'overwrite', at: 200 })] })]
  const [item] = aggregateSessionChanges('p1', turns)
  assert.equal(item.kind, 'create')
})

test('undone 标记跟随最后一次触碰该文件的轮次', () => {
  const turns = [makeTurn('r1', { changes: [makeChange(1, 'a.ts', { at: 100 })] }), makeTurn('r2', { summary: { status: 'undone' }, changes: [makeChange(1, 'b.ts', { at: 200 })] })]
  const result = aggregateSessionChanges('p1', turns)
  const a = result.find((item) => item.path === 'a.ts')
  const b = result.find((item) => item.path === 'b.ts')
  assert.equal(a.undone, false)
  assert.equal(b.undone, true)
})

test('跨项目防御：projectId 不一致的轮次跳过', () => {
  const turns = [makeTurn('r1', { summary: { projectId: 'other' }, changes: [makeChange(1, 'a.ts')] }), makeTurn('r2', { changes: [makeChange(1, 'b.ts')] })]
  const result = aggregateSessionChanges('p1', turns)
  assert.deepEqual(
    result.map((item) => item.path),
    ['b.ts'],
  )
})

test('按最近修改时间倒序', () => {
  const turns = [makeTurn('r1', { changes: [makeChange(1, 'old.ts', { at: 100 }), makeChange(2, 'new.ts', { at: 500 })] }), makeTurn('r2', { changes: [makeChange(1, 'mid.ts', { at: 300 })] })]
  const result = aggregateSessionChanges('p1', turns)
  assert.deepEqual(
    result.map((item) => item.path),
    ['new.ts', 'mid.ts', 'old.ts'],
  )
})

test('changePreviewTarget: 项目内文件沿用项目路径与相对路径', () => {
  assert.deepEqual(changePreviewTarget({ scope: 'project', path: 'docs/readme.md' }, 'D:/proj'), { projectPath: 'D:/proj', relativePath: 'docs/readme.md' })
})

test('changePreviewTarget: 项目外绝对路径拆成所在目录与文件名', () => {
  assert.deepEqual(changePreviewTarget({ scope: 'absolute', path: 'C:\\Users\\me\\notes.md' }, 'D:/proj'), { projectPath: 'C:/Users/me', relativePath: 'notes.md' })
  assert.deepEqual(changePreviewTarget({ scope: 'absolute', path: 'C:/notes.md' }, 'D:/proj'), { projectPath: 'C:/', relativePath: 'notes.md' })
  assert.deepEqual(changePreviewTarget({ scope: 'absolute', path: 'notes.md' }, 'D:/proj'), { projectPath: 'D:/proj', relativePath: 'notes.md' })
})
