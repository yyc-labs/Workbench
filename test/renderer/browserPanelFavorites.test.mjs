import assert from 'node:assert/strict'
import test, { after, beforeEach } from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const store = new Map()
const originalLocalStorage = globalThis.localStorage
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
}
beforeEach(() => store.clear())
after(() => {
  globalThis.localStorage = originalLocalStorage
})

const { BROWSER_PANEL_FAVICON_CACHE_LIMIT, BROWSER_PANEL_FAVORITES_LIMIT, addBrowserPanelFavorite, normalizeBrowserFavoriteUrl, readBrowserPanelFaviconCache, readBrowserPanelFavorites, removeBrowserPanelFavorite, saveBrowserPanelFavicon } = loadTsModule('src/core/renderer/lib/browserPanelStorage.ts')

test('normalizeBrowserFavoriteUrl 归一化常用地址并拒绝非 http(s)', () => {
  assert.equal(normalizeBrowserFavoriteUrl('  zhipin.com/jobs  '), 'https://zhipin.com/jobs')
  assert.equal(normalizeBrowserFavoriteUrl('localhost:5173'), 'http://localhost:5173')
  assert.equal(normalizeBrowserFavoriteUrl('https://github.com/yyc-labs'), 'https://github.com/yyc-labs')
  assert.equal(normalizeBrowserFavoriteUrl('javascript:alert(1)'), null)
  assert.equal(normalizeBrowserFavoriteUrl('file:///C:/a.html'), null)
  assert.equal(normalizeBrowserFavoriteUrl(''), null)
})

test('addBrowserPanelFavorite 去重、限长并可按地址移除', () => {
  assert.deepEqual(readBrowserPanelFavorites(), [])
  for (let i = 1; i <= BROWSER_PANEL_FAVORITES_LIMIT; i++) {
    assert.equal(addBrowserPanelFavorite(`site${i}.com`).added, true)
  }
  assert.equal(addBrowserPanelFavorite('site1.com').added, false)
  assert.equal(addBrowserPanelFavorite('site9.com').added, false)
  assert.equal(addBrowserPanelFavorite('javascript:alert(1)').added, false)
  assert.equal(readBrowserPanelFavorites().length, BROWSER_PANEL_FAVORITES_LIMIT)
  assert.equal(readBrowserPanelFavorites()[0], 'https://site1.com')

  const next = removeBrowserPanelFavorite('https://site1.com')
  assert.equal(next.length, BROWSER_PANEL_FAVORITES_LIMIT - 1)
  assert.deepEqual(readBrowserPanelFavorites(), next)
  assert.equal(addBrowserPanelFavorite('site1.com').added, true)
})

test('saveBrowserPanelFavicon 校验 data URL 并按条目上限淘汰', () => {
  assert.equal(saveBrowserPanelFavicon('https://bad.com/path', 'data:image/png;base64,AAAA')['https://bad.com/path'], undefined)
  assert.equal(saveBrowserPanelFavicon('https://bad.com', 'javascript:alert(1)')['https://bad.com'], undefined)
  for (let i = 1; i <= BROWSER_PANEL_FAVICON_CACHE_LIMIT + 2; i++) {
    saveBrowserPanelFavicon(`https://site${i}.com`, `data:image/png;base64,${Buffer.from(String(i)).toString('base64')}`)
  }
  const cache = readBrowserPanelFaviconCache()
  assert.equal(Object.keys(cache).length, BROWSER_PANEL_FAVICON_CACHE_LIMIT)
  assert.equal(cache['https://site1.com'], undefined)
  assert.ok(cache[`https://site${BROWSER_PANEL_FAVICON_CACHE_LIMIT + 2}.com`])
})
