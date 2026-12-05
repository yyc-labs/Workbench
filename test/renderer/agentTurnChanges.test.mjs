import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { aggregateTurnChangedFiles, buildTurnChangesClipboardText } = loadTsModule('src/core/renderer/pages/agent/agent.turnChanges.ts')

test('一轮内同一文件多次写入合并成一条（卡片只算一次）', () => {
  const files = aggregateTurnChangedFiles([
    { path: 'src/a.ts', added: 4, removed: 0, kind: 'create' },
    { path: 'src/a.ts', added: 2, removed: 1, kind: 'overwrite' },
    { path: 'src/b.ts', added: 1, removed: 3, kind: 'overwrite' },
  ])
  assert.deepEqual(files, [
    { path: 'src/a.ts', added: 6, removed: 1, kind: 'create' },
    { path: 'src/b.ts', added: 1, removed: 3, kind: 'overwrite' },
  ])
})

test('没有改动时返回空数组', () => {
  assert.deepEqual(aggregateTurnChangedFiles([]), [])
})

test('项目外的 scoped 改动保留 scope，不丢失', () => {
  const files = aggregateTurnChangedFiles([
    { path: '/tmp/notes.md', added: 1, removed: 0, kind: 'overwrite', scope: 'absolute' },
    { path: '/tmp/notes.md', added: 2, removed: 0, kind: 'overwrite', scope: 'absolute' },
  ])
  assert.deepEqual(files, [{ path: '/tmp/notes.md', added: 3, removed: 0, kind: 'overwrite', scope: 'absolute' }])
})

test('复制文件名单行拼接，保留首次出现顺序', () => {
  const text = buildTurnChangesClipboardText(
    [
      { path: 'src/core/a.ts', added: 1, removed: 0, kind: 'overwrite' },
      { path: 'src/ui/b.tsx', added: 1, removed: 0, kind: 'create' },
    ],
    'name',
  )
  assert.equal(text, 'a.ts\nb.tsx')
})

test('复制路径时给出完整改动路径（含反斜杠路径）', () => {
  const text = buildTurnChangesClipboardText(
    [
      { path: 'src/core/a.ts', added: 1, removed: 0, kind: 'overwrite' },
      { path: 'D:\\tmp\\notes.md', added: 1, removed: 0, kind: 'create', scope: 'absolute' },
    ],
    'path',
  )
  assert.equal(text, 'src/core/a.ts\nD:\\tmp\\notes.md')
})

test('同名文件按名字复制时去重，按路径复制时各自保留', () => {
  const files = [
    { path: 'src/a/index.ts', added: 1, removed: 0, kind: 'overwrite' },
    { path: 'src/b/index.ts', added: 2, removed: 0, kind: 'overwrite' },
  ]
  assert.deepEqual(buildTurnChangesClipboardText(files, 'name').split('\n'), ['index.ts'])
  assert.deepEqual(buildTurnChangesClipboardText(files, 'path').split('\n'), ['src/a/index.ts', 'src/b/index.ts'])
})

test('空列表复制出空文本，不产生多余换行', () => {
  assert.equal(buildTurnChangesClipboardText([], 'name'), '')
})
