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
})
