import type { BrowserPanelToggleAccelerator } from '../../shared/types'

/**
 * 内置浏览器面板（Code 页第三列 / 悬浮层）纯逻辑模型。
 *
 * 纯函数：不依赖 store / electron / DOM，便于单测。tab 列表是**全局共享**的，
 * 几何（第三列宽度、悬浮矩形）按项目记忆（见 lib/browserPanelStorage.ts）。
 */

export type BrowserPanelMode = 'docked' | 'floating'
/** 悬浮贴边方位：右键菜单「切换方向」直接落到四条边之一。 */
export type BrowserPanelEdge = 'top' | 'bottom' | 'left' | 'right'

export interface BrowserPanelTab {
  id: string
  /** 空字符串 = 新标签空白页（不创建 webview，避免加载无关站点）。 */
  url: string
  title: string
}

export interface BrowserPanelRect {
  x: number
  y: number
  width: number
  height: number
}

/** 单个项目的面板几何（不持久化 tab）。 */
export interface BrowserPanelGeometry {
  mode: BrowserPanelMode
  /** 停靠第三列宽度（px，clamp 到 [320, 900]）。 */
  dockWidth: number
  /** 悬浮矩形（视口坐标 px）。 */
  floatRect: BrowserPanelRect
}

export const BROWSER_PANEL_DOCK_WIDTH_MIN = 320
export const BROWSER_PANEL_DOCK_WIDTH_MAX = 900
export const BROWSER_PANEL_DOCK_WIDTH_DEFAULT = 460
export const BROWSER_PANEL_FLOAT_MIN_WIDTH = 340
export const BROWSER_PANEL_FLOAT_MIN_HEIGHT = 240
/** 悬浮贴边时占视口宽/高的比例。 */
export const BROWSER_PANEL_FLOAT_RATIO = 0.42
/** 视口留白：悬浮矩形始终保留该边距，避免完全贴死窗口边缘。 */
export const BROWSER_PANEL_VIEWPORT_PADDING = 12
export const BROWSER_PANEL_MAX_TABS = 12

let browserPanelTabSeed = 0

/** 新标签 id：时间戳 + 递增序号，避免同一毫秒内连续建 tab 撞 id。 */
export function createBrowserPanelTabId(): string {
  browserPanelTabSeed += 1
  return `tab-${Date.now().toString(36)}-${browserPanelTabSeed.toString(36)}`
}

/**
 * 地址输入归一化：只放行 http(s) 与 yyc-workbench（项目 HTML 预览）协议，
 * 其余（javascript:/file:/data: 等）一律返回空串，避免被当成可导航地址。
 */
