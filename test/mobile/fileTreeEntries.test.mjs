import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildFileCrumbs, countGroupedEntries, groupFileEntries, isHiddenEntry, normalizeFileQuery } = loadTsModule('mobile/src/lib/fileTreeEntries.ts')

const dir = (name) => ({ name, relativePath: name, kind: 'directory' })
const file = (name) => ({ name, relativePath: name, kind: 'file' })

test('点号条目与构建产物算隐藏项，普通目录/文件不算', () => {
  assert.equal(isHiddenEntry(dir('.git')), true)
  assert.equal(isHiddenEntry(file('.gitignore')), true)
  assert.equal(isHiddenEntry(dir('node_modules')), true)
  assert.equal(isHiddenEntry(dir('dist')), true)
  assert.equal(isHiddenEntry(dir('src')), false)
  assert.equal(isHiddenEntry(file('README.md')), false)
  // 同名文件不是目录：不按目录噪音规则藏起来，免得把真的有内容的文件藏掉。
  assert.equal(isHiddenEntry(file('build')), false)
})

test('一层目录拆成文件夹 / 文件 / 隐藏项三组，组内保持服务端顺序', () => {
  const groups = groupFileEntries([dir('.git'), dir('docs'), dir('src'), file('.gitignore'), file('README.md')], '')
  assert.deepEqual(
    groups.directories.map((entry) => entry.name),
    ['docs', 'src'],
  )
  assert.deepEqual(
    groups.files.map((entry) => entry.name),
    ['README.md'],
  )
  assert.deepEqual(
    groups.hidden.map((entry) => entry.name),
    ['.git', '.gitignore'],
  )
  assert.equal(countGroupedEntries(groups), 5)
})

test('过滤词不区分大小写，也能命中隐藏项', () => {
  assert.equal(normalizeFileQuery('  SRC '), 'src')
  const groups = groupFileEntries([dir('.github'), dir('src'), dir('tests'), file('main.ts')], 'GI')
  assert.deepEqual(
    groups.hidden.map((entry) => entry.name),
    ['.github'],
  )
  assert.deepEqual(
    groups.directories.map((entry) => entry.name),
    [],
  )
  assert.deepEqual(
    groups.files.map((entry) => entry.name),
    [],
  )
})

test('面包屑：浅路径全展示，深路径收敛成「根 + … + 末两级」', () => {
  assert.deepEqual(
    buildFileCrumbs([''], 'ide-electron').map((crumb) => crumb.label),
    ['ide-electron'],
  )
  assert.deepEqual(
    buildFileCrumbs(['', 'src', 'core'], 'ide-electron').map((crumb) => crumb.label),
    ['ide-electron', 'src', 'core'],
  )
  const collapsed = buildFileCrumbs(['', 'src', 'core', 'renderer', 'pages'], 'ide-electron')
  assert.deepEqual(
    collapsed.map((crumb) => crumb.label),
    ['ide-electron', '…', 'renderer', 'pages'],
  )
  assert.equal(collapsed[1].ellipsis, true)
  // 「…」记住被折叠区间的入口层级，页面点它只是展开，不跳级。
  assert.equal(collapsed[1].index, 2)
  assert.deepEqual(
    buildFileCrumbs(['', 'src', 'core', 'renderer', 'pages'], 'ide-electron', { expanded: true }).map((crumb) => crumb.label),
    ['ide-electron', 'src', 'core', 'renderer', 'pages'],
  )
})
