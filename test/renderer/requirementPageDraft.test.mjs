import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { clearComposerDraft, clearViewHistory, pushViewHistory, readActiveView, readComposerDraft, readComposerQueue, readViewHistory, removeViewHistoryItem, writeActiveView, writeComposerDraft, writeComposerQueue } = loadTsModule('src/core/renderer/pages/requirements/requirementPage.draft.ts')

function createStorage() {
  const map = new Map()
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  }
}

test('composer draft round-trips per project and clears itself when emptied', () => {
  const storage = createStorage()
  writeComposerDraft('p1', { text: '半成品，参考 [src/x.ts](src/x.ts)' }, storage)
  assert.deepEqual(readComposerDraft('p1', storage), { text: '半成品，参考 [src/x.ts](src/x.ts)' })
  assert.equal(readComposerDraft('p2', storage), null)

  // 只剩一枚引用标识也算有效草稿
  writeComposerDraft('p1', { text: '[src/](src/)' }, storage)
  assert.deepEqual(readComposerDraft('p1', storage), { text: '[src/](src/)' })

  writeComposerDraft('p1', { text: '   ' }, storage)
  assert.equal(storage.map.has('app:requirements-composer:p1'), false)
  assert.equal(readComposerDraft('p1', storage), null)

  writeComposerDraft('p1', { text: 'again' }, storage)
  clearComposerDraft('p1', storage)
  assert.equal(readComposerDraft('p1', storage), null)
})

test('legacy drafts fold their image and path lists back into the body', () => {
  const storage = createStorage()
  const images = [{ markdownRef: '![a](./a.png)', name: 'a.png', relativePath: '.yworkbench/requirements/.attachments/a.png' }]
  const files = [{ kind: 'directory', name: 'src', relativePath: 'src' }]
  storage.setItem('app:requirements-composer:p1', JSON.stringify({ files, images, text: '半成品' }))
  assert.deepEqual(readComposerDraft('p1', storage), { text: '半成品\n\n![a](./a.png)\n[src/](src/)\n' })

  // 引用形状不合法就丢掉那一条，正文不受影响
  storage.setItem('app:requirements-composer:p2', JSON.stringify({ files: [{ relativePath: 'src' }, { kind: 'file', name: 'a.ts', relativePath: 'a.ts' }], images: [{ nope: 1 }], text: 'keep' }))
  assert.deepEqual(readComposerDraft('p2', storage), { text: 'keep\n\n[a.ts](a.ts)\n' })
})

test('corrupted composer drafts degrade to an empty draft', () => {
  const storage = createStorage()
  storage.setItem('app:requirements-composer:p1', '{not json')
  assert.equal(readComposerDraft('p1', storage), null)
  storage.setItem('app:requirements-composer:p1', JSON.stringify({ text: { nope: 1 } }))
  assert.equal(readComposerDraft('p1', storage), null)
})

test('view history appends once and never reorders on click', () => {
  const storage = createStorage()
  const file = (id) => ({ id, kind: 'file', label: id })
  for (let index = 0; index < 10; index += 1) pushViewHistory('p1', file(`f${index}`), storage)
  const history = readViewHistory('p1', storage)
  assert.equal(history.length, 8)
  assert.deepEqual(
    history.map((item) => item.id),
    ['f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9'],
  )

  // 点已存在的标签：位置不动、不重复、不改写存储
  const before = storage.getItem('app:requirements-view-history:p1')
  const reused = pushViewHistory('p1', file('f4'), storage)
  assert.deepEqual(
    reused.map((item) => item.id),
    ['f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9'],
  )
  assert.equal(reused.filter((item) => item.id === 'f4').length, 1)
  assert.equal(storage.getItem('app:requirements-view-history:p1'), before)

  const afterRemove = removeViewHistoryItem('p1', { id: 'f4', kind: 'file', label: 'f4' }, storage)
  assert.equal(
    afterRemove.find((item) => item.id === 'f4'),
    undefined,
  )
  // 同类不同 id 不会被误删
  assert.notEqual(
    afterRemove.find((item) => item.id === 'f5'),
    undefined,
  )
  assert.deepEqual(readViewHistory('p1', storage), afterRemove)
})

test('view history ignores unknown shapes', () => {
  const storage = createStorage()
  storage.setItem('app:requirements-view-history:p1', JSON.stringify([{ kind: 'weird', id: 'x' }, { kind: 'file' }, { id: 'ok', kind: 'requirement', label: '需求' }]))
  assert.deepEqual(readViewHistory('p1', storage), [{ id: 'ok', kind: 'requirement', label: '需求' }])
})