export function normalizeBrowserUrlInput(raw: string): string {
  const value = raw.trim()
  if (!value) return ''
  if (/^(https?|yyc-workbench):\/\//i.test(value)) return value
  // 无协议但形如 host[:port]/path 的输入：先判主机名再判协议，否则 `localhost:5173`
  // 会被当成名为 `localhost` 的协议而被拒。
  const hostMatch = /^([\w.-]+|\[[0-9a-f:]+\])(?::(\d{2,5}))?(?:\/|$)/i.exec(value)
  if (hostMatch) {
    const host = hostMatch[1]
    const hasPort = Boolean(hostMatch[2])
    const isLocal = /^(localhost|127\.0\.0\.1)$/i.test(host) || host.startsWith('[')
    // 单段主机名补 .com（`deepseek` → `deepseek.com`）；本地地址、带端口的不补。
    const withSuffix = !isLocal && !hasPort && !host.includes('.') ? `${host}.com` : host
    return `${isLocal || hasPort ? 'http' : 'https'}://${withSuffix}${value.slice(host.length)}`
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return ''
  return `https://${value}`
}

/** 从 URL 里取展示用的主机名；解析失败时回落原串。 */
export function browserUrlHost(url: string): string {
  const value = url.trim()
  if (!value) return ''
  try {
    return new URL(value).host || value
  } catch {
    return value
  }
}

/** tab 展示标题：页面标题优先，其次主机名，最后回落空。 */
export function browserTabLabel(tab: BrowserPanelTab): string {
  const title = tab.title.trim()
  if (title) return title
  return browserUrlHost(tab.url)
}

export function createBrowserPanelTab(url = ''): BrowserPanelTab {
  return { id: createBrowserPanelTabId(), url: normalizeBrowserUrlInput(url), title: '' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 持久化数据水合：丢弃非法条目、去重 id、限长、URL 重新过一遍白名单。 */
export function normalizeBrowserPanelTabs(value: unknown): BrowserPanelTab[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const tabs: BrowserPanelTab[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : createBrowserPanelTabId()
    if (seen.has(id)) continue
    const url = typeof entry.url === 'string' ? normalizeBrowserUrlInput(entry.url) : ''
    const title = typeof entry.title === 'string' ? entry.title.slice(0, 240) : ''
    seen.add(id)
    tabs.push({ id, url, title })
    if (tabs.length >= BROWSER_PANEL_MAX_TABS) break
  }
  return tabs
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

export function clampBrowserPanelDockWidth(width: number): number {
  return clampNumber(width, BROWSER_PANEL_DOCK_WIDTH_DEFAULT, BROWSER_PANEL_DOCK_WIDTH_MIN, BROWSER_PANEL_DOCK_WIDTH_MAX)
}

/** 视口尺寸（只取用到的两项，便于单测注入）。 */
export interface BrowserPanelViewport {
  width: number
  height: number
}

/** 悬浮矩形钳制：保证最小宽高，并整体保持在视口留白内。 */
export function clampBrowserPanelFloatRect(rect: BrowserPanelRect, viewport: BrowserPanelViewport): BrowserPanelRect {
  const padding = BROWSER_PANEL_VIEWPORT_PADDING
  const maxWidth = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, viewport.width - padding * 2)
  const maxHeight = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, viewport.height - padding * 2)
  const width = Math.min(maxWidth, Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Number.isFinite(rect.width) ? rect.width : BROWSER_PANEL_FLOAT_MIN_WIDTH))
  const height = Math.min(maxHeight, Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Number.isFinite(rect.height) ? rect.height : BROWSER_PANEL_FLOAT_MIN_HEIGHT))
  const x = Math.min(Math.max(padding, Number.isFinite(rect.x) ? rect.x : padding), Math.max(padding, viewport.width - padding - width))
  const y = Math.min(Math.max(padding, Number.isFinite(rect.y) ? rect.y : padding), Math.max(padding, viewport.height - padding - height))
  return { x, y, width, height }
}

/** 贴边矩形：沿所选边铺满，另一维取视口比例（右键菜单「切换方向」）。 */
export function snapBrowserPanelFloatRect(edge: BrowserPanelEdge, viewport: BrowserPanelViewport): BrowserPanelRect {
  const padding = BROWSER_PANEL_VIEWPORT_PADDING
  const span = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Math.round(viewport.width * BROWSER_PANEL_FLOAT_RATIO))
  const tall = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Math.round(viewport.height * BROWSER_PANEL_FLOAT_RATIO))
  switch (edge) {
    case 'top':
      return clampBrowserPanelFloatRect({ x: padding, y: padding, width: viewport.width - padding * 2, height: tall }, viewport)
    case 'bottom':
      return clampBrowserPanelFloatRect({ x: padding, y: viewport.height - padding - tall, width: viewport.width - padding * 2, height: tall }, viewport)
    case 'left':
      return clampBrowserPanelFloatRect({ x: padding, y: padding, width: span, height: viewport.height - padding * 2 }, viewport)
    case 'right':
      return clampBrowserPanelFloatRect({ x: viewport.width - padding - span, y: padding, width: span, height: viewport.height - padding * 2 }, viewport)
  }
}

export type BrowserPanelResizeEdge = 'left' | 'right' | 'top' | 'bottom'

/**
 * 边缘拖拽拉伸：left/top 边反向伸缩并平移原点，right/bottom 边只改尺寸；
 * 结果始终过一遍钳制，拖出视口也不会丢面板。
 */
