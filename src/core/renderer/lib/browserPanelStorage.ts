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
