import assert from 'node:assert/strict'
import Module from 'node:module'
import test, { after, beforeEach } from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const requested = []
const storage = new Map()
let state = {}
let refs = []
let refIndex = 0
let effects = []
let cleanups = []
let currentIcon = 'data:image/png;base64,AAAA'

const reactStub = {
  useState: (initial) => {
    if (state === undefined) state = typeof initial === 'function' ? initial() : initial
    return [
      state,
      (next) => {
        state = typeof next === 'function' ? next(state) : next
      },
    ]
  },
  useRef: (initial) => {
    const index = refIndex++
    if (!refs[index]) refs[index] = { current: initial }
    return refs[index]
  },
  useEffect: (fn) => {
    effects.push(fn)
  },
}

const originalModuleLoad = Module._load
Module._load = function loadWithStubs(request, parent, isMain) {
  if (request === 'react') return reactStub
  return originalModuleLoad.call(this, request, parent, isMain)
}

const originalWindow = globalThis.window
const originalLocalStorage = globalThis.localStorage
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  electronAPI: {
    getBrowserPanelFavicon: async (url) => {
      requested.push(url)
      return currentIcon
    },
  },
}
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
}
beforeEach(() => {
  storage.clear()
  requested.length = 0
  currentIcon = 'data:image/png;base64,AAAA'
})
after(() => {
  Module._load = originalModuleLoad
  globalThis.window = originalWindow
  globalThis.localStorage = originalLocalStorage
})

const { browserFaviconOrigin, useBrowserPanelFavicons } = loadTsModule('src/core/renderer/components/browser-panel/useBrowserPanelFavicons.ts')
const { readBrowserPanelFaviconCache } = loadTsModule('src/core/renderer/lib/browserPanelStorage.ts')

function renderHook(urls, fresh = false) {
  if (fresh) {
    for (const cleanup of cleanups) cleanup?.()
    state = undefined
    refs = []
  } else {
    // 同实例重渲染只清理依赖变化的最后一个 effect，不触发卸载 effect。
    cleanups[cleanups.length - 1]?.()
  }
  cleanups = []
  effects = []
  refIndex = 0
  const icons = useBrowserPanelFavicons(urls)
  cleanups = effects.map((fn) => fn?.())
  return icons
}

test('browserFaviconOrigin 只接受完整 http(s) URL，拒绝裸 host', () => {
  assert.equal(browserFaviconOrigin('https://www.zhipin.com/web/geek/jobs?ka=header-jobs'), 'https://www.zhipin.com')
  assert.equal(browserFaviconOrigin('  http://localhost:5173/app  '), 'http://localhost:5173')
  assert.equal(browserFaviconOrigin('zhipin.com'), null)
  assert.equal(browserFaviconOrigin('www.zhipin.com'), null)
  assert.equal(browserFaviconOrigin('file:///C:/a.html'), null)
})

test('useBrowserPanelFavicons 按 origin 去重、传完整 URL 并落缓存', async () => {
  assert.deepEqual(renderHook(['https://www.zhipin.com/a', 'https://www.zhipin.com/b', 'https://github.com/x', 'file:///C:/a.html'], true), {})
  assert.deepEqual(requested, ['https://www.zhipin.com', 'https://github.com'])

  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(renderHook(['https://www.zhipin.com/a', 'https://www.zhipin.com/b', 'https://github.com/x']), {
    'https://www.zhipin.com': 'data:image/png;base64,AAAA',
    'https://github.com': 'data:image/png;base64,AAAA',
  })
  assert.equal(readBrowserPanelFaviconCache()['https://www.zhipin.com'], 'data:image/png;base64,AAAA')
  // 已请求过的 origin 不重复请求。
  assert.equal(requested.length, 2)
})

test('首帧直接用持久化缓存图标，主进程取不到时也不回落默认徽章', async () => {
  storage.set('yyc-workbench.browser-panel.favicon-cache', JSON.stringify({ 'https://www.zhipin.com': 'data:image/png;base64,CACHED' }))
  currentIcon = null
  assert.deepEqual(renderHook(['https://www.zhipin.com/a'], true), { 'https://www.zhipin.com': 'data:image/png;base64,CACHED' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(renderHook(['https://www.zhipin.com/a']), { 'https://www.zhipin.com': 'data:image/png;base64,CACHED' })
  assert.equal(readBrowserPanelFaviconCache()['https://www.zhipin.com'], 'data:image/png;base64,CACHED')
})

test('originKey 变化重跑 effect 时飞行中的结果仍落地，相同图标不替换', async () => {
  assert.deepEqual(renderHook(['https://a.com'], true), {})
  renderHook(['https://a.com', 'https://b.com'])
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(renderHook(['https://a.com', 'https://b.com']), {
    'https://a.com': 'data:image/png;base64,AAAA',
    'https://b.com': 'data:image/png;base64,AAAA',
  })
  const before = state
  assert.equal(renderHook(['https://a.com', 'https://b.com']), before)
})
