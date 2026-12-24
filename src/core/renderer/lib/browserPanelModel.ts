import { BROWSER_PANEL_FLOAT_MIN_HEIGHT, BROWSER_PANEL_FLOAT_MIN_WIDTH, BROWSER_PANEL_HEADER_CARD_RESERVE, BROWSER_PANEL_VIEWPORT_PADDING, type BrowserPanelViewport, browserPanelFloatTopBound, clampBrowserPanelFloatRect } from '../../shared/browserPanel/geometry'
import { BROWSER_PANEL_GUEST_DRAG_THRESHOLD, type BrowserPanelGuestDragState, type BrowserPanelGuestDragStep, type BrowserPanelGuestGestureInput, stepBrowserPanelGuestDrag } from '../../shared/browserPanel/guestDrag'
import type { BrowserPanelViewMode } from '../../shared/browserPanel/types'
import { type BrowserPanelViewModeRules, normalizeBrowserPanelViewMode, resolveBrowserPanelViewMode } from '../../shared/browserPanel/viewMode'
import type { BrowserPanelToggleAccelerator } from '../../shared/types'

export type { BrowserPanelGuestDragState, BrowserPanelGuestDragStep, BrowserPanelGuestGestureInput, BrowserPanelViewport }
export { BROWSER_PANEL_FLOAT_MIN_HEIGHT, BROWSER_PANEL_FLOAT_MIN_WIDTH, BROWSER_PANEL_GUEST_DRAG_THRESHOLD, BROWSER_PANEL_HEADER_CARD_RESERVE, BROWSER_PANEL_VIEWPORT_PADDING, clampBrowserPanelFloatRect, stepBrowserPanelGuestDrag }

/**
 * 内置浏览器面板（Code 页第三列 / 悬浮层）纯逻辑模型。
 *
 * 纯函数：不依赖 store / electron / DOM，便于单测。tab 列表是**全局共享**的，
 * 几何（第三列宽度、悬浮矩形）按项目记忆（见 lib/browserPanelStorage.ts）。
 */

export type BrowserPanelMode = 'docked' | 'floating'
/** 悬浮贴边方位：右键菜单「切换方向」直接落到四条边之一。 */
export type BrowserPanelEdge = 'top' | 'bottom' | 'left' | 'right'

export type BrowserPanelTabOwner = 'user' | 'agent'

export interface BrowserPanelTab {
  id: string
  /** 空字符串 = 新标签空白页（不创建视图，避免加载无关站点）。 */
  url: string
  title: string
  /** 归属：用户自己开的标签 vs Agent 工具开的标签。 */
  owner: BrowserPanelTabOwner
  /** Agent 标签所属项目（用户标签缺省为空）。 */
  projectId?: string
  /** Agent 标签的 scope（主 Agent=会话 id，子 Agent=独立 scope）。 */
  scopeId?: string
  /** Agent 标签所属会话：Agent 页按会话过滤标签、用户新建标签继承同一会话用。 */
  threadId?: string
  /** 用户标签的视图引擎：缺省跟随域名规则，Agent 标签恒为 WebContentsView。 */
  viewMode?: BrowserPanelViewMode
}

/** 标签当前生效的引擎：显式切换优先，其次域名规则（含内置 BOSS 名单）。 */
export function browserPanelTabViewMode(tab: BrowserPanelTab, rules: BrowserPanelViewModeRules = {}): BrowserPanelViewMode {
  if (tab.owner === 'agent') return 'webcontentsview'
  return tab.viewMode ?? resolveBrowserPanelViewMode(tab.url, rules)
}

/** 面板分组：'user' 或项目 id（看该项目的 Agent 标签）。 */
export type BrowserPanelGroup = 'user' | string

/** 标签所在分组：用户标签一组，Agent 标签按项目分组。 */
export function browserPanelTabGroup(tab: BrowserPanelTab): BrowserPanelGroup {
  return tab.owner === 'agent' && tab.projectId ? tab.projectId : 'user'
}

export function groupBrowserPanelTabs(tabs: readonly BrowserPanelTab[]): Array<{ group: BrowserPanelGroup; tabs: BrowserPanelTab[] }> {
  const groups = new Map<BrowserPanelGroup, BrowserPanelTab[]>()
  for (const tab of tabs) {
    const group = browserPanelTabGroup(tab)
    const list = groups.get(group)
    if (list) list.push(tab)
    else groups.set(group, [tab])
  }
  return [...groups.entries()].map(([group, list]) => ({ group, tabs: list }))
}

