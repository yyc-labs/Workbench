import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { browserZoomKey, BROWSER_ZOOM_DEFAULT, BROWSER_ZOOM_LEVELS, clampBrowserZoom, stepBrowserZoom } = loadTsModule('src/core/shared/browserPanel/zoom.ts')

test('stepBrowserZoom 按浏览器档位步进并夹在上下限', () => {
  assert.equal(stepBrowserZoom(1, 'in'), 1.1)
  assert.equal(stepBrowserZoom(1, 'out'), 0.9)
  assert.equal(stepBrowserZoom(0.33, 'in'), 0.5)
  assert.equal(stepBrowserZoom(1.25, 'out'), 1.1)
  assert.equal(stepBrowserZoom(5, 'in'), 5)
  assert.equal(stepBrowserZoom(0.25, 'out'), 0.25)
  // 不在档位表上的值也能找到相邻档位。
  assert.equal(stepBrowserZoom(1.3, 'in'), 1.5)
  assert.equal(stepBrowserZoom(1.3, 'out'), 1.25)
})

test('clampBrowserZoom 非法输入回落 100%', () => {
  assert.equal(clampBrowserZoom(Number.NaN), BROWSER_ZOOM_DEFAULT)
  assert.equal(clampBrowserZoom(0), BROWSER_ZOOM_LEVELS[0])
  assert.equal(clampBrowserZoom(99), BROWSER_ZOOM_LEVELS[BROWSER_ZOOM_LEVELS.length - 1])
  assert.equal(clampBrowserZoom(1.25), 1.25)
})

test('browserZoomKey 按站点 origin 归并，file 页面按地址（去 hash）记', () => {
  assert.equal(browserZoomKey('https://example.com/a?x=1#y'), 'https://example.com')
  assert.equal(browserZoomKey('https://example.com:8443/b'), 'https://example.com:8443')
  assert.equal(browserZoomKey('http://localhost:3000/page'), 'http://localhost:3000')
  assert.equal(browserZoomKey('file:///D:/work/page.html#top'), 'file:///D:/work/page.html')
  assert.equal(browserZoomKey('about:blank'), null)
  assert.equal(browserZoomKey(''), null)
  assert.equal(browserZoomKey('not a url'), null)
})
