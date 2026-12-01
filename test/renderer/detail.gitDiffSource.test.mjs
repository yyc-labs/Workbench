import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildDiffChangeGroups, parseGitDiffSourceRows } = loadTsModule('src/core/renderer/pages/detail/detail.gitDiffSource.ts')

const singleHunkPatch = ['diff --git a/src/a.ts b/src/a.ts', 'index 1111111..2222222 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,3 +1,4 @@ function demo()', ' const keep = 1', '-const oldValue = 2', '+const newValue = 3', '+const extra = 4', ' const tail = 5', '\\ No newline at end of file', ''].join('\n')

test('unified diff 还原为源码行并记录新旧行号', () => {
  const rows = parseGitDiffSourceRows(singleHunkPatch)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['hunk', 'context', 'del', 'add', 'add', 'context'],
  )
  assert.deepEqual(rows[0], { kind: 'hunk', text: 'function demo()' })
  assert.deepEqual(rows[1], { kind: 'context', oldLine: 1, newLine: 1, text: 'const keep = 1' })
  assert.deepEqual(rows[2], { kind: 'del', oldLine: 2, newLine: null, text: 'const oldValue = 2' })
  assert.deepEqual(rows[3], { kind: 'add', oldLine: null, newLine: 2, text: 'const newValue = 3' })
  assert.deepEqual(rows[4], { kind: 'add', oldLine: null, newLine: 3, text: 'const extra = 4' })
  assert.deepEqual(rows[5], { kind: 'context', oldLine: 3, newLine: 4, text: 'const tail = 5' })
})

test('多个 hunk 各自恢复行号并保留空行上下文', () => {
  const patch = ['@@ -10,2 +10,2 @@', ' before', '-a', '+b', ' ', '@@ -30,1 +30,1 @@', '-c', '+d', ''].join('\n')
  const rows = parseGitDiffSourceRows(patch)
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['hunk', 'context', 'del', 'add', 'context', 'hunk', 'del', 'add'],
  )
  assert.equal(rows[1].oldLine, 10)
  assert.equal(rows[2].oldLine, 11)
  assert.equal(rows[3].newLine, 11)
  assert.equal(rows[5].text, '')
  assert.equal(rows[6].oldLine, 30)
  assert.equal(rows[7].newLine, 30)
})

test('无 hunk 的提示文本与元数据返回空数组', () => {
  assert.deepEqual(parseGitDiffSourceRows(''), [])
  assert.deepEqual(parseGitDiffSourceRows('(no diff output)'), [])
  assert.deepEqual(parseGitDiffSourceRows('diff --git a/a b/a\nindex 111..222 100644\nBinary files a/a and b/a differ'), [])
})

test('连续增删行归并为改动块并记录可跳转行号', () => {
  const rows = parseGitDiffSourceRows(singleHunkPatch)
  assert.deepEqual(buildDiffChangeGroups(rows), [{ rowIndex: 2, startLine: 2, endLine: 3, added: 2, deleted: 1, preview: 'const oldValue = 2' }])

  const separate = parseGitDiffSourceRows(['@@ -1,4 +1,4 @@', ' keep', '-a', '+b', ' middle', '-c', '+d', ''].join('\n'))
  const groups = buildDiffChangeGroups(separate)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].rowIndex, 2)
  assert.equal(groups[1].rowIndex, 5)
  assert.equal(groups[1].startLine, 4)
})
