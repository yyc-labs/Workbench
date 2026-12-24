import type { StateCreator } from 'zustand'
import { BROWSER_PANEL_ANNOTATIONS_PER_TAB_MAX, type BrowserPanelAnnotation } from '../../shared/browserPanel/annotation'
import type { BrowserPanelDownloadEvent, BrowserPanelViewMode, BrowserPanelViewState } from '../../shared/browserPanel/types'
import { type BrowserPanelViewModeRules, browserPanelViewModeHostname, resolveBrowserPanelViewMode } from '../../shared/browserPanel/viewMode'
import { isAgentThreadBusy } from '../lib/agentRuntimeState'
import {
  BROWSER_PANEL_MAX_TABS,
  type BrowserPanelGeometry,
  type BrowserPanelGroup,
  type BrowserPanelMode,
  type BrowserPanelRect,
  type BrowserPanelTab,
  browserPanelTabGroup,
  browserPanelTabViewMode,
  clampBrowserPanelDockWidth,
  clampBrowserPanelFloatRect,
  createBrowserPanelTab,
  normalizeBrowserUrlInput,
  pickActiveAfterTabClose,
  reorderBrowserPanelTabs,
  shouldFollowBrowserPanelActivity,
} from '../lib/browserPanelModel'
import type { BrowserSearchEngine } from '../lib/browserPanelSearch'
import {
  addBrowserPanelFavorite as addFavorite,
  readBrowserPanelActiveTabId,
  readBrowserPanelFavorites,
  readBrowserPanelGeometry,
  readBrowserPanelGroup,
  readBrowserPanelHistory,
  readBrowserPanelSearchEngine,
  readBrowserPanelTabs,
  readBrowserPanelViewModeRules,
  recordBrowserPanelHistory,
  removeBrowserPanelFavorite as removeFavorite,
  removeBrowserPanelHistoryEntry as removeHistoryEntry,
  setBrowserPanelDomainViewMode,
  writeBrowserPanelActiveTabId,
  writeBrowserPanelGeometry,
  writeBrowserPanelGroup,
  writeBrowserPanelSearchEngine,
  writeBrowserPanelTabs,
} from '../lib/browserPanelStorage'
import { readBrowserPanelViewport } from '../lib/browserPanelViewport'
import type { AppState } from './appStore.types'

/**
 * 内置浏览器面板（全局一层，App 壳层挂载；Code 页额外提供「第三列」停靠槽位）。
 *
 * 状态分区：
 * - 显隐 / 共享标签 / 最近访问：全局共享，标签与历史落 localStorage；
 * - 标签带 owner（user/agent）与 projectId：面板按「用户 / 各项目」分组展示；
 * - 视图运行态（地址/标题/前进后退/加载状态）不持久化，由主进程事件回填；
 * - 几何全局一份；`browserPanelDockRect` 是页面第三列槽位的实时视口矩形。
 */

export type BrowserPanelActionsSlice = Pick<
  AppState,
  | 'browserPanelVisible'
  | 'browserPanelCardOpen'
  | 'browserPanelFullscreen'
  | 'browserPanelImmersive'
  | 'browserPanelTabs'
  | 'browserPanelActiveTabId'
  | 'browserPanelHistory'
  | 'browserPanelFavorites'
  | 'addBrowserPanelFavorite'
  | 'removeBrowserPanelFavorite'
  | 'reorderBrowserPanelTab'
  | 'browserPanelSearchEngine'
  | 'setBrowserPanelSearchEngine'
  | 'browserPanelViewModeRules'
  | 'browserPanelSwitchingViewModeTabId'
  | 'setBrowserPanelTabViewMode'
  | 'setBrowserPanelDomainViewMode'
  | 'browserPanelGeometry'
  | 'browserPanelDockRect'
  | 'browserPanelCanDock'
  | 'browserPanelGroup'
  | 'browserPanelViewStates'
  | 'browserPanelFocusThreadId'
  | 'browserPanelCardAgentThreadId'
  | 'browserPanelAnnotations'
  | 'browserPanelAnnotatingTabId'
  | 'browserPanelDownloads'
  | 'applyBrowserPanelDownload'
  | 'syncBrowserPanelDownloads'
  | 'clearFinishedBrowserPanelDownloads'
  | 'addBrowserPanelAnnotation'
  | 'removeBrowserPanelAnnotation'
  | 'updateBrowserPanelAnnotation'
  | 'dropBrowserPanelAnnotation'
  | 'clearBrowserPanelAnnotations'
  | 'setBrowserPanelAnnotatingTabId'
  | 'startBrowserPanelFocus'
  | 'stopBrowserPanelFocus'
  | 'applyBrowserPanelAgentActivity'
  | 'openAgentTabInBrowserCard'
  | 'toggleBrowserPanel'
  | 'setBrowserPanelVisible'
  | 'setBrowserPanelFullscreen'
  | 'syncBrowserPanelFullscreen'
  | 'setBrowserPanelImmersive'
  | 'applyBrowserPanelCardState'
  | 'syncBrowserPanelStoreFromStorage'
  | 'openBrowserUrlInPanel'
  | 'openBrowserPanelTab'
  | 'closeBrowserPanelTab'
  | 'closeBrowserPanelGroupTabs'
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
  | 'browserPanelRailDockAvailable'
  | 'setBrowserPanelRailDockAvailable'
  | 'setBrowserPanelGroup'
  | 'applyBrowserPanelViewState'
  | 'removeBrowserPanelViewState'
  | 'upsertBrowserPanelTabRecord'
  | 'removeBrowserPanelTabRecord'
  | 'revealBrowserPanelTab'
