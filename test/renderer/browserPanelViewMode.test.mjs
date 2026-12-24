import assert from 'node:assert/strict'
import test, { after, beforeEach } from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const store = new Map()
const originalLocalStorage = globalThis.localStorage
const originalWindow = globalThis.window
let storageListener = null
globalThis.localStorage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
}
globalThis.window = {
  addEventListener: (type, listener) => {
    if (type === 'storage') storageListener = listener
  },
  removeEventListener: (type) => {
    if (type === 'storage') storageListener = null
  },
}
beforeEach(() => store.clear())
after(() => {
  globalThis.localStorage = originalLocalStorage
  globalThis.window = originalWindow
})

const { APP_BROWSER_CLEAN_PARTITION, APP_BROWSER_PARTITION } = loadTsModule('src/core/shared/types.ts')
const { DEFAULT_WEBVIEW_HOSTS, browserPanelViewPartition, normalizeBrowserPanelViewMode, normalizeBrowserPanelViewModeHost, normalizeBrowserPanelViewModeRules, resolveBrowserPanelViewMode } = loadTsModule('src/core/shared/browserPanel/viewMode.ts')
const { browserPanelTabViewMode, createBrowserPanelTab, normalizeBrowserPanelTabs } = loadTsModule('src/core/renderer/lib/browserPanelModel.ts')
const { VIEW_MODE_RULES_STORAGE_KEY, readBrowserPanelViewModeRules, setBrowserPanelDomainViewMode, subscribeBrowserPanelStorage, writeBrowserPanelViewModeRules } = loadTsModule('src/core/renderer/lib/browserPanelStorage.ts')

test('BOSS 直聘内置走 webview，其它站点默认 WebContentsView', () => {
  assert.ok(DEFAULT_WEBVIEW_HOSTS.includes('zhipin.com'))
  assert.equal(resolveBrowserPanelViewMode('https://www.zhipin.com/web/geek/jobs?ka=header-jobs'), 'webview')
  assert.equal(resolveBrowserPanelViewMode('https://zhipin.com/web/geek/jobs'), 'webview')
  assert.equal(resolveBrowserPanelViewMode('https://chatgpt.com/'), 'webcontentsview')
  assert.equal(resolveBrowserPanelViewMode('https://notzhipin.com/'), 'webcontentsview')
  assert.equal(resolveBrowserPanelViewMode('about:blank'), 'webcontentsview')
})

test('内置 webview 站点使用独立干净分区，其余站点沿用主分区', () => {
  assert.equal(browserPanelViewPartition('https://www.zhipin.com/web/geek/jobs'), APP_BROWSER_CLEAN_PARTITION)
  assert.equal(browserPanelViewPartition('https://zhipin.com/'), APP_BROWSER_CLEAN_PARTITION)
  assert.equal(browserPanelViewPartition('https://chatgpt.com/'), APP_BROWSER_PARTITION)
  assert.equal(browserPanelViewPartition('about:blank'), APP_BROWSER_PARTITION)
})

test('用户域名规则覆盖内置名单，更具体的 hostname 优先且校验非法值', () => {
  assert.equal(resolveBrowserPanelViewMode('https://www.zhipin.com/jobs', { 'zhipin.com': 'webcontentsview' }), 'webcontentsview')
  assert.equal(resolveBrowserPanelViewMode('https://www.zhipin.com/jobs', { 'zhipin.com': 'webcontentsview', 'www.zhipin.com': 'webview' }), 'webview')
  assert.equal(resolveBrowserPanelViewMode('https://chatgpt.com/', { 'chatgpt.com': 'webview' }), 'webview')
  assert.equal(normalizeBrowserPanelViewMode('webview'), 'webview')
  assert.equal(normalizeBrowserPanelViewMode('webcontentsview'), 'webcontentsview')
  assert.equal(normalizeBrowserPanelViewMode('iframe'), undefined)
  assert.deepEqual(normalizeBrowserPanelViewModeRules({ 'WWW.ZHIPIN.COM': 'webcontentsview', 'bad host': 'webview', 'example.com': 'invalid' }), { 'www.zhipin.com': 'webcontentsview' })
  assert.equal(normalizeBrowserPanelViewModeHost('https://www.zhipin.com/web/geek/jobs'), 'www.zhipin.com')
  assert.equal(normalizeBrowserPanelViewModeHost('bad host'), '')
})

test('normalizeBrowserPanelTabs 白名单校验 viewMode，Agent 标签恒为默认引擎', () => {
  const tabs = normalizeBrowserPanelTabs([
    { id: 'a', url: 'https://www.zhipin.com/jobs', title: '', owner: 'user', viewMode: 'webview' },
    { id: 'b', url: 'https://chatgpt.com/', title: '', owner: 'user', viewMode: 'iframe' },
    { id: 'c', url: 'https://chatgpt.com/', title: '', owner: 'agent', viewMode: 'webview' },
  ])
  assert.equal(tabs[0].viewMode, 'webview')
  assert.equal(tabs[1].viewMode, undefined)
  assert.equal(tabs[2].viewMode, undefined)
  assert.equal(browserPanelTabViewMode(tabs[2], { 'chatgpt.com': 'webview' }), 'webcontentsview')
})

test('createBrowserPanelTab 按域名规则初始化用户标签引擎', () => {
  const boss = createBrowserPanelTab('https://www.zhipin.com/web/geek/jobs')
  assert.equal(boss.viewMode, 'webview')
  const chat = createBrowserPanelTab('https://chatgpt.com/', { owner: 'user' }, { viewModeRules: { 'chatgpt.com': 'webview' } })
  assert.equal(chat.viewMode, 'webview')
  const agent = createBrowserPanelTab('https://www.zhipin.com/jobs', { owner: 'agent' })
  assert.equal(agent.viewMode, undefined)
})

test('域名规则持久化并参与跨窗口 storage 同步', () => {
  assert.deepEqual(readBrowserPanelViewModeRules(), {})
  assert.deepEqual(setBrowserPanelDomainViewMode('www.zhipin.com', 'webcontentsview'), { 'www.zhipin.com': 'webcontentsview' })
  assert.deepEqual(readBrowserPanelViewModeRules(), { 'www.zhipin.com': 'webcontentsview' })
  assert.deepEqual(writeBrowserPanelViewModeRules({ 'chatgpt.com': 'webview', bad: 'webview' }), { 'chatgpt.com': 'webview' })
  let notified = 0
  const dispose = subscribeBrowserPanelStorage(() => {
    notified += 1
  })
  storageListener({ key: VIEW_MODE_RULES_STORAGE_KEY })
  storageListener({ key: 'yyc-workbench.browser-panel.unknown' })
  assert.equal(notified, 1)
  dispose()
  assert.equal(storageListener, null)
})
