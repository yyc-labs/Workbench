import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { BROWSER_PANEL_MAX_TABS, clampBrowserPanelFloatRect, clampBrowserPanelDockWidth, matchesBrowserPanelAccelerator, normalizeBrowserPanelGeometry, normalizeBrowserPanelTabs, normalizeBrowserUrlInput, resizeBrowserPanelFloatRect, snapBrowserPanelFloatRect } =
  loadTsModule('src/core/renderer/lib/browserPanelModel.ts')

const viewport = { width: 1600, height: 900 }

test('normalizeBrowserUrlInput 只放行 http(s)/yyc-workbench，并补默认协议', () => {
  assert.equal(normalizeBrowserUrlInput('  https://example.com/a?b=1  '), 'https://example.com/a?b=1')
  assert.equal(normalizeBrowserUrlInput('http://example.com'), 'http://example.com')
  assert.equal(normalizeBrowserUrlInput('example.com/docs'), 'https://example.com/docs')
  // 单段主机名补 .com；本地地址 / 带端口 / 已有后缀的不补。
  assert.equal(normalizeBrowserUrlInput('deepseek'), 'https://deepseek.com')
  assert.equal(normalizeBrowserUrlInput('github/docs'), 'https://github.com/docs')
  assert.equal(normalizeBrowserUrlInput('localhost'), 'http://localhost')
  assert.equal(normalizeBrowserUrlInput('myapp:3000'), 'http://myapp:3000')
  assert.equal(normalizeBrowserUrlInput('localhost:5173'), 'http://localhost:5173')
  assert.equal(normalizeBrowserUrlInput('127.0.0.1:3000/app'), 'http://127.0.0.1:3000/app')
  assert.equal(normalizeBrowserUrlInput('yyc-workbench://abc/index.html'), 'yyc-workbench://abc/index.html')
  assert.equal(normalizeBrowserUrlInput('javascript:alert(1)'), '')
  assert.equal(normalizeBrowserUrlInput('file:///C:/secret.txt'), '')
  assert.equal(normalizeBrowserUrlInput('   '), '')
})

test('clampBrowserPanelFloatRect 保证最小尺寸且不越出视口留白', () => {
  const clamped = clampBrowserPanelFloatRect({ x: -400, y: -400, width: 10, height: 10 }, viewport)
  assert.ok(clamped.x >= 12)
  assert.ok(clamped.y >= 12)
  assert.ok(clamped.width >= 340)
  assert.ok(clamped.height >= 240)

  const tooBig = clampBrowserPanelFloatRect({ x: 100, y: 100, width: 5000, height: 5000 }, viewport)
  assert.ok(tooBig.width <= viewport.width - 24)
  assert.ok(tooBig.height <= viewport.height - 24)
  assert.ok(tooBig.x + tooBig.width <= viewport.width)
})

test('snapBrowserPanelFloatRect 四条边都贴住对应视口边', () => {
  const top = snapBrowserPanelFloatRect('top', viewport)
  assert.equal(top.y, 12)
  assert.ok(top.width > viewport.width / 2)

  const bottom = snapBrowserPanelFloatRect('bottom', viewport)
  assert.ok(bottom.y + bottom.height >= viewport.height - 13)

  const left = snapBrowserPanelFloatRect('left', viewport)
  assert.equal(left.x, 12)
  assert.ok(left.height > viewport.height / 2)

  const right = snapBrowserPanelFloatRect('right', viewport)
  assert.ok(right.x + right.width >= viewport.width - 13)
})

test('resizeBrowserPanelFloatRect 按边伸缩并保持最小尺寸', () => {
  const base = { x: 600, y: 100, width: 600, height: 500 }
  const grownRight = resizeBrowserPanelFloatRect(base, 'right', 120, 0, viewport)
  assert.equal(grownRight.width, 720)
  assert.equal(grownRight.x, 600)

  const shrunkLeft = resizeBrowserPanelFloatRect(base, 'left', 200, 0, viewport)
  assert.equal(shrunkLeft.width, 400)
  assert.equal(shrunkLeft.x, 800)

  const floored = resizeBrowserPanelFloatRect(base, 'right', -5000, 0, viewport)
  assert.equal(floored.width, 340)
})

test('clampBrowserPanelDockWidth 夹在 [320, 900]', () => {
  assert.equal(clampBrowserPanelDockWidth(100), 320)
  assert.equal(clampBrowserPanelDockWidth(500), 500)
  assert.equal(clampBrowserPanelDockWidth(5000), 900)
  assert.equal(clampBrowserPanelDockWidth(Number.NaN), 460)
})

test('normalizeBrowserPanelTabs 丢弃非法条目、去重 id 并限长', () => {
  const tabs = normalizeBrowserPanelTabs([{ id: 'a', url: 'example.com', title: 'Example' }, { id: 'a', url: 'https://dup.example', title: 'dup' }, { id: 'b', url: 'javascript:alert(1)', title: 'bad' }, 'not-a-record', null])
  assert.equal(tabs.length, 2)
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['a', 'b'],
  )
  assert.equal(tabs[0].url, 'https://example.com')
  assert.equal(tabs[1].url, '')

  const many = Array.from({ length: BROWSER_PANEL_MAX_TABS + 5 }, (_, index) => ({ id: `t${index}`, url: `https://example.com/${index}`, title: '' }))
  assert.equal(normalizeBrowserPanelTabs(many).length, BROWSER_PANEL_MAX_TABS)
})

test('normalizeBrowserPanelGeometry 容错并钳制几何', () => {
  const fallback = normalizeBrowserPanelGeometry(null, viewport)
  assert.equal(fallback.mode, 'docked')
  assert.equal(fallback.dockWidth, 460)

  const restored = normalizeBrowserPanelGeometry({ mode: 'floating', dockWidth: 1200, floatRect: { x: 40, y: 60, width: 500, height: 400 } }, viewport)
  assert.equal(restored.mode, 'floating')
  assert.equal(restored.dockWidth, 900)
  assert.deepEqual(restored.floatRect, { x: 40, y: 60, width: 500, height: 400 })

  const corrupt = normalizeBrowserPanelGeometry({ mode: 'weird', dockWidth: 'x', floatRect: 'nope' }, viewport)
  assert.equal(corrupt.mode, 'docked')
  assert.equal(corrupt.dockWidth, 460)
})

test('matchesBrowserPanelAccelerator 严格对齐修饰键并支持禁用', () => {
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'b', ctrlKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'B', metaKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'b' }), false)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+B', { key: 'b', ctrlKey: true, shiftKey: true }), false)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+Shift+B', { key: 'b', ctrlKey: true, shiftKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+Alt+B', { key: 'b', ctrlKey: true, altKey: true }), true)
  assert.equal(matchesBrowserPanelAccelerator('CommandOrControl+Alt+B', { key: 'b', ctrlKey: true }), false)
  assert.equal(matchesBrowserPanelAccelerator('disabled', { key: 'b', ctrlKey: true }), false)
  assert.equal(matchesBrowserPanelAccelerator(undefined, { key: 'b', ctrlKey: true }), false)
})