>

function initialBrowserPanelTabs(): BrowserPanelTab[] {
  return readBrowserPanelTabs()
}

function pickActiveInGroup(tabs: readonly BrowserPanelTab[], group: BrowserPanelGroup, preferred: string | null): string | null {
  if (preferred) {
    const preferredTab = tabs.find((tab) => tab.id === preferred)
    if (preferredTab && browserPanelTabGroup(preferredTab) === group) return preferredTab.id
  }
  return tabs.find((tab) => browserPanelTabGroup(tab) === group)?.id ?? null
}

function initialBrowserPanelGroup(tabs: readonly BrowserPanelTab[]): BrowserPanelGroup {
  const saved = readBrowserPanelGroup()
  if (saved === 'user' || tabs.some((tab) => tab.owner === 'agent' && tab.projectId === saved)) return saved
  return 'user'
}

function initialBrowserPanelActiveTabId(tabs: readonly BrowserPanelTab[], group: BrowserPanelGroup): string | null {
  const saved = readBrowserPanelActiveTabId()
  if (saved) {
    const tab = tabs.find((item) => item.id === saved)
    if (tab && browserPanelTabGroup(tab) === group) return saved
  }
  return pickActiveInGroup(tabs, group, null)
}

const BROWSER_PANEL_DOWNLOADS_MAX = 30

/** 跨域名导航时按域名规则重算引擎；同域名内跳转保留用户当前标签的选择。 */
function resolveViewModeOnNavigate(previous: BrowserPanelTab, nextUrl: string, rules: BrowserPanelViewModeRules): BrowserPanelViewMode | undefined {
  if (previous.owner === 'agent') return undefined
  const previousHost = browserPanelViewModeHostname(previous.url)
  const nextHost = browserPanelViewModeHostname(nextUrl)
  if (previousHost && previousHost === nextHost) return previous.viewMode
  return resolveBrowserPanelViewMode(nextUrl, rules) === 'webview' ? 'webview' : undefined
}

const initialTabs = initialBrowserPanelTabs()
const initialGroup = initialBrowserPanelGroup(initialTabs)

