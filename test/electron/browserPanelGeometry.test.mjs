import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { clampRectToContent, isUsableRect, toViewBounds } = loadTsModule('src/core/electron/main/browser-panel/geometry.ts')

test('toViewBounds scales CSS px by the host zoom factor and rounds', () => {
  assert.deepEqual(toViewBounds({ x: 10.4, y: 20.6, width: 100.2, height: 50.7 }, 1), { x: 10, y: 21, width: 100, height: 51 })
  assert.deepEqual(toViewBounds({ x: 10, y: 20, width: 100, height: 50 }, 1.5), { x: 15, y: 30, width: 150, height: 75 })
  // 非法 zoom 回落到 1，不把视图算成零尺寸。
  assert.deepEqual(toViewBounds({ x: 1, y: 2, width: 3, height: 4 }, 0), { x: 1, y: 2, width: 3, height: 4 })
})

test('isUsableRect rejects hidden/zero rects', () => {
  assert.equal(isUsableRect({ x: 0, y: 0, width: 0, height: 0 }), false)
  assert.equal(isUsableRect({ x: 0, y: 0, width: 1, height: 10 }), false)
  assert.equal(isUsableRect({ x: 0, y: 0, width: 200, height: 120 }), true)
})

test('clampRectToContent keeps the view inside the window content area', () => {
  assert.deepEqual(clampRectToContent({ x: -10, y: -5, width: 100, height: 50 }, 800, 600), { x: 0, y: 0, width: 100, height: 50 })
  assert.deepEqual(clampRectToContent({ x: 780, y: 590, width: 100, height: 50 }, 800, 600), { x: 700, y: 550, width: 100, height: 50 })
  assert.deepEqual(clampRectToContent({ x: 10, y: 10, width: 900, height: 700 }, 800, 600), { x: 0, y: 0, width: 800, height: 600 })
})
