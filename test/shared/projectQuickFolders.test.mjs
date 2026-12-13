import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { normalizeProjectQuickFolders, normalizeQuickFolderPath, MAX_PROJECT_QUICK_FOLDERS } = loadTsModule('src/core/shared/projectQuickFolders.ts')

test('normalizeQuickFolderPath 规范化相对路径并拒绝绝对路径与越界', () => {
  assert.equal(normalizeQuickFolderPath(' src\\dist\\app '), 'src/dist/app')
  assert.equal(normalizeQuickFolderPath('dist/app/'), 'dist/app')
  assert.equal(normalizeQuickFolderPath('/abs'), null)
  assert.equal(normalizeQuickFolderPath('C:\\abs'), null)
  assert.equal(normalizeQuickFolderPath('../evil'), null)
  assert.equal(normalizeQuickFolderPath('a/../b'), null)
  assert.equal(normalizeQuickFolderPath('   '), null)
  assert.equal(normalizeQuickFolderPath(123), null)
})

test('normalizeProjectQuickFolders 保留顺序、去重、过滤非法 target', () => {
  const result = normalizeProjectQuickFolders([
    { id: 'a', name: '首个产物', relativePath: 'release', target: 'first-child' },
    { id: 'b', name: '末尾产物', relativePath: 'release', target: 'last-child' },
    { id: 'c', name: '主程序', relativePath: 'dist/app.exe', target: 'file' },
    { id: 'd', name: '非法', relativePath: 'src', target: 'bogus' },
    { id: 'e', name: '越界', relativePath: '../evil', target: 'file' },
  ])
  assert.deepEqual(result, [
    { id: 'a', name: '首个产物', relativePath: 'release', target: 'first-child' },
    { id: 'c', name: '主程序', relativePath: 'dist/app.exe', target: 'file' },
  ])
})

test('normalizeProjectQuickFolders 空配置/非法输入归一为空数组', () => {
  assert.deepEqual(normalizeProjectQuickFolders(undefined), [])
  assert.deepEqual(normalizeProjectQuickFolders('src'), [])
  assert.deepEqual(normalizeProjectQuickFolders([]), [])
  assert.deepEqual(normalizeProjectQuickFolders([{ name: '', relativePath: 'src', target: 'file' }]), [])
})

test('normalizeProjectQuickFolders 尊重条数上限', () => {
  const input = Array.from({ length: MAX_PROJECT_QUICK_FOLDERS + 10 }, (_, index) => ({
    id: `q-${index}`,
    name: `快捷项 ${index}`,
    relativePath: `dist/${index}`,
    target: 'first-child',
  }))
  assert.equal(normalizeProjectQuickFolders(input).length, MAX_PROJECT_QUICK_FOLDERS)
})
