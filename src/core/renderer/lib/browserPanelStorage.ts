import type { BrowserPanelGuestRect } from '../../shared/browserPanel/types'
import { type BrowserPanelGeometry, type BrowserPanelTab, type BrowserPanelViewport, normalizeBrowserPanelGeometry, normalizeBrowserPanelTabs } from './browserPanelModel'

/**
 * 内置浏览器面板的 renderer 侧持久化（localStorage）。
 *
 * 分层约定：tab 列表全局共享（跨项目/跨页面同一套标签），几何按项目记忆。
 * 存储失败一律静默降级为默认值——沿用 Code 页 HTML 预览 URL 历史的既有做法。
 */

const TABS_STORAGE_KEY = 'yyc-workbench.browser-panel.tabs'
const ACTIVE_TAB_STORAGE_KEY = 'yyc-workbench.browser-panel.active-tab'
const GEOMETRY_STORAGE_KEY = 'yyc-workbench.browser-panel.geometry'
const HISTORY_STORAGE_KEY = 'yyc-workbench.browser-panel.history'
const GROUP_STORAGE_KEY = 'yyc-workbench.browser-panel.group'
const EXPANDED_GROUPS_STORAGE_KEY = 'yyc-workbench.browser-panel.expanded-groups'

export const BROWSER_PANEL_HISTORY_LIMIT = 12

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 持久化是 best-effort；配额满或隐私模式失败时不影响面板使用。
  }
}

export function readBrowserPanelTabs(): BrowserPanelTab[] {
  return normalizeBrowserPanelTabs(readJson(TABS_STORAGE_KEY))
}

export function writeBrowserPanelTabs(tabs: readonly BrowserPanelTab[]): void {
  writeJson(TABS_STORAGE_KEY, tabs)
}

export function readBrowserPanelActiveTabId(): string | null {
  try {
    const raw = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY)
    return raw && raw.trim() ? raw : null
  } catch {
    return null
  }
}

/** 面板分组：'user' 或项目 id；写入失败时静默沿用上次。 */
export function readBrowserPanelGroup(): string {
  try {
    const raw = localStorage.getItem(GROUP_STORAGE_KEY)
    return raw && raw.trim() ? raw : 'user'
  } catch {
    return 'user'
  }
}

export function writeBrowserPanelGroup(group: string): void {
  try {
    localStorage.setItem(GROUP_STORAGE_KEY, group)
  } catch {
    // best-effort。
  }
}

/**
 * 内嵌标签条按分组展开的记忆：只记住用户手动展开/收起的组，
 * 没有记录时由面板按可用宽度自动决定（够宽就全展开）。
 */
export function readBrowserPanelExpandedGroups(): string[] {
  const raw = readJson(EXPANDED_GROUPS_STORAGE_KEY)
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const groups: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const value = entry.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    groups.push(value)
  }
  return groups
}

export function writeBrowserPanelExpandedGroups(groups: readonly string[]): void {
  writeJson(EXPANDED_GROUPS_STORAGE_KEY, groups)
}

export function writeBrowserPanelActiveTabId(tabId: string | null): void {
  try {
    if (tabId) localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tabId)
    else localStorage.removeItem(ACTIVE_TAB_STORAGE_KEY)
  } catch {
    // 同上：best-effort。
  }
}

export function readBrowserPanelHistory(): string[] {
  const raw = readJson(HISTORY_STORAGE_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).slice(0, BROWSER_PANEL_HISTORY_LIMIT)
}

/** 移除单条最近访问记录（面板历史条目上的删除按钮）。 */
export function removeBrowserPanelHistoryEntry(url: string): string[] {
  const next = readBrowserPanelHistory().filter((entry) => entry !== url)
  writeJson(HISTORY_STORAGE_KEY, next)
  return next
}

/** 最近访问地址入栈：去重前置，超出上限截断。 */
export function recordBrowserPanelHistory(url: string): string[] {
  const value = url.trim()
  const current = readBrowserPanelHistory()
  if (!value) return current
  const next = [value, ...current.filter((entry) => entry !== value)].slice(0, BROWSER_PANEL_HISTORY_LIMIT)
  writeJson(HISTORY_STORAGE_KEY, next)
  return next
}

type GeometryRecord = Record<string, unknown>

/**
 * 几何全局一份：面板是全局悬浮层，「悬浮宽度/高度/位置」不应该随项目变。
 * 旧版本按项目存过一份 map（键是 projectId），读到那种形状时归一化会回落默认值。
 */
export function readBrowserPanelGeometry(viewport: BrowserPanelViewport): BrowserPanelGeometry {
  const raw = readJson(GEOMETRY_STORAGE_KEY)
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) && typeof (raw as GeometryRecord).floatRect === 'object' ? raw : null
  return normalizeBrowserPanelGeometry(value, viewport)
}

export function writeBrowserPanelGeometry(geometry: BrowserPanelGeometry): void {
  writeJson(GEOMETRY_STORAGE_KEY, geometry)
}

const SYNC_STORAGE_KEYS = new Set([TABS_STORAGE_KEY, ACTIVE_TAB_STORAGE_KEY, GROUP_STORAGE_KEY, HISTORY_STORAGE_KEY])

const CARD_BOUNDS_STORAGE_KEY = 'yyc-workbench.browser-card.bounds'

/**
 * 顶层卡片窗的位置/尺寸（全局一份）。
 * 主进程拿不到 renderer 的 localStorage：窗口创建前由主窗口把这份矩形回灌给主进程，
 * 窗口移动/缩放后再由主进程广播回来落盘。
 */
export function readBrowserCardBounds(): BrowserPanelGuestRect | null {
  const raw = readJson(CARD_BOUNDS_STORAGE_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const { x, y, width, height } = record
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null
  if (![x, y, width, height].every((value) => Number.isFinite(value)) || width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

export function writeBrowserCardBounds(bounds: BrowserPanelGuestRect): void {
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every((value) => Number.isFinite(value))) return
  if (bounds.width <= 0 || bounds.height <= 0) return
  writeJson(CARD_BOUNDS_STORAGE_KEY, {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  })
}

const CARD_PINNED_STORAGE_KEY = 'yyc-workbench.browser-card.pinned'

/** 顶层卡片窗的置顶档（全局一份）；没有记录时返回 null，由主进程按默认置顶开窗。 */
export function readBrowserCardPinned(): boolean | null {
  const raw = readJson(CARD_PINNED_STORAGE_KEY)
  return typeof raw === 'boolean' ? raw : null
}

export function writeBrowserCardPinned(pinned: boolean): void {
  writeJson(CARD_PINNED_STORAGE_KEY, pinned)
}

/**
 * 跨窗口同步：主窗口与应用内面板、顶层卡片窗各持一份 store，
 * 标签/分组/最近访问落 localStorage；storage 事件只发给「其他」同源窗口，写者不回调，天然无回环。
 */
export function subscribeBrowserPanelStorage(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || !SYNC_STORAGE_KEYS.has(event.key)) return
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
