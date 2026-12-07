import type { StateCreator } from 'zustand'
import { BROWSER_PANEL_MAX_TABS, type BrowserPanelGeometry, type BrowserPanelMode, type BrowserPanelRect, type BrowserPanelTab, clampBrowserPanelDockWidth, clampBrowserPanelFloatRect, createBrowserPanelTab, normalizeBrowserUrlInput } from '../lib/browserPanelModel'
import { readBrowserPanelActiveTabId, readBrowserPanelGeometry, readBrowserPanelHistory, readBrowserPanelTabs, recordBrowserPanelHistory, removeBrowserPanelHistoryEntry as removeHistoryEntry, writeBrowserPanelActiveTabId, writeBrowserPanelGeometry, writeBrowserPanelTabs } from '../lib/browserPanelStorage'
import type { AppState } from './appStore.types'

/**
 * 内置浏览器面板（全局一层，App 壳层挂载；Code 页额外提供「第三列」停靠槽位）。
 *
 * 状态分区：
 * - 显隐 / 共享标签 / 最近访问：全局共享，标签与历史落 localStorage；
 * - 几何（形态、停靠宽度、悬浮矩形）：**全局一份**，落 localStorage——面板是全局悬浮层，
 *   宽度/高度/位置不应该随项目变；进 store 是因为 Code 页（提供第三列轨道）和 App 壳层
 *   面板要读同一份数据；
 * - `browserPanelDockRect`：Code 页第三列槽位的实时视口矩形（不在 Code 页时为 null，
 *   面板自动退回悬浮形态）。纯运行时态，不持久化。
 */

export type BrowserPanelActionsSlice = Pick<
  AppState,
  | 'browserPanelVisible'
  | 'browserPanelTabs'
  | 'browserPanelActiveTabId'
  | 'browserPanelHistory'
  | 'browserPanelGeometry'
  | 'browserPanelDockRect'
  | 'browserPanelCanDock'
  | 'toggleBrowserPanel'
  | 'setBrowserPanelVisible'
  | 'openBrowserUrlInPanel'
  | 'openBrowserPanelTab'
  | 'closeBrowserPanelTab'
  | 'setActiveBrowserPanelTab'
  | 'updateBrowserPanelTab'
  | 'removeBrowserPanelHistoryEntry'
  | 'setBrowserPanelMode'
  | 'setBrowserPanelDockWidth'
  | 'setBrowserPanelFloatRect'
  | 'setBrowserPanelDockRect'
  | 'setBrowserPanelCanDock'
  | 'browserPanelDockFlush'
  | 'setBrowserPanelDockFlush'
>

/** 首次启动：读持久化的共享标签；没有历史时留空，由第一次打开面板时创建空白标签。 */
function initialBrowserPanelTabs(): BrowserPanelTab[] {
  return readBrowserPanelTabs()
}

function initialBrowserPanelActiveTabId(tabs: readonly BrowserPanelTab[]): string | null {
  const saved = readBrowserPanelActiveTabId()
  if (saved && tabs.some((tab) => tab.id === saved)) return saved
  return tabs[0]?.id ?? null
}

function readViewport(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight }
}

const initialTabs = initialBrowserPanelTabs()

/** 持久化唯一出口：任何改动 tab 列表的动作都从这里落盘，避免多处写盘不一致。 */
function persistTabs(tabs: readonly BrowserPanelTab[], activeTabId: string | null): void {
  writeBrowserPanelTabs(tabs)
  writeBrowserPanelActiveTabId(activeTabId)
}

/** 几何防抖合并：拖动/resize 期间的高频变更只落一次 localStorage；退出前再补写一次。 */
let geometryPersistTimer: number | null = null
let latestGeometry: BrowserPanelGeometry | null = null

function persistGeometry(geometry: BrowserPanelGeometry): void {
  latestGeometry = geometry
  if (geometryPersistTimer != null) window.clearTimeout(geometryPersistTimer)
  geometryPersistTimer = window.setTimeout(() => {
    geometryPersistTimer = null
    if (latestGeometry) writeBrowserPanelGeometry(latestGeometry)
  }, 220)
}

