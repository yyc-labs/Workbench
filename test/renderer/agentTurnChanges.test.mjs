import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { aggregateTurnChangedFiles } = loadTsModule('src/core/renderer/pages/agent/agent.turnChanges.ts')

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