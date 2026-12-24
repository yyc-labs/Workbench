import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildBrowserScaleCapsuleScript, resolveBrowserScaleCapsulePalette } = loadTsModule('src/core/electron/main/browser-panel/scale-capsule-script.ts')

test('resolveBrowserScaleCapsulePalette 按深浅色产出主题色', () => {
  const light = resolveBrowserScaleCapsulePalette(false)
  const dark = resolveBrowserScaleCapsulePalette(true)
  assert.equal(light.foreground, '#1d1d1f')
  assert.equal(dark.foreground, '#f5f8ff')
  assert.equal(light.primary, '#0a84ff')
  assert.equal(dark.primary, '#0a84ff')
})

test('buildBrowserScaleCapsuleScript 产出可执行的安装脚本并带上文案', () => {
  const script = buildBrowserScaleCapsuleScript(resolveBrowserScaleCapsulePalette(false), '缩放 125%')
  assert.match(script, /^\(function installBrowserScaleCapsule/)
  assert.match(script, /"缩放 125%"/)
  assert.match(script, /label\.textContent = text/)
  assert.match(script, /attachShadow/)
  // all: initial 必须位于定位声明之前，否则 position/z-index 会被重置。
  assert.ok(script.indexOf('all:initial') < script.indexOf('position:fixed'))
  assert.match(script, /inset: 18px 0 auto 0;\s*margin: 0 auto/)
  assert.match(script, /z-index:2147483647/)
  assert.match(script, /showPopover/)
  assert.match(script, /"zoomFactor":1\}/)
})

test('buildBrowserScaleCapsuleScript 传入页面缩放时写入反向 zoom 补偿', () => {
  const script = buildBrowserScaleCapsuleScript(resolveBrowserScaleCapsulePalette(true), '缩放 125%', 1.25)
  assert.match(script, /"zoomFactor":1\.25/)
  assert.match(script, /host\.style\.zoom = String\(1 \/ safeZoom\(zoomFactor\)\)/)
})
