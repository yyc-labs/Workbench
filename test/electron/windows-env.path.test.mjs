import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { appendUniquePathEntry } = loadTsModule('src/core/electron/main/windows-env.ts')

test('appendUniquePathEntry appends a missing directory', () => {
  assert.equal(appendUniquePathEntry('C:\\a;C:\\b', 'C:\\tools\\bin'), 'C:\\a;C:\\b;C:\\tools\\bin')
  assert.equal(appendUniquePathEntry('', 'C:\\tools\\bin'), 'C:\\tools\\bin')
})

test('appendUniquePathEntry is idempotent over case and trailing separators', () => {
  assert.equal(appendUniquePathEntry('C:\\a;C:\\Tools\\Bin\\', 'c:\\tools\\bin'), null)
  assert.equal(appendUniquePathEntry('C:\\a', 'C:\\a'), null)
})

test('appendUniquePathEntry rejects empty directory input', () => {
  assert.equal(appendUniquePathEntry('C:\\a', ''), null)
  assert.equal(appendUniquePathEntry('C:\\a', '\\'), null)
})