/**
 * 关闭当前激活标签后，下一个该显示谁：取同组内被关标签左侧相邻的标签，
 * 没有左侧（关的是组内第一个）时取右侧的新首个。这样连续关标签时视觉停留在相邻位置，
 * 而不是每次都跳回分组第一个。
 */
export function pickActiveAfterTabClose(tabsBeforeClose: readonly BrowserPanelTab[], group: BrowserPanelGroup, closedTabId: string): string | null {
  const groupTabs = tabsBeforeClose.filter((tab) => browserPanelTabGroup(tab) === group)
  const closedIndex = groupTabs.findIndex((tab) => tab.id === closedTabId)
  if (closedIndex === -1) return groupTabs[0]?.id ?? null
  const previous = groupTabs[closedIndex - 1]
  if (previous) return previous.id
  return groupTabs[closedIndex + 1]?.id ?? null
}

export interface BrowserPanelRect {
  x: number
  y: number
  width: number
  height: number
}

/** 摆放悬浮矩形时的视口尺寸：窗口尺寸变化时以它为基准重新贴边。 */
export interface BrowserPanelAnchorViewport {
  width: number
  height: number
}

/** 单个项目的面板几何（不持久化 tab）。 */
export interface BrowserPanelGeometry {
  mode: BrowserPanelMode
  /** 停靠第三列宽度（px，clamp 到 [320, 900]）。 */
  dockWidth: number
  /** 悬浮矩形（视口坐标 px，用户摆放的原值；不随窗口缩放改写）。 */
  floatRect: BrowserPanelRect
  /** 用户最后摆放 `floatRect` 时的视口尺寸。 */
  floatViewport: BrowserPanelAnchorViewport
}

export const BROWSER_PANEL_DOCK_WIDTH_MIN = 320
export const BROWSER_PANEL_DOCK_WIDTH_MAX = 900
export const BROWSER_PANEL_DOCK_WIDTH_DEFAULT = 460
/** 悬浮贴边时占视口宽/高的比例。 */
export const BROWSER_PANEL_FLOAT_RATIO = 0.42
export const BROWSER_PANEL_MAX_TABS = 12

let browserPanelTabSeed = 0

/** 新标签 id：时间戳 + 递增序号，避免同一毫秒内连续建 tab 撞 id。 */
export function createBrowserPanelTabId(): string {
  browserPanelTabSeed += 1
  return `tab-${Date.now().toString(36)}-${browserPanelTabSeed.toString(36)}`
}

export interface NormalizeBrowserUrlOptions {
  /** 允许本地文件：最近访问 / 已恢复标签 / 地址栏显式输入本地路径时放行 file://。 */
  allowFile?: boolean
  /** 域名引擎规则：新建标签时按地址解析初始 viewMode。 */
  viewModeRules?: BrowserPanelViewModeRules
}

/** Windows 盘符 / UNC 绝对路径转 file URL；不是本地路径时返回 null。 */
function localPathToFileUrl(value: string): string | null {
  // C:\a\b 或 C:/a/b
  if (/^[a-zA-Z]:[\\/]/.test(value)) return `file:///${value.replace(/\\/g, '/')}`
  // \\server\share\a
  if (/^\\\\[^\\]+\\/.test(value)) return `file://${value.slice(2).replace(/\\/g, '/')}`
  return null
}

/**
 * 地址输入归一化：默认只放行 http(s) 与 yyc-workbench（项目 HTML 预览）协议，
 * 其余（javascript:/data: 等）一律返回空串，避免被当成可导航地址。
 * 显式传入 allowFile 时额外放行 file://、Windows 盘符路径与 UNC 路径（打开本地文件）。
 */
