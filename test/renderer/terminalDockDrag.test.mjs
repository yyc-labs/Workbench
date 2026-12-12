import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { resolveTerminalDockZone } = loadTsModule('src/core/renderer/components/terminal-collection/useTerminalDockDrag.ts')

test('dock zone: nearest edge wins inside the 22% band', () => {
  assert.equal(resolveTerminalDockZone(500, 40, 1000, 800), 'top')
  assert.equal(resolveTerminalDockZone(500, 780, 1000, 800), 'bottom')
  assert.equal(resolveTerminalDockZone(40, 400, 1000, 800), 'left')
  assert.equal(resolveTerminalDockZone(980, 400, 1000, 800), 'right')
  // 角落取距离更近的一边。
  assert.equal(resolveTerminalDockZone(30, 60, 1000, 800), 'left')
})

test('dock zone: center and far outside resolve to cancel', () => {
  assert.equal(resolveTerminalDockZone(500, 400, 1000, 800), null)
  assert.equal(resolveTerminalDockZone(-200, 400, 1000, 800), null)
  assert.equal(resolveTerminalDockZone(1200, 400, 1000, 800), null)
  // 窗口尺寸异常时按 1 兜底，不抛错。
  assert.equal(resolveTerminalDockZone(0, 0, 0, 0), 'top')
})