export function resizeBrowserPanelFloatRect(rect: BrowserPanelRect, edge: BrowserPanelResizeEdge, deltaX: number, deltaY: number, viewport: BrowserPanelViewport): BrowserPanelRect {
  const next: BrowserPanelRect = { ...rect }
  if (edge === 'left') {
    const width = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, rect.width - deltaX)
    next.x = rect.x + (rect.width - width)
    next.width = width
  } else if (edge === 'right') {
    next.width = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, rect.width + deltaX)
  } else if (edge === 'top') {
    const height = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, rect.height - deltaY)
    next.y = rect.y + (rect.height - height)
    next.height = height
  } else {
    next.height = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, rect.height + deltaY)
  }
  return clampBrowserPanelFloatRect(next, viewport)
}

/** 默认悬浮矩形：右上角起算，宽度取视口比例，高度略矮于整屏。 */
export function defaultBrowserPanelFloatRect(viewport: BrowserPanelViewport): BrowserPanelRect {
  const width = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Math.round(viewport.width * BROWSER_PANEL_FLOAT_RATIO))
  const height = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Math.round(viewport.height * 0.7))
  return clampBrowserPanelFloatRect(
    {
      x: viewport.width - width - BROWSER_PANEL_VIEWPORT_PADDING,
      y: BROWSER_PANEL_VIEWPORT_PADDING,
      width,
      height,
    },
    viewport,
  )
}

export function defaultBrowserPanelGeometry(viewport: BrowserPanelViewport): BrowserPanelGeometry {
  return {
    mode: 'docked',
    dockWidth: BROWSER_PANEL_DOCK_WIDTH_DEFAULT,
    floatRect: defaultBrowserPanelFloatRect(viewport),
  }
}

/** 持久化几何水合：mode / 宽度 / 矩形逐项校验，损坏项回落默认值。 */
export function normalizeBrowserPanelGeometry(value: unknown, viewport: BrowserPanelViewport): BrowserPanelGeometry {
  const fallback = defaultBrowserPanelGeometry(viewport)
  if (!isRecord(value)) return fallback
  const rawRect = isRecord(value.floatRect) ? (value.floatRect as Record<string, unknown>) : null
  const rect = rawRect
    ? {
        x: clampNumber(rawRect.x, fallback.floatRect.x, 0, viewport.width),
        y: clampNumber(rawRect.y, fallback.floatRect.y, 0, viewport.height),
        width: clampNumber(rawRect.width, fallback.floatRect.width, BROWSER_PANEL_FLOAT_MIN_WIDTH, viewport.width),
        height: clampNumber(rawRect.height, fallback.floatRect.height, BROWSER_PANEL_FLOAT_MIN_HEIGHT, viewport.height),
      }
    : fallback.floatRect
  return {
    mode: value.mode === 'floating' ? 'floating' : 'docked',
    dockWidth: clampBrowserPanelDockWidth(clampNumber(value.dockWidth, fallback.dockWidth, BROWSER_PANEL_DOCK_WIDTH_MIN, BROWSER_PANEL_DOCK_WIDTH_MAX)),
    floatRect: clampBrowserPanelFloatRect(rect, viewport),
  }
}

/** 快捷键匹配输入：宿主 keydown 与访客 webview 转发的事件都收敛成这个形状。 */
export interface BrowserPanelShortcutInput {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

/**
 * 判断按键是否命中面板开合快捷键。`disabled` 恒不匹配；
 * Ctrl/Cmd 为必需主修饰键，Shift / Alt 严格按 accelerator 对齐。
 */
export function matchesBrowserPanelAccelerator(accelerator: BrowserPanelToggleAccelerator | undefined, input: BrowserPanelShortcutInput): boolean {
  if (!accelerator || accelerator === 'disabled') return false
  const segments = accelerator.split('+')
  const key = segments[segments.length - 1]
  if (!key) return false
  const wantsShift = accelerator.includes('+Shift+')
  const wantsAlt = accelerator.includes('+Alt+')
  if (!(input.ctrlKey || input.metaKey)) return false
  if (Boolean(input.shiftKey) !== wantsShift) return false
  if (Boolean(input.altKey) !== wantsAlt) return false
  return input.key.toLowerCase() === key.toLowerCase()
}
