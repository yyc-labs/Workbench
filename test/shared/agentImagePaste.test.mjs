import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { imageFilesFromDataTransfer } = loadTsModule('src/core/renderer/pages/agent/agentImage.ts')

function imageFile(bytes, lastModified = 1) {
  return new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png', lastModified })
}

function itemFor(file) {
  return { kind: 'file', type: 'image/png', getAsFile: () => file }
}

test('windows screenshot pasted as files + items yields a single image', () => {
  const fromFiles = imageFile([1, 2, 3, 4], 1)
  const fromItems = imageFile([1, 2, 3, 4], 2)
  const files = imageFilesFromDataTransfer({ files: [fromFiles], items: [itemFor(fromItems)] })
  assert.equal(files.length, 1)
  assert.equal(files[0], fromFiles)
})

test('items are used only when the paste event has no files', () => {
  const fromItems = imageFile([9, 9], 5)
  const files = imageFilesFromDataTransfer({ files: [], items: [itemFor(fromItems)] })
  assert.deepEqual(files, [fromItems])
})

test('non-image and duplicate entries are ignored', () => {
  const png = imageFile([1], 1)
  const duplicate = imageFile([1], 999)
  const files = imageFilesFromDataTransfer({
    files: [png, duplicate, new File([new Uint8Array([1])], 'note.txt', { type: 'text/plain' })],
    items: [],
  })
  assert.deepEqual(files, [png])
})
