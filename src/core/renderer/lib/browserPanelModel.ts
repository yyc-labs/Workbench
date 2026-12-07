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

/** 视口尺寸（只取用到的几项，便于单测注入）。 */
export interface BrowserPanelViewport {
  width: number
  height: number
  /** 顶部被应用窗口头部（`.window-titlebar`）占用的高度：悬浮面板的上边界从这里起算。 */
  insetTop?: number
}

/** 悬浮矩形上边界：应用窗口头部 + 视口留白。header 恒定在最上层，面板不许盖住它。 */
function floatTopBound(viewport: BrowserPanelViewport): number {
  const inset = Number.isFinite(viewport.insetTop) ? Math.max(0, viewport.insetTop as number) : 0
  return BROWSER_PANEL_VIEWPORT_PADDING + inset
}

/** 悬浮矩形钳制：保证最小宽高，并整体保持在「header 下沿 + 视口留白」之内。 */
export function clampBrowserPanelFloatRect(rect: BrowserPanelRect, viewport: BrowserPanelViewport): BrowserPanelRect {
  const padding = BROWSER_PANEL_VIEWPORT_PADDING
  const top = floatTopBound(viewport)
  const maxWidth = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, viewport.width - padding * 2)
  const maxHeight = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, viewport.height - top - padding)
  const width = Math.min(maxWidth, Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Number.isFinite(rect.width) ? rect.width : BROWSER_PANEL_FLOAT_MIN_WIDTH))
  const height = Math.min(maxHeight, Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Number.isFinite(rect.height) ? rect.height : BROWSER_PANEL_FLOAT_MIN_HEIGHT))
  const x = Math.min(Math.max(padding, Number.isFinite(rect.x) ? rect.x : padding), Math.max(padding, viewport.width - padding - width))
  const y = Math.min(Math.max(top, Number.isFinite(rect.y) ? rect.y : top), Math.max(top, viewport.height - padding - height))
  return { x, y, width, height }
}

