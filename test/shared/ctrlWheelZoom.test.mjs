import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { ctrlWheelZoomDirection, isCtrlWheelZoomEvent } = loadTsModule('src/core/shared/guestGestureRelay.ts')

const wheel = (overrides = {}) => ({ ctrlKey: false, metaKey: false, altKey: false, deltaY: 100, ...overrides })

test('isCtrlWheelZoomEvent 只认 Ctrl/Cmd 且排除 Alt', () => {
  assert.equal(isCtrlWheelZoomEvent(wheel({ ctrlKey: true })), true)
  assert.equal(isCtrlWheelZoomEvent(wheel({ metaKey: true })), true)
  assert.equal(isCtrlWheelZoomEvent(wheel({ ctrlKey: true, altKey: true })), false)
  assert.equal(isCtrlWheelZoomEvent(wheel()), false)
})

test('ctrlWheelZoomDirection 上滚为 in，下滚为 out', () => {
  assert.equal(ctrlWheelZoomDirection(wheel({ deltaY: -120 })), 'in')
  assert.equal(ctrlWheelZoomDirection(wheel({ deltaY: 120 })), 'out')
})
