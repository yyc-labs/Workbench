import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { sanitizeSceneSvgMarkup, SCENE_MODULE_MAX_BYTES } = loadTsModule('src/core/renderer/pages/code/scene/svg/svg-sanitizer.ts')

test('scripts, style blocks and event handlers never survive the scene sanitizer', () => {
  const source = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">',
    '<style>.card{fill:url(http://evil/x.png)}</style>',
    '<script>alert(1)</script>',
    '<g onload="alert(1)" data-element-id="card"><rect x="0" y="0" width="10" height="10" style="background-image:url(http://evil/x.png)"/></g>',
    '</svg>',
  ].join('')
  const result = sanitizeSceneSvgMarkup(source)
  assert.equal(result.ok, true)
  assert.equal(result.markup.includes('alert'), false)
  assert.equal(result.markup.includes('<style'), false)
  assert.equal(result.markup.includes('onload'), false)
  assert.equal(result.markup.includes('http://evil'), false)
  // 场景要用的东西必须原样留着：白名单属性、data-* 标记。
  assert.equal(result.markup.includes('data-element-id="card"'), true)
  assert.equal(result.markup.includes('width="10"'), true)
})

test('xlink:href is normalized to the SVG2 attribute so <use> keeps its target', () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><use xlink:href="#icon"/></svg>'
  const result = sanitizeSceneSvgMarkup(source)
  assert.equal(result.ok, true)
  assert.equal(result.markup.includes('href="#icon"'), true)
  assert.equal(result.markup.includes('xlink'), false)
})

test('local paint references survive so gradients still resolve after namespacing', () => {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="accentGrad"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect fill="url(#accentGrad)"/></svg>'
  const result = sanitizeSceneSvgMarkup(source)
  assert.equal(result.ok, true)
  assert.equal(result.markup.includes('url(#accentGrad)'), true)
  assert.equal(result.markup.includes('stop-color="#f00"'), true)
})

test('an oversized module is rejected before parsing', () => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><desc>${'x'.repeat(SCENE_MODULE_MAX_BYTES)}</desc></svg>`
  const result = sanitizeSceneSvgMarkup(source)
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'oversized')
})