/** 贴边矩形：沿所选边铺满，另一维取视口比例（右键菜单「切换方向」）。 */
export function snapBrowserPanelFloatRect(edge: BrowserPanelEdge, viewport: BrowserPanelViewport): BrowserPanelRect {
  const padding = BROWSER_PANEL_VIEWPORT_PADDING
  const top = floatTopBound(viewport)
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

/** 面板页面（webview 访客）回传的鼠标序列：只取手势判断需要的字段。 */
export interface BrowserPanelGuestGestureInput {
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  button: number
  buttons: number
  clientX: number
  clientY: number
  /** 屏幕坐标：与面板自身位置无关，拖动只能用这组算增量（缺省时回落 clientX/clientY）。 */
  screenX?: number
  screenY?: number
  ctrlKey?: boolean
  metaKey?: boolean
}

/** 面板页面里右键拖动（= 移动悬浮面板）的实时状态。 */
export interface BrowserPanelGuestDragState {
  /** 按下时的指针位置（屏幕坐标优先）：起拖阀值相对它量。 */
  pressX: number
  pressY: number
  /** 上一次已处理的指针位置：已写回 store 的矩形就是累加基准。 */
  lastX: number
  lastY: number
  /** 是否已越过起拖阀值：右键轻点 / 手抖不挪面板。 */
  active: boolean
  rect: BrowserPanelRect
  /**
   * 这一轮右键序列已经被面板接管（mouseup 之后仍然保留这个状态）：紧跟其后的 contextmenu
   * 也必须一起吞掉，否则会漏到宿主弹出全局右键卡片。下一次按下或任何非 contextmenu 消息
   * 都会清掉它。
   */
  ended: boolean
}

export interface BrowserPanelGuestDragStep {
  /** 这条消息是否归面板处理；false 时调用方照旧派发给应用级手势。 */
  handled: boolean
  /** 新的拖动状态；null = 没有进行中的拖动。 */
  drag: BrowserPanelGuestDragState | null
  /** 需要写回 store 的新矩形；null = 这次不动。 */
  rect: BrowserPanelRect | null
}

const GUEST_GESTURE_EVENT_TYPES = ['mousedown', 'mousemove', 'mouseup', 'contextmenu']

/**
 * 起拖阀值：Ctrl/Cmd+右键轻点 / 手抖不应该挪面板，位移超过这个距离才开始跟手。
 * 阀值内不消费右键序列，手柄手势交回应用级。
 */
export const BROWSER_PANEL_GUEST_DRAG_THRESHOLD = 6

/**
 * 拖动用的坐标轴：屏幕坐标优先，缺省（老消息 / iframe 渲染面）回落访客坐标。
 *
 * 访客坐标是“相对 webview”的量，而 webview 就贴在面板上：面板一动，同一指针的访客坐标
 * 会反向变化，拿它做增量等于把面板自己的位置又喂回输入形成反馈，拖动就抽（一顿一顿 / 往反向回跳）。
 * 屏幕坐标与面板位置无关，增量只等于真实指针位移，不会自激。
 */
function guestGestureAxis(screen: number | undefined, client: number): number {
  return typeof screen === 'number' && Number.isFinite(screen) ? screen : client
}

function isGuestGestureInput(message: unknown): message is BrowserPanelGuestGestureInput {
  if (!isRecord(message)) return false
  return (
    typeof message.eventType === 'string' &&
    GUEST_GESTURE_EVENT_TYPES.includes(message.eventType) &&
    typeof message.button === 'number' &&
    typeof message.buttons === 'number' &&
    typeof message.clientX === 'number' &&
    typeof message.clientY === 'number' &&
    Number.isFinite(message.clientX) &&
    Number.isFinite(message.clientY)
  )
}

/** 收尾一轮面板右键序列：留着 `ended` 标记，好把紧跟其后的 contextmenu 一起吞掉。 */
function endGuestDrag(drag: BrowserPanelGuestDragState): BrowserPanelGuestDragState {
  return { ...drag, active: false, ended: true }
}

/**
 * 面板页面内的鼠标手势状态机：按住 Ctrl/Cmd 再在网页里按住右键拖动 = 移动悬浮面板
 * （与拖页头等价，不用先摸到那条窄页头）。
 *
 * 面板是 webview 访客，鼠标事件到不了宿主 `document`，所以由访客预加载脚本回传原始序列，
 * 这里只做纯计算；写回几何与帧合并交给调用方（`components/browser-panel`）。
 * **只有 Ctrl/Cmd+右键这一路被面板接管**（`handled: true`）；不带修饰键的右键序列
 * 照旧返回 `handled: false` 交回应用级手势（后退/前进、抽屉、终端集合等）。
 */
export function stepBrowserPanelGuestDrag(drag: BrowserPanelGuestDragState | null, message: unknown, currentRect: BrowserPanelRect, viewport: BrowserPanelViewport, mode: BrowserPanelMode): BrowserPanelGuestDragStep {
  if (!isGuestGestureInput(message)) return { handled: false, drag, rect: null }

  // 只有右键序列可能归面板；左键/中键照旧走应用级链路（外部点击关闭、页内点击）。
  if (message.button !== 2 && (message.buttons & 2) === 0) return { handled: false, drag: null, rect: null }

  const primaryHeld = Boolean(message.ctrlKey || message.metaKey)
  const pointerX = guestGestureAxis(message.screenX, message.clientX)
  const pointerY = guestGestureAxis(message.screenY, message.clientY)

  if (message.eventType === 'mousedown') {
    // 没按 Ctrl/Cmd：右键序列交回应用级手势（后退/前进、抽屉、终端集合等）。
    if (!primaryHeld) return { handled: false, drag: null, rect: null }
    // 按了 Ctrl/Cmd：这一轮归面板（停靠时也只吞不拖），不能漏给应用级手势去弹全局右键卡片。
    return { handled: true, drag: { pressX: pointerX, pressY: pointerY, lastX: pointerX, lastY: pointerY, active: false, rect: currentRect, ended: false }, rect: null }
  }

  if (message.eventType === 'contextmenu') return { handled: drag !== null, drag: null, rect: null }

  // 没有进行中的面板拖动（或上一轮已经收尾、在等 contextmenu）：右键序列照旧外传。
  if (!drag || drag.ended) return { handled: false, drag: null, rect: null }
  // 拖到一半松开 Ctrl 或右键（mouseup 可能丢在面板外）→ 结束拖动；
  // 这一下仍吞掉，并且留着 `ended` 把紧跟的 contextmenu 一起吞掉。
  if (!primaryHeld || (message.eventType === 'mousemove' && (message.buttons & 2) === 0)) return { handled: true, drag: endGuestDrag(drag), rect: null }

  const finished = message.eventType === 'mouseup'
  // 停靠形态：位置由第三列槽位决定，这一轮只吞不拖。
  if (mode !== 'floating') return { handled: true, drag: finished ? endGuestDrag(drag) : { ...drag, lastX: pointerX, lastY: pointerY }, rect: null }

  // 阀值内不动：`lastX/lastY` 保留在按下点，越过阀值那一下会把整段位移补上（不会滞后一个阀值）。
  if (!drag.active && Math.hypot(pointerX - drag.pressX, pointerY - drag.pressY) < BROWSER_PANEL_GUEST_DRAG_THRESHOLD) return { handled: true, drag: finished ? endGuestDrag(drag) : drag, rect: null }

  const deltaX = pointerX - drag.lastX
  const deltaY = pointerY - drag.lastY
  if (deltaX === 0 && deltaY === 0) return { handled: true, drag: finished ? endGuestDrag(drag) : { ...drag, active: true }, rect: null }

  // 松开前最后一段位移也要补上，否则快速拖拽会停在上一个 mousemove 的位置。
  const rect = clampBrowserPanelFloatRect({ x: drag.rect.x + deltaX, y: drag.rect.y + deltaY, width: drag.rect.width, height: drag.rect.height }, viewport)
  return { handled: true, drag: finished ? endGuestDrag(drag) : { ...drag, lastX: pointerX, lastY: pointerY, active: true, rect }, rect }
}

/** 默认悬浮矩形：右上角起算，宽度取视口比例，高度略矮于整屏。 */
export function defaultBrowserPanelFloatRect(viewport: BrowserPanelViewport): BrowserPanelRect {
  const width = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Math.round(viewport.width * BROWSER_PANEL_FLOAT_RATIO))
  const height = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Math.round(viewport.height * 0.7))
  return clampBrowserPanelFloatRect(
    {
      x: viewport.width - width - BROWSER_PANEL_VIEWPORT_PADDING,
      y: floatTopBound(viewport),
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
