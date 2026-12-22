import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { TERMINAL_FONT_SIZE_DEFAULT, TERMINAL_FONT_SIZE_MAX, TERMINAL_FONT_SIZE_MIN, normalizeTerminalFontSize, normalizeTerminalThemePreference, readTerminalFontSize, readTerminalThemePreference, resolveTerminalThemeMode, saveTerminalFontSize, saveTerminalThemePreference } =
  loadTsModule('src/core/renderer/lib/terminalPreferences.ts')

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    store,
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  }
}

test('字号 normalize 钳制范围并容忍脏值', () => {
  assert.equal(normalizeTerminalFontSize(13), 13)
  assert.equal(normalizeTerminalFontSize(100), TERMINAL_FONT_SIZE_MAX)
  assert.equal(normalizeTerminalFontSize(1), TERMINAL_FONT_SIZE_MIN)
  assert.equal(normalizeTerminalFontSize(Number.NaN), TERMINAL_FONT_SIZE_DEFAULT)
})

test('字号读写 localStorage，默认值清除记录', () => {
  const storage = makeStorage()
  globalThis.window = { localStorage: storage, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => undefined }
  assert.equal(readTerminalFontSize(), TERMINAL_FONT_SIZE_DEFAULT)
  saveTerminalFontSize(18)
  assert.equal(storage.store.get('app:terminal-font-size'), '18')
  assert.equal(readTerminalFontSize(), 18)
  saveTerminalFontSize(TERMINAL_FONT_SIZE_DEFAULT)
  assert.equal(storage.store.has('app:terminal-font-size'), false)
})

test('主题偏好读写与主题模式解析独立于应用', () => {
  const storage = makeStorage()
  globalThis.window = { localStorage: storage, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => undefined }
  assert.equal(readTerminalThemePreference(), 'auto')
  assert.equal(resolveTerminalThemeMode('auto', 'light'), 'light')
  assert.equal(resolveTerminalThemeMode('dark', 'light'), 'dark')
  assert.equal(resolveTerminalThemeMode('light', 'dark'), 'light')
  saveTerminalThemePreference('dark')
  assert.equal(storage.store.get('app:terminal-theme'), 'dark')
  assert.equal(readTerminalThemePreference(), 'dark')
  assert.equal(normalizeTerminalThemePreference('system'), 'auto')
  saveTerminalThemePreference('auto')
  assert.equal(storage.store.has('app:terminal-theme'), false)
})
