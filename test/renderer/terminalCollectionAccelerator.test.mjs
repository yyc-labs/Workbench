import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { matchesTerminalCollectionAccelerator } = loadTsModule('src/core/renderer/lib/terminalCollectionAccelerator.ts')

test('matchesTerminalCollectionAccelerator 按加速键匹配 J 与反引号', () => {
  // 默认 Ctrl+J：不带 Shift，大小写都算命中。
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+J', { key: 'j' }), true)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+J', { key: 'J' }), true)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+J', { key: 'j', shiftKey: true }), false)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+J', { key: 'b' }), false)

  // Ctrl+Shift+J：必须带 Shift。
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+Shift+J', { key: 'j', shiftKey: true }), true)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+Shift+J', { key: 'j' }), false)

  // Ctrl+`：优先按物理键位判定，布局不同导致 key 不是 ` 时仍能命中。
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+`', { key: '`', code: 'Backquote' }), true)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+`', { key: 'Dead', code: 'Backquote' }), true)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+`', { key: '`' }), true)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+`', { key: 'j', code: 'KeyJ' }), false)
  assert.equal(matchesTerminalCollectionAccelerator('CommandOrControl+`', { key: '`', code: 'Backquote', shiftKey: true }), false)
})