export function normalizeBrowserUrlInput(raw: string, options: NormalizeBrowserUrlOptions = {}): string {
  const value = raw.trim()
  if (!value) return ''
  if (/^(https?|yyc-workbench):\/\//i.test(value)) return value
  if (options.allowFile) {
    if (/^file:\/\//i.test(value)) return value
    const localFileUrl = localPathToFileUrl(value)
    if (localFileUrl) return localFileUrl
  }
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

export function createBrowserPanelTab(url = '', meta: { owner?: BrowserPanelTabOwner; projectId?: string; scopeId?: string; threadId?: string } = {}, options: NormalizeBrowserUrlOptions = {}): BrowserPanelTab {
  const owner = meta.owner === 'agent' ? 'agent' : 'user'
  const normalized = normalizeBrowserUrlInput(url, options)
  const viewMode = owner === 'user' && normalized && resolveBrowserPanelViewMode(normalized, options.viewModeRules) === 'webview' ? 'webview' : undefined
  return {
    id: createBrowserPanelTabId(),
    url: normalized,
    title: '',
    owner,
    ...(owner === 'agent' && meta.projectId ? { projectId: meta.projectId } : {}),
    ...(owner === 'agent' && meta.scopeId ? { scopeId: meta.scopeId } : {}),
    ...(owner === 'agent' && meta.threadId ? { threadId: meta.threadId } : {}),
    ...(viewMode ? { viewMode } : {}),
  }
}

/**
 * 「聚焦」跟随：Agent 在某标签上操作后，决定面板应切到的标签。
 * 只看被聚焦会话的标签；已在看同一个标签时返回 null（避免无意义写盘）。
 */
export function resolveBrowserPanelFocusTabId(focusThreadId: string | null, tabs: readonly BrowserPanelTab[], activeTabId: string | null, activity: { tabId: string; threadId?: string }): string | null {
  if (!focusThreadId) return null
  const tab = tabs.find((item) => item.id === activity.tabId)
  if (!tab) return null
  const threadId = tab.threadId ?? activity.threadId ?? null
  if (threadId !== focusThreadId) return null
  return tab.id === activeTabId ? null : tab.id
}

/**
 * 面板跟随决策（保守版）：只切标签，从不主动展开面板。
 * - 显式「聚焦会话」模式优先：只跟随该会话的标签；
 * - 否则面板已打开 + 设置开启时跟随任意被操作的标签（含用户标签）；
 * - 已在看同一个标签返回 null，避免无意义写盘。
 */
export function shouldFollowBrowserPanelActivity(input: { panelVisible: boolean; autoFocusPanel: boolean; focusThreadId: string | null; tabs: readonly BrowserPanelTab[]; activeTabId: string | null; activity: { tabId: string; threadId?: string } }): string | null {
  const tab = input.tabs.find((item) => item.id === input.activity.tabId)
  if (!tab || tab.id === input.activeTabId) return null
  if (input.focusThreadId) return resolveBrowserPanelFocusTabId(input.focusThreadId, input.tabs, input.activeTabId, input.activity)
  if (!input.panelVisible || !input.autoFocusPanel) return null
  return tab.id
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 持久化数据水合：丢弃非法条目、去重 id、限长、URL 重新过一遍白名单。 */
export function normalizeBrowserPanelTabs(value: unknown): BrowserPanelTab[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const tabs: BrowserPanelTab[] = []
  let userCount = 0
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : createBrowserPanelTabId()
    if (seen.has(id)) continue
    // 宿主选择过的本地文件页（最近访问 / 重启恢复）保留 file://；网页自身仍不能导航到 file。
    const url = typeof entry.url === 'string' ? normalizeBrowserUrlInput(entry.url, { allowFile: true }) : ''
    const title = typeof entry.title === 'string' ? entry.title.slice(0, 240) : ''
    const owner = entry.owner === 'agent' ? 'agent' : 'user'
    // 上限只约束用户自己开的标签；Agent 标签由各 scope 自己管理，不能被水合截掉。
    if (owner === 'user' && userCount >= BROWSER_PANEL_MAX_TABS) continue
    const projectId = owner === 'agent' && typeof entry.projectId === 'string' && entry.projectId ? entry.projectId : undefined
    const scopeId = owner === 'agent' && typeof entry.scopeId === 'string' && entry.scopeId ? entry.scopeId : undefined
    const threadId = owner === 'agent' && typeof entry.threadId === 'string' && entry.threadId ? entry.threadId : undefined
    const viewMode = owner === 'user' ? normalizeBrowserPanelViewMode(entry.viewMode) : undefined
    seen.add(id)
    if (owner === 'user') userCount += 1
    tabs.push({ id, url, title, owner, ...(projectId ? { projectId } : {}), ...(scopeId ? { scopeId } : {}), ...(threadId ? { threadId } : {}), ...(viewMode ? { viewMode } : {}) })
    if (tabs.length >= BROWSER_PANEL_MAX_TABS * 4) break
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

/**
 * 窗口尺寸变化时的悬浮矩形重算：水平/垂直各自跟随「间距更近的那条边」。
 *
 * `floatRect` 记录的是用户摆放时的原值，窗口缩放不写回；这里以摆放时视口为基准，
 * 把同一段边距搬到当前视口，窗口放大后贴右/贴底的面板仍然贴边，缩小后再恢复也回到原位。
 * 结果仍需调用方过一遍 `clampBrowserPanelFloatRect`（窗口比面板还小时临时收进可视区）。
 */
export function anchorBrowserPanelFloatRect(rect: BrowserPanelRect, from: BrowserPanelAnchorViewport, to: BrowserPanelViewport): BrowserPanelRect {
  if (!(from.width > 0) || !(from.height > 0)) return rect
  const top = browserPanelFloatTopBound(to)
  const leftGap = rect.x
  const rightGap = from.width - (rect.x + rect.width)
  const topGap = rect.y - top
  const bottomGap = from.height - (rect.y + rect.height)
  const x = rightGap < leftGap ? to.width - rightGap - rect.width : rect.x
  const y = bottomGap < topGap ? to.height - bottomGap - rect.height : rect.y
  return { x, y, width: rect.width, height: rect.height }
}

/** 贴边矩形：沿所选边铺满，另一维取视口比例（右键菜单「切换方向」）。 */
export function snapBrowserPanelFloatRect(edge: BrowserPanelEdge, viewport: BrowserPanelViewport): BrowserPanelRect {
  const padding = BROWSER_PANEL_VIEWPORT_PADDING
  const top = browserPanelFloatTopBound(viewport)
  const span = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Math.round(viewport.width * BROWSER_PANEL_FLOAT_RATIO))
  const tall = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Math.round(viewport.height * BROWSER_PANEL_FLOAT_RATIO))
  // 贴顶/贴左右都从上边界起算：纵向铺满时高度也只吃到下沿，不越过 header。
  const fullHeight = viewport.height - top - padding
  switch (edge) {
    case 'top':
      return clampBrowserPanelFloatRect({ x: padding, y: top, width: viewport.width - padding * 2, height: tall }, viewport)
    case 'bottom':
      return clampBrowserPanelFloatRect({ x: padding, y: viewport.height - padding - tall, width: viewport.width - padding * 2, height: tall }, viewport)
    case 'left':
      return clampBrowserPanelFloatRect({ x: padding, y: top, width: span, height: fullHeight }, viewport)
    case 'right':
      return clampBrowserPanelFloatRect({ x: viewport.width - padding - span, y: top, width: span, height: fullHeight }, viewport)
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
      y: browserPanelFloatTopBound(viewport),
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
    floatViewport: { width: viewport.width, height: viewport.height },
  }
}

/**
 * 持久化几何水合：mode / 宽度 / 矩形逐项校验，损坏项回落默认值。
 *
 * `floatRect` 保留用户摆放的原值、不按当前视口裁切：窗口大小变化交给渲染时的
 * `anchorBrowserPanelFloatRect` 重新贴边，重启后布局才和上次完全一致。
 * 旧版本没有 `floatViewport`：按「当前视口就是摆放视口」处理。
 */
export function normalizeBrowserPanelGeometry(value: unknown, viewport: BrowserPanelViewport): BrowserPanelGeometry {
  const fallback = defaultBrowserPanelGeometry(viewport)
  if (!isRecord(value)) return fallback
  const rawAnchor = isRecord(value.floatViewport) ? (value.floatViewport as Record<string, unknown>) : null
  const floatViewport: BrowserPanelAnchorViewport = rawAnchor
    ? {
        width: clampNumber(rawAnchor.width, viewport.width, BROWSER_PANEL_FLOAT_MIN_WIDTH, 100000),
        height: clampNumber(rawAnchor.height, viewport.height, BROWSER_PANEL_FLOAT_MIN_HEIGHT, 100000),
      }
    : { width: viewport.width, height: viewport.height }
  const rawRect = isRecord(value.floatRect) ? (value.floatRect as Record<string, unknown>) : null
  const rect = rawRect
    ? {
        x: clampNumber(rawRect.x, fallback.floatRect.x, 0, 100000),
        y: clampNumber(rawRect.y, fallback.floatRect.y, 0, 100000),
        width: clampNumber(rawRect.width, fallback.floatRect.width, BROWSER_PANEL_FLOAT_MIN_WIDTH, 100000),
        height: clampNumber(rawRect.height, fallback.floatRect.height, BROWSER_PANEL_FLOAT_MIN_HEIGHT, 100000),
      }
    : fallback.floatRect
  return {
    mode: value.mode === 'floating' ? 'floating' : 'docked',
    dockWidth: clampBrowserPanelDockWidth(clampNumber(value.dockWidth, fallback.dockWidth, BROWSER_PANEL_DOCK_WIDTH_MIN, BROWSER_PANEL_DOCK_WIDTH_MAX)),
    floatRect: rect,
    floatViewport,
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

/**
 * 全屏查看网页的快捷键：F11（Windows/Linux 习惯）与 ⌃⌘F（macOS 习惯）。
 *
 * 刻意不复用 Ctrl+B 那一组：面板开合可以配成 Ctrl+Shift+B，若全屏也用字母键，
 * 两条判定会同时命中同一个按键。F11 在页面里也要能生效，所以访客预加载会单独转发它。
 */
export function matchesBrowserFullscreenShortcut(input: BrowserPanelShortcutInput): boolean {
  const key = input.key.toLowerCase()
  const noExtraModifiers = !input.shiftKey && !input.altKey
  if (key === 'f11') return noExtraModifiers && !input.ctrlKey && !input.metaKey
  // macOS 的全屏是 ⌃⌘F；Windows 上 ctrl+meta 基本按不出来，不会误触。
  return key === 'f' && noExtraModifiers && Boolean(input.ctrlKey) && Boolean(input.metaKey)
}

/**
 * 「只看网页」那一档（无头部全屏）的快捷键：Shift+F11 / ⌃⌘⇧F。
 *
 * 与 F11 区分：F11 是“带面板头部的全屏”，加 Shift 才是“连头部都不要、只剩网页”；
 * 两档都靠 `matchesBrowserFullscreenShortcut` 排除对方，不会同时命中。
 */
export function matchesBrowserImmersiveShortcut(input: BrowserPanelShortcutInput): boolean {
  const key = input.key.toLowerCase()
  if (!input.shiftKey || input.altKey) return false
  if (key === 'f11') return !input.ctrlKey && !input.metaKey
  return key === 'f' && Boolean(input.ctrlKey) && Boolean(input.metaKey)
}

/**
 * 当前该展示哪一档全屏：`off` 普通面板 / `chrome` 窗口全屏但保留面板头部 /
 * `immersive` 窗口全屏且连面板头部都没有（只剩网页）。
 * 无头部依赖窗口全屏，所以窗口一退出全屏就自动落回 `off`。
 */
export type BrowserPanelFullscreenLevel = 'off' | 'chrome' | 'immersive'

export function resolveBrowserPanelFullscreenLevel(fullscreen: boolean, immersive: boolean): BrowserPanelFullscreenLevel {
  if (!fullscreen) return 'off'
  return immersive ? 'immersive' : 'chrome'
}

/** 标注浮层的可见性判定输入：一个宿主（rail / 悬浮层 / 卡片窗）当前的视角。 */
export interface BrowserPanelAnnotationCloseInput {
  /** 标注模式是不是本宿主点开的；不是就别替别的宿主收尾。 */
  owned: boolean
  /** store 里正在标注的标签（全局共享）。 */
  annotatingTabId: string | null
  /** 本宿主当前是否可见（被 Agent 页压制的全局面板传 false）。 */
  visible: boolean
  /** 本宿主当前展示的标签。 */
  activeTabId: string | null
}

/**
 * 该不该结束页内标注浮层。
 *
 * 同一窗口里 rail 内嵌面板与全局悬浮面板会同时挂载、共用 store：被压制的那份
 * 若也执行“不可见就退出”，会把另一份刚打开的浮层立刻关掉（表现为点了就闪没）。
 * 所以只有「亲手打开它的宿主」在不可见 / 切走标签时才收尾。
 */
export function shouldCloseBrowserAnnotation(input: BrowserPanelAnnotationCloseInput): boolean {
  if (!input.annotatingTabId) return false
  if (!input.owned) return false
  return !(input.visible && input.annotatingTabId === input.activeTabId)
}

export type BrowserTabDropSide = 'before' | 'after'

/** 标签条内拖拽排序：把 draggedId 插到 targetId 前/后，返回新顺序；无效输入原样返回。 */
export function reorderBrowserPanelTabs<T extends { id: string }>(tabs: readonly T[], draggedId: string, targetId: string, side: BrowserTabDropSide): T[] {
  if (draggedId === targetId) return [...tabs]
  const from = tabs.findIndex((tab) => tab.id === draggedId)
  if (from === -1 || !tabs.some((tab) => tab.id === targetId)) return [...tabs]
  const next = tabs.filter((tab) => tab.id !== draggedId)
  const targetIndex = next.findIndex((tab) => tab.id === targetId)
  next.splice(targetIndex + (side === 'after' ? 1 : 0), 0, tabs[from])
  return next
}
