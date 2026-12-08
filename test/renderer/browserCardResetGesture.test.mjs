import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { BROWSER_CARD_RESET_GESTURE_TRAVEL, resolveBrowserCardResetGesture } = loadTsModule('src/core/renderer/lib/browserCardResetGesture.ts')

test('顶层浏览器卡片：右键向下拖动超过阈值才回位', () => {
  const start = { x: 400, y: 300 }
  assert.equal(resolveBrowserCardResetGesture(start, { x: 400, y: 300 + BROWSER_CARD_RESET_GESTURE_TRAVEL }), true)
  // 阈值以内视为手抖 / 右键轻点。
  assert.equal(resolveBrowserCardResetGesture(start, { x: 400, y: 300 + BROWSER_CARD_RESET_GESTURE_TRAVEL - 1 }), false)
  // 向上、横向为主都不算回位手势。
  assert.equal(resolveBrowserCardResetGesture(start, { x: 400, y: 300 - BROWSER_CARD_RESET_GESTURE_TRAVEL }), false)
  assert.equal(resolveBrowserCardResetGesture(start, { x: 400 + BROWSER_CARD_RESET_GESTURE_TRAVEL * 2, y: 300 + BROWSER_CARD_RESET_GESTURE_TRAVEL }), false)
  // 左下方向但纵向为主仍然触发。
  assert.equal(resolveBrowserCardResetGesture(start, { x: 400 - 12, y: 300 + BROWSER_CARD_RESET_GESTURE_TRAVEL }), true)
})
