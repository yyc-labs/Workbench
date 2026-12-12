import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

globalThis.window = { electronAPI: { setConfig: async () => ({}) } }
globalThis.document = {
  documentElement: {
    getAttribute: () => null,
    setAttribute: () => undefined,
  },
}
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
}

const { hydrateFloatingPanel } = loadTsModule('src/core/renderer/stores/appStore.terminalCollectionSlice.ts')

test('面板几何水合：列表宽度 clamp [160, 360]，缺省 208', () => {
  assert.equal(hydrateFloatingPanel({ dock: 'bottom', sizeRatio: 0.35, listWidth: 999, hidden: true }).listWidth, 360)
  assert.equal(hydrateFloatingPanel({ dock: 'bottom', sizeRatio: 0.35, listWidth: 100, hidden: true }).listWidth, 160)
  assert.equal(hydrateFloatingPanel({ dock: 'bottom', sizeRatio: 0.35, hidden: true }).listWidth, 208)
  assert.equal(hydrateFloatingPanel(null).listWidth, 208)
  // 非有限值回落默认。
  assert.equal(hydrateFloatingPanel({ dock: 'bottom', sizeRatio: 0.35, listWidth: Number.NaN, hidden: true }).listWidth, 208)
})
