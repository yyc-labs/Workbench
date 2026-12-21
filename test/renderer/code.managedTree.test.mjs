import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildManagedTree, filterManagedTree } = loadTsModule('src/core/renderer/pages/code/code.managedTree.ts')

function tree() {
  const file = (name, parent) => ({ name, relativePath: parent ? `${parent}/${name}` : name, kind: 'file' })
  const dir = (name, parent, children) => ({ name, relativePath: parent ? `${parent}/${name}` : name, kind: 'directory', hasChildren: true, children })
  return [dir('src', '', [file('a.ts', 'src'), dir('dir', 'src', [file('b.ts', 'src/dir')])]), file('README.md', '')]
}

test('buildManagedTree 深拷贝全量节点，原样保留路径（不归一化、不裁剪）', () => {
  const source = tree()
  const root = buildManagedTree(source)
  assert.deepEqual(
    root.map((node) => node.relativePath),
    ['src', 'README.md'],
  )
  assert.equal(root[0].kind, 'directory')
  assert.deepEqual(
    root[0].children.map((node) => node.relativePath),
    ['src/a.ts', 'src/dir'],
  )
  assert.equal(root[0].children[1].children[0].relativePath, 'src/dir/b.ts')
  assert.notEqual(root[0], source[0], '原树节点不被复用')
})

test('buildManagedTree 用 extraPaths 补入未加载文件并去重', () => {
  const root = buildManagedTree(tree(), ['src/a.ts', 'src/a.ts', 'opened/tab.ts'])
  const paths = []
  const walk = (nodes) => nodes.forEach((node) => (paths.push(node.relativePath), walk(node.children ?? [])))
  walk(root)
  assert.equal(paths.filter((path) => path === 'src/a.ts').length, 1)
  assert.ok(paths.includes('opened/tab.ts'))
  assert.ok(paths.includes('opened'))
})

test('filterManagedTree 自身命中保留整棵子树，否则只留祖先链', () => {
  const root = buildManagedTree(tree())
  assert.equal(filterManagedTree(root, '').length, root.length)

  const dirHit = filterManagedTree(root, 'SRC/DIR')
  assert.deepEqual(
    dirHit.map((node) => node.relativePath),
    ['src'],
  )
  assert.deepEqual(
    dirHit[0].children.map((node) => node.relativePath),
    ['src/dir'],
  )

  const fileHit = filterManagedTree(root, 'b.ts')
  assert.equal(fileHit[0].relativePath, 'src')
  assert.equal(fileHit[0].children[0].relativePath, 'src/dir')
  assert.equal(fileHit[0].children[0].children[0].relativePath, 'src/dir/b.ts')

  assert.deepEqual(filterManagedTree(root, 'nope'), [])
})
