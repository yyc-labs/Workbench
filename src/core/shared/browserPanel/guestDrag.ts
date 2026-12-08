import { type BrowserPanelViewport, clampBrowserPanelFloatRect } from './geometry'
import type { BrowserPanelGuestRect } from './types'

/**
 * 访客页面里的「Ctrl/Cmd+右键拖动 = 移动悬浮面板」状态机。
 *
 * 纯函数：不依赖 DOM / electron，renderer（DOM 卡片跟随）与主进程（原生视图
 * 直接 setBounds）共用同一份算法，两边对同一条消息序列必须得到相同矩形。
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 面板页面（webview / WebContentsView 访客）回传的鼠标序列：只取手势判断需要的字段。 */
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
  /** 上一次已处理的指针位置：已写回的矩形就是累加基准。 */
  lastX: number
  lastY: number
  /** 是否已越过起拖阀值：右键轻点 / 手抖不挪面板。 */
  active: boolean
  rect: BrowserPanelGuestRect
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
  /** 需要写回的新矩形；null = 这次不动。 */
  rect: BrowserPanelGuestRect | null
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
 * 访客坐标是“相对视图”的量，而视图就贴在面板上：面板一动，同一指针的访客坐标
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
 * 访客的鼠标事件到不了宿主 `document`，由访客预加载脚本回传原始序列，这里只做纯计算；
 * 写回几何与帧合并交给调用方。
 * **只有 Ctrl/Cmd+右键这一路被面板接管**（`handled: true`）；不带修饰键的右键序列
 * 照旧返回 `handled: false` 交回应用级手势（后退/前进、抽屉、终端集合等）。
 */
export function stepBrowserPanelGuestDrag(drag: BrowserPanelGuestDragState | null, message: unknown, currentRect: BrowserPanelGuestRect, viewport: BrowserPanelViewport, mode: 'docked' | 'floating'): BrowserPanelGuestDragStep {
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
