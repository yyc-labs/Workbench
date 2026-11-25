import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildChangedFileTree } = loadTsModule('src/core/renderer/pages/detail/detail.changedFileTree.ts')

function file(path) {
  return { path, indexStatus: 'M', worktreeStatus: ' ', kind: 'modified', scope: 'unstaged', staged: false, unstaged: true }
}

test('按目录聚合文件并统计每个目录下的文件数', () => {
  const tree = buildChangedFileTree([file('src/core/a.ts'), file('src/core/deep/b.ts'), file('src/App.tsx'), file('README.md')])
  assert.deepEqual(
    tree.map((node) => node.kind),
    ['dir', 'file'],
  )
  assert.equal(tree[0].name, 'src')
  assert.equal(tree[0].fileCount, 3)
  assert.equal(tree[1].name, 'README.md')

  const [core, app] = tree[0].children
  assert.equal(core.kind, 'dir')
  assert.equal(core.name, 'core')
  assert.equal(core.fileCount, 2)
  assert.deepEqual(
    core.children.map((node) => node.name),
    ['deep', 'a.ts'],
  )
  assert.equal(core.children[0].fileCount, 1)
  assert.equal(app.kind, 'file')
  assert.equal(app.name, 'App.tsx')
})

test('目录排在文件之前，文件名按路径升序', () => {
  const tree = buildChangedFileTree([file('z/b.ts'), file('z/a.ts'), file('z/dir/c.ts')])
  assert.deepEqual(
    tree[0].children.map((node) => node.name),
    ['dir', 'a.ts', 'b.ts'],
  )
})

test('空输入返回空树', () => {
  assert.deepEqual(buildChangedFileTree([]), [])
})