test('view history is a plain FIFO queue regardless of kind', () => {
  const storage = createStorage()
  pushViewHistory('p1', { id: 'req-1', kind: 'requirement', label: '需求一' }, storage)
  for (let index = 0; index < 9; index += 1) pushViewHistory('p1', { id: `f${index}`, kind: 'file', label: `f${index}` }, storage)
  const history = readViewHistory('p1', storage)
  assert.equal(history.length, 8)
  // 不分文件/需求，最早进来的 req-1 与 f0 依次出局
  assert.deepEqual(
    history.map((item) => item.id),
    ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'],
  )
})

test('active view tracks the last clicked tab, not the last appended history entry', () => {
  const storage = createStorage()
  const file = (id) => ({ id, kind: 'file', label: id })
  pushViewHistory('p1', file('a'), storage)
  pushViewHistory('p1', file('b'), storage)
  // 点回靠前的标签：历史顺序不动，激活记录单独落盘
  writeActiveView('p1', file('a'), storage)
  assert.deepEqual(readActiveView('p1', storage), file('a'))
  assert.equal(readActiveView('p2', storage), null)

  // aiDraft 只在内存，不落激活记录，也不覆盖上一次
  writeActiveView('p1', { id: 'ai-draft', kind: 'aiDraft', label: 'AI' }, storage)
  assert.deepEqual(readActiveView('p1', storage), file('a'))

  // 显式清除 + 脏数据降级
  writeActiveView('p1', null, storage)
  assert.equal(storage.map.has('app:requirements-view-active:p1'), false)
  assert.equal(readActiveView('p1', storage), null)
  storage.setItem('app:requirements-view-active:p1', '{not json')
  assert.equal(readActiveView('p1', storage), null)
  storage.setItem('app:requirements-view-active:p1', JSON.stringify({ kind: 'weird', id: 'x' }))
  assert.equal(readActiveView('p1', storage), null)
})

test('clear view history wipes the stored list and the active entry', () => {
  const storage = createStorage()
  pushViewHistory('p1', { id: 'a.ts', kind: 'file', label: 'a.ts' }, storage)
  writeActiveView('p1', { id: 'a.ts', kind: 'file', label: 'a.ts' }, storage)
  clearViewHistory('p1', storage)
  assert.equal(storage.map.has('app:requirements-view-history:p1'), false)
  assert.equal(storage.map.has('app:requirements-view-active:p1'), false)
  assert.deepEqual(readViewHistory('p1', storage), [])
  assert.equal(readActiveView('p1', storage), null)
})

test('composer queue round-trips per project and drops blank entries', () => {
  const storage = createStorage()
  const items = [
    { id: 'a', text: '草稿 A', requirementId: null },
    { id: 'b', text: '   ', requirementId: null },
    { id: 'c', text: '编辑中的正文', requirementId: 'req-1' },
  ]
  const written = writeComposerQueue('p1', items, storage)
  assert.deepEqual(
    written.map((item) => item.id),
    ['a', 'c'],
  )
  assert.deepEqual(readComposerQueue('p1', storage), [items[0], items[2]])

  // 别的 project 读不到；写空 = 直接删 key
  assert.deepEqual(readComposerQueue('p2', storage), [])
  writeComposerQueue('p1', [], storage)
  assert.equal(storage.map.has('app:requirements-composer-queue:p1'), false)
})

test('composer queue keeps the newest six and ignores corrupted payloads', () => {
  const storage = createStorage()
  const many = Array.from({ length: 8 }, (_, index) => ({ id: `q${index}`, text: `t${index}`, requirementId: null }))
  const kept = writeComposerQueue('p1', many, storage)
  assert.deepEqual(
    kept.map((item) => item.id),
    ['q2', 'q3', 'q4', 'q5', 'q6', 'q7'],
  )

  storage.setItem('app:requirements-composer-queue:p1', '{not json')
  assert.deepEqual(readComposerQueue('p1', storage), [])
  storage.setItem('app:requirements-composer-queue:p1', JSON.stringify([{ id: 'x' }, { id: 'y', text: '' }, { id: 'z', text: 'ok', requirementId: 3 }, { id: 'w', text: 'ok', requirementId: null }]))
  assert.deepEqual(readComposerQueue('p1', storage), [{ id: 'w', text: 'ok', requirementId: null }])
})
