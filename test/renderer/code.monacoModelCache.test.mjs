import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const cache = loadTsModule('src/core/renderer/pages/code/monacoModelCache.ts')
const { toMonacoModelCacheKey, createMonacoModelUri } = cache

const PROJECT = 'D:/tools/ide-electron'
const FILE = 'src/core/renderer/pages/code/CodeWorkspacePanel.tsx'

test('不传 namespace 时 key/URI 与历史行为一致', () => {
  assert.equal(toMonacoModelCacheKey(PROJECT, FILE), `${PROJECT}::${FILE}`)
  assert.equal(createMonacoModelUri(PROJECT, FILE), `file:///${PROJECT}/${FILE}`)
})

test('namespace 隔离不同实例的 model key', () => {
  const baseKey = toMonacoModelCacheKey(PROJECT, FILE)
  const keyA = toMonacoModelCacheKey(PROJECT, FILE, 'wp-1')
  const keyB = toMonacoModelCacheKey(PROJECT, FILE, 'wp-2')
  assert.notEqual(baseKey, keyA)
  assert.notEqual(keyA, keyB)
  assert.equal(keyA, toMonacoModelCacheKey(PROJECT, FILE, 'wp-1'))
})

test('namespace 仅追加到 URI query，path 保持不变（import 跳转依赖 path）', () => {
  const baseUri = createMonacoModelUri(PROJECT, FILE)
  const uriA = createMonacoModelUri(PROJECT, FILE, 'wp-1')
  assert.notEqual(baseUri, uriA)
  assert.equal(uriA.split('?')[0], baseUri)
  assert.ok(uriA.includes('?ns=wp-1'))
})