/** 关窗/切走前把防抖窗口内未落盘的几何补写一次，避免「拖完就关」丢尺寸。 */
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (geometryPersistTimer != null) {
      window.clearTimeout(geometryPersistTimer)
      geometryPersistTimer = null
    }
    if (latestGeometry) writeBrowserPanelGeometry(latestGeometry)
  })
}

export const createBrowserPanelSlice: StateCreator<AppState, [], [], BrowserPanelActionsSlice> = (set, get) => ({
  browserPanelVisible: false,
  browserPanelTabs: initialTabs,
  browserPanelActiveTabId: initialBrowserPanelActiveTabId(initialTabs),
  browserPanelHistory: readBrowserPanelHistory(),
  browserPanelGeometry: readBrowserPanelGeometry(readViewport()),
  browserPanelDockRect: null,
  browserPanelCanDock: false,
  browserPanelDockFlush: false,

  toggleBrowserPanel: () => {
    const state = get()
    if (state.browserPanelVisible) {
      set({ browserPanelVisible: false })
      return
    }
    // 打开时没有标签：补一个空白标签，避免面板只剩空态。
    if (state.browserPanelTabs.length === 0) {
      const tab = createBrowserPanelTab()
      persistTabs([tab], tab.id)
      set({ browserPanelVisible: true, browserPanelTabs: [tab], browserPanelActiveTabId: tab.id })
      return
    }
    set({ browserPanelVisible: true })
  },

  setBrowserPanelVisible: (visible) => {
    if (visible && get().browserPanelTabs.length === 0) {
      get().toggleBrowserPanel()
      return
    }
    set({ browserPanelVisible: visible })
  },

  /**
   * 在面板里打开地址（HTML 预览的「在浏览器面板打开」、正文链接、地址栏共用）。
   * newTab=false 时复用当前标签；地址非法（非 http/https）时静默忽略。
   */
  openBrowserUrlInPanel: (url, options) => {
    const normalized = normalizeBrowserUrlInput(url)
    if (!normalized) return
    const history = recordBrowserPanelHistory(normalized)
    if (options?.newTab) {
      get().openBrowserPanelTab(normalized)
      return
    }
    const { browserPanelTabs, browserPanelActiveTabId } = get()
    const target = browserPanelTabs.find((tab) => tab.id === browserPanelActiveTabId) ?? browserPanelTabs[0]
    if (!target) {
      const tab = createBrowserPanelTab(normalized)
      const tabs = [tab]
      persistTabs(tabs, tab.id)
      set({ browserPanelVisible: true, browserPanelTabs: tabs, browserPanelActiveTabId: tab.id, browserPanelHistory: history })
      return
    }
    const tabs = browserPanelTabs.map((tab) => (tab.id === target.id ? { ...tab, url: normalized, title: '' } : tab))
    persistTabs(tabs, target.id)
    set({ browserPanelVisible: true, browserPanelTabs: tabs, browserPanelActiveTabId: target.id, browserPanelHistory: history })
  },

  openBrowserPanelTab: (url) => {
    const current = get().browserPanelTabs
    const normalized = url ? normalizeBrowserUrlInput(url) : ''
    // 超过上限时挤掉最旧的标签，保证标签条不无限增长。
    const overflow = current.length >= BROWSER_PANEL_MAX_TABS ? current.slice(current.length - (BROWSER_PANEL_MAX_TABS - 1)) : current
    const tab = createBrowserPanelTab(normalized)
    const tabs = [...overflow, tab]
    persistTabs(tabs, tab.id)
    set({ browserPanelVisible: true, browserPanelTabs: tabs, browserPanelActiveTabId: tab.id, browserPanelHistory: normalized ? recordBrowserPanelHistory(normalized) : get().browserPanelHistory })
  },

  closeBrowserPanelTab: (tabId) => {
    const { browserPanelTabs, browserPanelActiveTabId } = get()
    const index = browserPanelTabs.findIndex((tab) => tab.id === tabId)
    if (index === -1) return
    const tabs = browserPanelTabs.filter((tab) => tab.id !== tabId)
    if (tabs.length === 0) {
      // 关掉最后一个标签 = 面板恢复空态，但不自动收起面板（用户可能马上开新标签）。
      persistTabs([], null)
      set({ browserPanelTabs: [], browserPanelActiveTabId: null })
      return
    }
    const nextActiveId = browserPanelActiveTabId === tabId ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : browserPanelActiveTabId
    persistTabs(tabs, nextActiveId)
    set({ browserPanelTabs: tabs, browserPanelActiveTabId: nextActiveId })
  },

  setActiveBrowserPanelTab: (tabId) => {
    const { browserPanelTabs } = get()
    if (!browserPanelTabs.some((tab) => tab.id === tabId)) return
    persistTabs(browserPanelTabs, tabId)
    set({ browserPanelActiveTabId: tabId })
  },

  /**
   * 访客页面回报标题 / 真实地址（含 SPA 路由）：只更新标签，不触发再次导航。
   * `recordHistory: false` 用于 pushState 类跳转——地址要记住，但不该刷满「最近访问」。
   */
  updateBrowserPanelTab: (tabId, patch, options) => {
    const { browserPanelTabs, browserPanelActiveTabId, browserPanelHistory } = get()
    const current = browserPanelTabs.find((tab) => tab.id === tabId)
    if (!current) return
    const url = typeof patch.url === 'string' && patch.url.trim() ? patch.url.trim() : current.url
    const title = typeof patch.title === 'string' ? patch.title.slice(0, 240) : current.title
    if (url === current.url && title === current.title) return
    const tabs = browserPanelTabs.map((tab) => (tab.id === tabId ? { ...tab, url, title } : tab))
    const shouldRecord = url !== current.url && options?.recordHistory !== false
    const history = shouldRecord ? recordBrowserPanelHistory(url) : browserPanelHistory
    persistTabs(tabs, browserPanelActiveTabId)
    set({ browserPanelTabs: tabs, browserPanelHistory: history })
  },

  /** 删除单条最近访问记录（不关闭已打开的标签）。 */
  removeBrowserPanelHistoryEntry: (url) => {
    set({ browserPanelHistory: removeHistoryEntry(url) })
  },

  setBrowserPanelMode: (mode: BrowserPanelMode) => {
    const geometry = get().browserPanelGeometry
    if (geometry.mode === mode) return
    const next = { ...geometry, mode }
    set({ browserPanelGeometry: next })
    persistGeometry(next)
  },

  setBrowserPanelDockWidth: (width) => {
    const geometry = get().browserPanelGeometry
    const next = clampBrowserPanelDockWidth(width)
    if (geometry.dockWidth === next) return
    const updated = { ...geometry, dockWidth: next }
    set({ browserPanelGeometry: updated })
    persistGeometry(updated)
  },

  setBrowserPanelFloatRect: (rect: BrowserPanelRect) => {
    const geometry = get().browserPanelGeometry
    const next = clampBrowserPanelFloatRect(rect, readViewport())
    const current = geometry.floatRect
    if (current.x === next.x && current.y === next.y && current.width === next.width && current.height === next.height) return
    const updated = { ...geometry, floatRect: next }
    set({ browserPanelGeometry: updated })
    persistGeometry(updated)
  },

  /** Code 页第三列槽位矩形；离开 Code 页时置 null，面板自动退回悬浮。 */
  setBrowserPanelDockRect: (rect) => {
    const current = get().browserPanelDockRect
    if (!rect) {
      if (current) set({ browserPanelDockRect: null })
      return
    }
    if (current && Math.abs(current.x - rect.x) < 1 && Math.abs(current.y - rect.y) < 1 && Math.abs(current.width - rect.width) < 1 && Math.abs(current.height - rect.height) < 1) return
    set({ browserPanelDockRect: rect })
  },

  /** Code 页（且非窄视口）标记可停靠；其它页面 false，面板只能悬浮。 */
  setBrowserPanelCanDock: (canDock) => {
    if (get().browserPanelCanDock !== canDock) set({ browserPanelCanDock: canDock })
  },

  /** 零间距布局（componentGapDistance=0）：停靠面板只保留外侧圆角，与编辑器拼接。 */
  setBrowserPanelDockFlush: (flush) => {
    if (get().browserPanelDockFlush !== flush) set({ browserPanelDockFlush: flush })
  },
})