/** 卡片窗打开前的面板显隐：卡片收起时按它恢复，避免把用户原本开着的面板吞掉。 */
let visibleBeforeBrowserCard = false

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
  browserPanelCardOpen: false,
  browserPanelFullscreen: false,
  browserPanelImmersive: false,
  browserPanelTabs: initialTabs,
  browserPanelActiveTabId: initialBrowserPanelActiveTabId(initialTabs, initialGroup),
  browserPanelHistory: readBrowserPanelHistory(),
  browserPanelFavorites: readBrowserPanelFavorites(),
  browserPanelSearchEngine: readBrowserPanelSearchEngine(),
  browserPanelViewModeRules: readBrowserPanelViewModeRules(),
  browserPanelSwitchingViewModeTabId: null,
  browserPanelGeometry: readBrowserPanelGeometry(readBrowserPanelViewport()),
  browserPanelDockRect: null,
  browserPanelCanDock: false,
  browserPanelDockFlush: false,
  browserPanelRailDockAvailable: false,
  browserPanelGroup: initialGroup,
  browserPanelViewStates: {},
  browserPanelFocusThreadId: null,
  browserPanelCardAgentThreadId: null,
  browserPanelAnnotations: {},
  browserPanelAnnotatingTabId: null,
  browserPanelDownloads: [],

  applyBrowserPanelDownload: (download: BrowserPanelDownloadEvent) => {
    const current = get().browserPanelDownloads
    const exists = current.some((item) => item.id === download.id)
    const next = exists ? current.map((item) => (item.id === download.id ? download : item)) : [download, ...current]
    set({ browserPanelDownloads: next.slice(0, BROWSER_PANEL_DOWNLOADS_MAX) })
  },

  syncBrowserPanelDownloads: (downloads) => {
    set({ browserPanelDownloads: downloads.slice(0, BROWSER_PANEL_DOWNLOADS_MAX) })
  },

  clearFinishedBrowserPanelDownloads: () => {
    const next = get().browserPanelDownloads.filter((item) => item.state === 'progressing')
    if (next.length === get().browserPanelDownloads.length) return
    set({ browserPanelDownloads: next })
  },

  setBrowserPanelAnnotatingTabId: (tabId) => {
    if (get().browserPanelAnnotatingTabId === tabId) return
    set({ browserPanelAnnotatingTabId: tabId })
  },

  addBrowserPanelAnnotation: (annotation) => {
    const current = get().browserPanelAnnotations
    const list = current[annotation.tabId] ?? []
    if (list.some((item) => item.id === annotation.id)) return
    // 同一标签最多保留最新 N 条：更早的标注在页面里也已不存在（主进程同步清掉了标记）。
    const next = [...list, annotation].slice(-BROWSER_PANEL_ANNOTATIONS_PER_TAB_MAX)
    set({ browserPanelAnnotations: { ...current, [annotation.tabId]: next } })
  },

  /**
   * 用户删一条标注：主进程是权威（它删完会广播 removed），本地先乐观移除；
   * 主进程的 removed 事件再由 dropBrowserPanelAnnotation 幂等落地。
   */
  removeBrowserPanelAnnotation: (tabId, annotationId) => {
    get().dropBrowserPanelAnnotation(tabId, annotationId)
    void window.electronAPI?.removeBrowserAnnotation(tabId, annotationId).catch(() => undefined)
  },

  /** 主进程改了一条标注（页内气泡改备注）：直接用新对象覆盖本地镜像，顺序不变。 */
  updateBrowserPanelAnnotation: (annotation) => {
    const current = get().browserPanelAnnotations
    const list = current[annotation.tabId]
    if (!list?.some((item) => item.id === annotation.id)) return
    set({ browserPanelAnnotations: { ...current, [annotation.tabId]: list.map((item) => (item.id === annotation.id ? annotation : item)) } })
  },

  /** 只改本地列表：主进程已经删过了（自己的回执或另一个窗口删的），不再回打 IPC。 */
  dropBrowserPanelAnnotation: (tabId, annotationId) => {
    const current = get().browserPanelAnnotations
    const list = current[tabId]
    if (!list?.some((item) => item.id === annotationId)) return
    const next = list.filter((item) => item.id !== annotationId)
    const annotations: Record<string, BrowserPanelAnnotation[]> = { ...current }
    if (next.length === 0) delete annotations[tabId]
    else annotations[tabId] = next
    set({ browserPanelAnnotations: annotations })
  },

  clearBrowserPanelAnnotations: (tabId) => {
    const current = get().browserPanelAnnotations
    if (!current[tabId]) return
    const annotations = { ...current }
    delete annotations[tabId]
    set({ browserPanelAnnotations: annotations })
  },

  startBrowserPanelFocus: (threadId, tabId) => {
    if (!threadId) return
    set({ browserPanelFocusThreadId: threadId })
    if (tabId) get().setActiveBrowserPanelTab(tabId)
  },

  stopBrowserPanelFocus: () => {
    if (get().browserPanelFocusThreadId !== null) set({ browserPanelFocusThreadId: null })
  },

  applyBrowserPanelAgentActivity: (activity) => {
    const state = get()
    const targetTabId = shouldFollowBrowserPanelActivity({
      panelVisible: state.browserPanelVisible,
      autoFocusPanel: state.localAgentConfig.browser.autoFocusPanel !== false,
      focusThreadId: state.browserPanelFocusThreadId,
      tabs: state.browserPanelTabs,
      activeTabId: state.browserPanelActiveTabId,
      activity,
    })
    if (!targetTabId) return
    state.setActiveBrowserPanelTab(targetTabId)
  },

  openAgentTabInBrowserCard: (tabId, options) => {
    const state = get()
    const tab = state.browserPanelTabs.find((item) => item.id === tabId)
    if (!tab) return
    state.setActiveBrowserPanelTab(tabId)
    // 只有「看正在干活的会话」才自动取回；空闲时手动聚焦打开的窗由用户自己关。
    const threadId = tab.threadId ?? null
    const busy = threadId ? isAgentThreadBusy(state.agentRuntimeSessions, threadId) : false
    set({ browserPanelCardAgentThreadId: busy ? threadId : null })
    const chromeHeight = options?.chromeHeight
    void window.electronAPI?.openBrowserPanelCard({ pinned: false, tabId, ...(chromeHeight && chromeHeight > 0 ? { chromeHeight } : {}) }).catch(() => undefined)
  },

  toggleBrowserPanel: () => {
    const state = get()
    if (state.browserPanelVisible) {
      set({ browserPanelVisible: false })
      return
    }
    const groupTabs = state.browserPanelTabs.filter((tab) => browserPanelTabGroup(tab) === state.browserPanelGroup)
    if (state.browserPanelTabs.length === 0) {
      const tab = createBrowserPanelTab()
      persistTabs([tab], tab.id)
      writeBrowserPanelGroup('user')
      set({ browserPanelVisible: true, browserPanelTabs: [tab], browserPanelActiveTabId: tab.id, browserPanelGroup: 'user' })
      return
    }
    // 当前分组没有标签时回落到用户组，避免打开面板只看到空分组。
    if (groupTabs.length === 0) {
      const nextActive = state.browserPanelTabs.find((tab) => tab.owner === 'user')?.id ?? state.browserPanelTabs[0]?.id ?? null
      writeBrowserPanelGroup('user')
      set({ browserPanelVisible: true, browserPanelGroup: 'user', browserPanelActiveTabId: nextActive })
      if (nextActive) persistTabs(state.browserPanelTabs, nextActive)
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

  setBrowserPanelFullscreen: (fullscreen) => {
    if (!window.electronAPI) return
    // 只表达意图：真实状态由窗口的 enter/leave-full-screen 事件回填，两边不会错位。
    void window.electronAPI.setWindowFullscreen(fullscreen).catch(() => undefined)
  },

  syncBrowserPanelFullscreen: (fullscreen) => {
    const state = get()
    if (fullscreen) {
      if (!state.browserPanelFullscreen) set({ browserPanelFullscreen: true })
      return
    }
    // 窗口离开全屏时「只看网页」也自动失效：无头部本身就是全屏的一层（不单独记忆）。
    if (!state.browserPanelFullscreen && !state.browserPanelImmersive) return
    set({ browserPanelFullscreen: false, browserPanelImmersive: false })
  },

  setBrowserPanelImmersive: (immersive) => {
    if (get().browserPanelImmersive === immersive) return
    set({ browserPanelImmersive: immersive })
  },

  applyBrowserPanelCardState: (event) => {
    if (event.open) {
      if (get().browserPanelCardOpen) return
      visibleBeforeBrowserCard = get().browserPanelVisible
      // 卡片是「同一台浏览器」的系统级顶层形态：应用内面板让位，视图由卡片窗接管。
      set({ browserPanelCardOpen: true, browserPanelVisible: false })
      return
    }
    if (!get().browserPanelCardOpen) return
    set({ browserPanelCardOpen: false, browserPanelVisible: event.restoreVisible === true || visibleBeforeBrowserCard, browserPanelCardAgentThreadId: null })
    visibleBeforeBrowserCard = false
  },

  syncBrowserPanelStoreFromStorage: () => {
    const tabs = readBrowserPanelTabs()
    const savedGroup = readBrowserPanelGroup()
    const group = savedGroup === 'user' || tabs.some((tab) => browserPanelTabGroup(tab) === savedGroup) ? savedGroup : 'user'
    const savedActive = readBrowserPanelActiveTabId()
    const activeTabId = savedActive && tabs.some((tab) => tab.id === savedActive && browserPanelTabGroup(tab) === group) ? savedActive : pickActiveInGroup(tabs, group, null)
    const viewStates = get().browserPanelViewStates
    const nextViewStates: AppState['browserPanelViewStates'] = {}
    for (const tab of tabs) {
      if (viewStates[tab.id]) nextViewStates[tab.id] = viewStates[tab.id]
    }
    // 另一个窗口（顶层卡片窗）改了标签/分组：属于用户接管浏览器，退出「聚焦」跟随。
    set({
      browserPanelTabs: tabs,
      browserPanelActiveTabId: activeTabId,
      browserPanelGroup: group,
      browserPanelHistory: readBrowserPanelHistory(),
      browserPanelFavorites: readBrowserPanelFavorites(),
      browserPanelSearchEngine: readBrowserPanelSearchEngine(),
      browserPanelViewModeRules: readBrowserPanelViewModeRules(),
      browserPanelViewStates: nextViewStates,
      browserPanelFocusThreadId: null,
    })
  },

  openBrowserUrlInPanel: (url, options) => {
    const normalized = normalizeBrowserUrlInput(url, { allowFile: options?.allowFile })
    if (!normalized) return
    // 宿主发起打开地址属于用户接管浏览器：退出「聚焦」跟随（Agent 侧走主进程，不经这里）。
    get().stopBrowserPanelFocus()
    const history = recordBrowserPanelHistory(normalized)
    if (options?.newTab) {
      get().openBrowserPanelTab(url, undefined, { allowFile: options.allowFile })
      return
    }
    const { browserPanelTabs, browserPanelActiveTabId, browserPanelViewModeRules } = get()
    const active = browserPanelTabs.find((tab) => tab.id === browserPanelActiveTabId)
    // 空白标签就地打开：项目胶囊里新建的空 Agent 标签也要承接最近访问（双向互通）。
    // 已有页面的 Agent 标签不抢，改开/复用用户标签，避免打断 Agent 正在看的页面。
    const target = active && (active.owner === 'user' || !active.url) ? active : browserPanelTabs.find((tab) => tab.owner === 'user')
    if (!target) {
      const tab = createBrowserPanelTab(normalized, {}, { allowFile: options?.allowFile, viewModeRules: browserPanelViewModeRules })
      const tabs = [...browserPanelTabs, tab]
      persistTabs(tabs, tab.id)
      writeBrowserPanelGroup('user')
      set({ browserPanelVisible: true, browserPanelTabs: tabs, browserPanelActiveTabId: tab.id, browserPanelHistory: history, browserPanelGroup: 'user' })
      return
    }
    const targetGroup = browserPanelTabGroup(target)
    const viewMode = resolveViewModeOnNavigate(target, normalized, browserPanelViewModeRules)
    const tabs = browserPanelTabs.map((tab) => (tab.id === target.id ? { ...tab, url: normalized, title: '', viewMode } : tab))
    persistTabs(tabs, target.id)
    writeBrowserPanelGroup(targetGroup)
    set({ browserPanelVisible: true, browserPanelTabs: tabs, browserPanelActiveTabId: target.id, browserPanelHistory: history, browserPanelGroup: targetGroup })
  },

  openBrowserPanelTab: (url, meta, options) => {
    const current = get().browserPanelTabs
    const tab = createBrowserPanelTab(url ?? '', meta, { allowFile: options?.allowFile, viewModeRules: get().browserPanelViewModeRules })
    // 上限只挤掉最旧的用户标签：Agent 标签由 scope 自己管理，不能被用户新标签顶掉。
    let next = [...current, tab]
    if (next.filter((item) => item.owner === 'user').length > BROWSER_PANEL_MAX_TABS) {
      const excess = next.filter((item) => item.owner === 'user').length - BROWSER_PANEL_MAX_TABS
      const dropIds = new Set(
        next
          .filter((item) => item.owner === 'user' && item.id !== tab.id)
          .slice(0, excess)
          .map((item) => item.id),
      )
      next = next.filter((item) => !dropIds.has(item.id))
    }
    const group = browserPanelTabGroup(tab)
    persistTabs(next, tab.id)
    writeBrowserPanelGroup(group)
    set({
      browserPanelVisible: true,
      browserPanelTabs: next,
      browserPanelActiveTabId: tab.id,
      browserPanelGroup: group,
      browserPanelHistory: tab.url ? recordBrowserPanelHistory(tab.url) : get().browserPanelHistory,
    })
  },

  closeBrowserPanelTab: (tabId) => {
    const { browserPanelTabs, browserPanelActiveTabId, browserPanelViewStates } = get()
    const index = browserPanelTabs.findIndex((tab) => tab.id === tabId)
    if (index === -1) return
    void window.electronAPI?.closeBrowserPanelView(tabId).catch(() => undefined)
    // 标签没了，挂在它上面的标注与标注模式一并清掉。
    const annotations = { ...get().browserPanelAnnotations }
    delete annotations[tabId]
    const annotatingTabId = get().browserPanelAnnotatingTabId === tabId ? null : get().browserPanelAnnotatingTabId
    const tabs = browserPanelTabs.filter((tab) => tab.id !== tabId)
    const viewStates = { ...browserPanelViewStates }
    delete viewStates[tabId]
    if (tabs.length === 0) {
      persistTabs([], null)
      set({ browserPanelTabs: [], browserPanelActiveTabId: null, browserPanelViewStates: viewStates, browserPanelAnnotations: annotations, browserPanelAnnotatingTabId: annotatingTabId })
      return
    }
    let group = get().browserPanelGroup
    // 分组里最后一个标签被关掉：回落到用户组，别停在一个空的项目分组上。
    if (group !== 'user' && !tabs.some((item) => browserPanelTabGroup(item) === group)) {
      group = 'user'
      writeBrowserPanelGroup('user')
    }
    const nextActiveId = group !== get().browserPanelGroup || browserPanelActiveTabId === tabId ? pickActiveAfterTabClose(browserPanelTabs, group, tabId) : browserPanelActiveTabId
    persistTabs(tabs, nextActiveId)
    set({ browserPanelTabs: tabs, browserPanelActiveTabId: nextActiveId, browserPanelViewStates: viewStates, browserPanelGroup: group, browserPanelAnnotations: annotations, browserPanelAnnotatingTabId: annotatingTabId })
  },

  closeBrowserPanelGroupTabs: (group) => {
    const { browserPanelTabs, browserPanelActiveTabId, browserPanelViewStates, browserPanelGroup } = get()
    const removeIds = new Set(browserPanelTabs.filter((tab) => browserPanelTabGroup(tab) === group).map((tab) => tab.id))
    if (removeIds.size === 0) return
    for (const tabId of removeIds) void window.electronAPI?.closeBrowserPanelView(tabId).catch(() => undefined)
    const annotations = { ...get().browserPanelAnnotations }
    for (const tabId of removeIds) delete annotations[tabId]
    const annotatingTabId = get().browserPanelAnnotatingTabId && removeIds.has(get().browserPanelAnnotatingTabId as string) ? null : get().browserPanelAnnotatingTabId
    const tabs = browserPanelTabs.filter((tab) => !removeIds.has(tab.id))
    const viewStates = { ...browserPanelViewStates }
    for (const tabId of removeIds) delete viewStates[tabId]
    // 关掉的是当前项目分组：回落到用户组，别停在空分组上。
    const nextGroup = group !== 'user' && browserPanelGroup === group ? 'user' : browserPanelGroup
    const nextActiveId = browserPanelActiveTabId && !removeIds.has(browserPanelActiveTabId) ? browserPanelActiveTabId : pickActiveInGroup(tabs, nextGroup, null)
    persistTabs(tabs, nextActiveId)
    if (nextGroup !== browserPanelGroup) writeBrowserPanelGroup(nextGroup)
    set({ browserPanelTabs: tabs, browserPanelActiveTabId: nextActiveId, browserPanelViewStates: viewStates, browserPanelGroup: nextGroup, browserPanelAnnotations: annotations, browserPanelAnnotatingTabId: annotatingTabId })
  },

  setActiveBrowserPanelTab: (tabId) => {
    const { browserPanelTabs } = get()
    const tab = browserPanelTabs.find((item) => item.id === tabId)
    if (!tab) return
    const group = browserPanelTabGroup(tab)
    persistTabs(browserPanelTabs, tabId)
    if (group !== get().browserPanelGroup) writeBrowserPanelGroup(group)
    set({ browserPanelActiveTabId: tabId, browserPanelGroup: group })
  },

  updateBrowserPanelTab: (tabId, patch, options) => {
    const { browserPanelTabs, browserPanelActiveTabId, browserPanelHistory, browserPanelViewModeRules } = get()
    const current = browserPanelTabs.find((tab) => tab.id === tabId)
    if (!current) return
    const url = typeof patch.url === 'string' && patch.url.trim() ? patch.url.trim() : current.url
    const title = typeof patch.title === 'string' ? patch.title.slice(0, 240) : current.title
    const viewMode = url !== current.url ? resolveViewModeOnNavigate(current, url, browserPanelViewModeRules) : current.viewMode
    if (url === current.url && title === current.title && viewMode === current.viewMode) return
    const tabs = browserPanelTabs.map((tab) => (tab.id === tabId ? { ...tab, url, title, viewMode } : tab))
    const shouldRecord = url !== current.url && options?.recordHistory !== false
    const history = shouldRecord ? recordBrowserPanelHistory(url) : browserPanelHistory
    persistTabs(tabs, browserPanelActiveTabId)
    set({ browserPanelTabs: tabs, browserPanelHistory: history })
  },

  removeBrowserPanelHistoryEntry: (url) => {
    set({ browserPanelHistory: removeHistoryEntry(url) })
  },

  addBrowserPanelFavorite: (url) => {
    const { links, added } = addFavorite(url)
    if (added) set({ browserPanelFavorites: links })
    return added
  },

  removeBrowserPanelFavorite: (url) => {
    set({ browserPanelFavorites: removeFavorite(url) })
  },

  reorderBrowserPanelTab: (tabId, targetId, side) => {
    const { browserPanelTabs, browserPanelActiveTabId } = get()
    const next = reorderBrowserPanelTabs(browserPanelTabs, tabId, targetId, side)
    if (next.every((tab, index) => tab.id === browserPanelTabs[index]?.id)) return
    persistTabs(next, browserPanelActiveTabId)
    set({ browserPanelTabs: next })
  },

  setBrowserPanelSearchEngine: (engine: BrowserSearchEngine) => {
    if (get().browserPanelSearchEngine === engine) return
    writeBrowserPanelSearchEngine(engine)
    set({ browserPanelSearchEngine: engine })
  },

  setBrowserPanelDomainViewMode: (hostname, mode) => {
    const rules = setBrowserPanelDomainViewMode(hostname, mode)
    set({ browserPanelViewModeRules: rules })
    // 同域名的其它标签也按新规则生效（主进程在下次 ensure 时重建宿主）。
    const { browserPanelTabs, browserPanelActiveTabId } = get()
    const targetHost = browserPanelViewModeHostname(hostname)
    const tabs = browserPanelTabs.map((tab) => {
      if (tab.owner !== 'user' || !targetHost || browserPanelViewModeHostname(tab.url) !== targetHost) return tab
      return { ...tab, viewMode: resolveBrowserPanelViewMode(tab.url, rules) === mode ? mode : undefined }
    })
    if (tabs.some((tab, index) => tab.viewMode !== browserPanelTabs[index].viewMode)) {
      persistTabs(tabs, browserPanelActiveTabId)
      set({ browserPanelTabs: tabs })
    }
  },

  setBrowserPanelTabViewMode: async (tabId, mode) => {
    const state = get()
    if (state.browserPanelSwitchingViewModeTabId) return false
    const tab = state.browserPanelTabs.find((item) => item.id === tabId)
    if (!tab || tab.owner !== 'user') return false
    const current = browserPanelTabViewMode(tab, state.browserPanelViewModeRules)
    if (current === mode && tab.viewMode === mode) return true
    const host = browserPanelViewModeHostname(tab.url)
    const previousViewMode = tab.viewMode
    const previousRules = state.browserPanelViewModeRules
    set({ browserPanelSwitchingViewModeTabId: tabId })
    try {
      const result = await window.electronAPI.setBrowserPanelViewMode(tabId, mode)
      if (!result) {
        set({ browserPanelSwitchingViewModeTabId: null })
        return false
      }
      const rules = host ? setBrowserPanelDomainViewMode(host, mode) : previousRules
      const tabs = get().browserPanelTabs.map((item) => (item.id === tabId ? { ...item, viewMode: mode } : item))
      persistTabs(tabs, get().browserPanelActiveTabId)
      set({ browserPanelTabs: tabs, browserPanelViewModeRules: rules, browserPanelSwitchingViewModeTabId: null })
      return true
    } catch {
      const tabs = get().browserPanelTabs.map((item) => (item.id === tabId ? { ...item, viewMode: previousViewMode } : item))
      persistTabs(tabs, get().browserPanelActiveTabId)
      set({ browserPanelTabs: tabs, browserPanelViewModeRules: previousRules, browserPanelSwitchingViewModeTabId: null })
      return false
    }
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

  setBrowserPanelFloatRect: (rect) => {
    const geometry = get().browserPanelGeometry
    const viewport = readBrowserPanelViewport()
    const next = clampBrowserPanelFloatRect(rect, viewport)
    // 用户摆放/拉伸时的视口：窗口后续缩放以它为基准重新贴边（随几何一起落 localStorage）。
    const floatViewport = { width: viewport.width, height: viewport.height }
    const current = geometry.floatRect
    const anchor = geometry.floatViewport
    if (current.x === next.x && current.y === next.y && current.width === next.width && current.height === next.height && anchor.width === floatViewport.width && anchor.height === floatViewport.height) return
    const updated = { ...geometry, floatRect: next, floatViewport }
    set({ browserPanelGeometry: updated })
    persistGeometry(updated)
  },

  setBrowserPanelDockRect: (rect) => {
    const current = get().browserPanelDockRect
    if (!rect) {
      if (current) set({ browserPanelDockRect: null })
      return
    }
    if (current && Math.abs(current.x - rect.x) < 1 && Math.abs(current.y - rect.y) < 1 && Math.abs(current.width - rect.width) < 1 && Math.abs(current.height - rect.height) < 1) return
    set({ browserPanelDockRect: rect })
  },

  setBrowserPanelCanDock: (canDock) => {
    if (get().browserPanelCanDock !== canDock) set({ browserPanelCanDock: canDock })
  },

  setBrowserPanelDockFlush: (flush) => {
    if (get().browserPanelDockFlush !== flush) set({ browserPanelDockFlush: flush })
  },

  setBrowserPanelRailDockAvailable: (available) => {
    if (get().browserPanelRailDockAvailable !== available) set({ browserPanelRailDockAvailable: available })
  },

  setBrowserPanelGroup: (group) => {
    if (get().browserPanelGroup === group) return
    writeBrowserPanelGroup(group)
    const { browserPanelTabs, browserPanelActiveTabId } = get()
    const nextActive = pickActiveInGroup(browserPanelTabs, group, browserPanelActiveTabId)
    if (nextActive !== browserPanelActiveTabId) persistTabs(browserPanelTabs, nextActive)
    set({ browserPanelGroup: group, browserPanelActiveTabId: nextActive })
  },

  applyBrowserPanelViewState: (state) => {
    const { browserPanelTabs, browserPanelViewStates } = get()
    const nextStates = { ...browserPanelViewStates, [state.tabId]: state }
    set({ browserPanelViewStates: nextStates })
    if (!state.url && !state.title) return
    const current = browserPanelTabs.find((tab) => tab.id === state.tabId)
    if (!current) return
    // about:blank 是建视图的临时页：不覆盖标签地址，也不写「最近访问」。
    const url = state.url && state.url !== 'about:blank' ? state.url : undefined
    if (!url && !state.title) return
    get().updateBrowserPanelTab(state.tabId, { ...(url ? { url } : {}), ...(state.title ? { title: state.title } : {}) }, { recordHistory: !state.inPage })
  },

  removeBrowserPanelViewState: (tabId) => {
    const current = get().browserPanelViewStates
    if (!current[tabId]) return
    const next = { ...current }
    delete next[tabId]
    set({ browserPanelViewStates: next })
  },

  upsertBrowserPanelTabRecord: (record) => {
    const { browserPanelTabs } = get()
    const exists = browserPanelTabs.find((tab) => tab.id === record.id)
    const viewMode = record.owner === 'user' && resolveBrowserPanelViewMode(record.url, get().browserPanelViewModeRules) === 'webview' ? ('webview' as const) : undefined
    const tab: BrowserPanelTab = {
      id: record.id,
      url: record.url,
      title: record.title,
      owner: record.owner,
      ...(record.projectId ? { projectId: record.projectId } : {}),
      ...(record.scopeId ? { scopeId: record.scopeId } : {}),
      ...(record.threadId ? { threadId: record.threadId } : {}),
      ...(viewMode ? { viewMode } : {}),
    }
    if (exists) {
      const same = exists.url === tab.url && exists.title === tab.title && exists.owner === tab.owner && exists.projectId === tab.projectId && exists.scopeId === tab.scopeId && exists.threadId === tab.threadId
      if (same) return
      const tabs = browserPanelTabs.map((item) => (item.id === record.id ? { ...item, url: tab.url, title: tab.title, owner: tab.owner, projectId: tab.projectId, scopeId: tab.scopeId, threadId: tab.threadId } : item))
      persistTabs(tabs, get().browserPanelActiveTabId)
      set({ browserPanelTabs: tabs })
      return
    }
    const tabs = [...browserPanelTabs, tab]
    persistTabs(tabs, get().browserPanelActiveTabId)
    set({ browserPanelTabs: tabs })
    // 用户标签里点出的新标签（target=_blank 等）直接切过去，与浏览器行为一致。
    if (tab.owner === 'user') get().setActiveBrowserPanelTab(tab.id)
  },

  removeBrowserPanelTabRecord: (tabId) => {
    get().closeBrowserPanelTab(tabId)
  },

  revealBrowserPanelTab: (tabId) => {
    const tab = get().browserPanelTabs.find((item) => item.id === tabId)
    if (!tab) return
    get().stopBrowserPanelFocus()
    get().setBrowserPanelVisible(true)
    set({ browserPanelVisible: true })
    get().setActiveBrowserPanelTab(tabId)
  },
})
