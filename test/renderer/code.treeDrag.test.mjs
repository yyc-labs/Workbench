import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { PROJECT_PATH_DRAG_LINE_MIME, PROJECT_PATH_DRAG_MIME, readProjectPathDragLine, readProjectPathsFromDataTransfer, writeProjectPathDragLine, writeProjectPathsToDataTransfer } = loadTsModule('src/core/renderer/pages/code/code.treeDrag.ts')

function createDataTransfer() {
  const store = new Map()
  return {
    effectAllowed: '',
    types: [],
    setData(format, value) {
      store.set(format, value)
      this.types = [...store.keys()]
    },
    getData(format) {
      return store.get(format) ?? ''
    },
  }
}

test('writeProjectPathsToDataTransfer normalizes, dedupes and reports the count', () => {
  const transfer = createDataTransfer()
  const count = writeProjectPathsToDataTransfer(transfer, ['src/a.ts', 'src\\b.ts', ' src/a.ts ', ''])
  assert.equal(count, 2)
  assert.equal(transfer.effectAllowed, 'copy')
  assert.deepEqual(JSON.parse(transfer.getData(PROJECT_PATH_DRAG_MIME)), ['src/a.ts', 'src/b.ts'])
  assert.equal(transfer.getData('text/plain'), 'src/a.ts\nsrc/b.ts')
})

test('writeProjectPathsToDataTransfer keeps the directory marker', () => {
  const transfer = createDataTransfer()
  const count = writeProjectPathsToDataTransfer(transfer, ['src/', 'src//', 'docs/', 'src/'])
  assert.equal(count, 2)
  assert.deepEqual(JSON.parse(transfer.getData(PROJECT_PATH_DRAG_MIME)), ['src/', 'docs/'])

  const typed = createDataTransfer()
  writeProjectPathsToDataTransfer(typed, ['src/', 'src/a.ts'])
  assert.deepEqual(readProjectPathsFromDataTransfer(typed), ['src/', 'src/a.ts'])
})

test('writeProjectPathsToDataTransfer caps the payload', () => {
  const transfer = createDataTransfer()
  const paths = Array.from({ length: 260 }, (_, index) => `src/f${index}.ts`)
  assert.equal(writeProjectPathsToDataTransfer(transfer, paths), 200)
  assert.equal(JSON.parse(transfer.getData(PROJECT_PATH_DRAG_MIME)).length, 200)
})

test('readProjectPathsFromDataTransfer prefers the app mime and falls back to plain text', () => {
  const typed = createDataTransfer()
  writeProjectPathsToDataTransfer(typed, ['docs/x.md'])
  assert.deepEqual(readProjectPathsFromDataTransfer(typed), ['docs/x.md'])

  const plain = { getData: (format) => (format === 'text/plain' ? 'a.ts\r\nb\\c.ts\r\n' : '') }
  assert.deepEqual(readProjectPathsFromDataTransfer(plain), ['a.ts', 'b/c.ts'])

  assert.deepEqual(readProjectPathsFromDataTransfer(null), [])
  assert.deepEqual(readProjectPathsFromDataTransfer({ getData: () => '' }), [])
})

test('writeProjectPathDragLine / readProjectPathDragLine round-trip a positive line', () => {
  const transfer = createDataTransfer()
  writeProjectPathDragLine(transfer, 42.8)
  assert.equal(transfer.getData(PROJECT_PATH_DRAG_LINE_MIME), '42')
  assert.equal(readProjectPathDragLine(transfer), 42)
})

test('readProjectPathDragLine ignores missing, invalid and non-positive lines', () => {
  assert.equal(readProjectPathDragLine(null), null)
  assert.equal(readProjectPathDragLine({ getData: () => '' }), null)
  assert.equal(readProjectPathDragLine({ getData: () => 'not-a-number' }), null)

  const transfer = createDataTransfer()
  writeProjectPathDragLine(transfer, 0)
  assert.equal(readProjectPathDragLine(transfer), null)
  writeProjectPathDragLine(transfer, -5)
  assert.equal(readProjectPathDragLine(transfer), null)
})
