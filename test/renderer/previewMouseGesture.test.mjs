import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { dispatchPreviewMouseGesture } = loadTsModule('src/core/renderer/lib/previewMouseGesture.ts')

const bounds = { left: 100, top: 40, right: 500, bottom: 440, width: 400, height: 400, x: 100, y: 40, toJSON: () => ({}) }

function captureDispatched(run) {
  const events = []
  globalThis.window = {}
  globalThis.document = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  globalThis.MouseEvent = class MouseEvent {
    constructor(type, init) {
      this.type = type
      Object.assign(this, init)
    }
  }
  globalThis.PointerEvent = class PointerEvent extends globalThis.MouseEvent {}
  try {
    run()
  } finally {
    delete globalThis.window
    delete globalThis.document
    delete globalThis.MouseEvent
    delete globalThis.PointerEvent
  }
  return events
}

const message = {
  type: 'preview:mouse-gesture',
  eventType: 'mousemove',
  clientX: 50,
  clientY: 20,
  button: 2,
  buttons: 2,
  ctrlKey: true,
  metaKey: false,
  shiftKey: false,
  altKey: false,
}

test('dispatchPreviewMouseGesture 默认按 1 倍换算访客坐标', () => {
  const [event] = captureDispatched(() => dispatchPreviewMouseGesture(message, bounds))
  assert.equal(event.clientX, 150)
  assert.equal(event.clientY, 60)
})

test('dispatchPreviewMouseGesture 按页面缩放换算访客坐标', () => {
  const [event] = captureDispatched(() => dispatchPreviewMouseGesture(message, bounds, 1.25))
  assert.equal(event.clientX, 162.5)
  assert.equal(event.clientY, 65)
})

test('dispatchPreviewMouseGesture 非法缩放系数回落 1 倍', () => {
  const [event] = captureDispatched(() => dispatchPreviewMouseGesture(message, bounds, Number.NaN))
  assert.equal(event.clientX, 150)
  assert.equal(event.clientY, 60)
})
