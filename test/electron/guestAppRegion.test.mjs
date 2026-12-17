import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { GUEST_APP_REGION_NEUTRALIZE_CSS, isAppRegionNeutralizeCss } = loadTsModule('src/core/electron/main/browser-panel/guest-app-region.ts')

test('GUEST_APP_REGION_NEUTRALIZE_CSS 把 drag 覆盖为 no-drag 且用 !important 压过页面样式', () => {
  assert.match(GUEST_APP_REGION_NEUTRALIZE_CSS, /-webkit-app-region:\s*no-drag\s*!important/)
  assert.match(GUEST_APP_REGION_NEUTRALIZE_CSS, /app-region:\s*no-drag\s*!important/)
  assert.match(GUEST_APP_REGION_NEUTRALIZE_CSS, /\*::before/)
})

test('isAppRegionNeutralizeCss 只认带 no-drag 与 !important 的覆盖', () => {
  assert.equal(isAppRegionNeutralizeCss(GUEST_APP_REGION_NEUTRALIZE_CSS), true)
  assert.equal(isAppRegionNeutralizeCss('* { -webkit-app-region: drag }'), false)
  assert.equal(isAppRegionNeutralizeCss(''), false)
})
