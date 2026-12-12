import type { BrowserPanelGuestRect } from './types'

/**
 * 悬浮面板几何：视口读数、最小尺寸与矩形钳制。
 *
 * renderer（摆位/拉伸）与主进程（访客拖动时直接 setBounds）共用同一份算法，
 * 两边算出的矩形必须逐像素一致，否则原生视图和 DOM 卡片会互相拉扯。
 */

export interface BrowserPanelViewport {
  width: number
  height: number
  /** 顶部被应用窗口头部（`.window-titlebar`）占用的高度：悬浮面板的上边界从这里起算。 */
  insetTop?: number
  /**
   * 头部下方「路由操作卡」占用的高度：卡片（路由操作、文件快捷卡入口）浮在页面上，
   * 悬浮面板必须让到它下面，否则卡片按钮会盖在面板头部上、点击全被卡片吃掉。
   */
  insetHeaderCard?: number
}

/** 面板头部高度（CSS px）：独立窗口按 Agent 视口 1:1 展示时，窗口高度 = 视口 + 头部。 */
export const BROWSER_PANEL_HEADER_HEIGHT = 34

export const BROWSER_PANEL_VIEWPORT_PADDING = 12
export const BROWSER_PANEL_FLOAT_MIN_WIDTH = 340
export const BROWSER_PANEL_FLOAT_MIN_HEIGHT = 240
/** 路由操作卡区域高度：卡片上内边距 8 + 胶囊高 44（内边距 5×2 + 按钮 32 + 边框 2）。 */
export const BROWSER_PANEL_HEADER_CARD_RESERVE = 52

/** 悬浮矩形上边界：应用窗口头部 + 路由操作卡区域 + 视口留白。 */
export function browserPanelFloatTopBound(viewport: BrowserPanelViewport): number {
  const inset = Number.isFinite(viewport.insetTop) ? Math.max(0, viewport.insetTop as number) : 0
  // 没有标题栏读数（无 chrome 的宿主）时不预留卡片区域。
  const headerCard = inset > 0 && Number.isFinite(viewport.insetHeaderCard) ? Math.max(0, viewport.insetHeaderCard as number) : 0
  return BROWSER_PANEL_VIEWPORT_PADDING + inset + headerCard
}

/** 悬浮矩形钳制：保证最小宽高，并整体保持在「header 下沿 + 视口留白」之内。 */
export function clampBrowserPanelFloatRect(rect: BrowserPanelGuestRect, viewport: BrowserPanelViewport): BrowserPanelGuestRect {
  const padding = BROWSER_PANEL_VIEWPORT_PADDING
  const top = browserPanelFloatTopBound(viewport)
  const maxWidth = Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, viewport.width - padding * 2)
  const maxHeight = Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, viewport.height - top - padding)
  const width = Math.min(maxWidth, Math.max(BROWSER_PANEL_FLOAT_MIN_WIDTH, Number.isFinite(rect.width) ? rect.width : BROWSER_PANEL_FLOAT_MIN_WIDTH))
  const height = Math.min(maxHeight, Math.max(BROWSER_PANEL_FLOAT_MIN_HEIGHT, Number.isFinite(rect.height) ? rect.height : BROWSER_PANEL_FLOAT_MIN_HEIGHT))
  const x = Math.min(Math.max(padding, Number.isFinite(rect.x) ? rect.x : padding), Math.max(padding, viewport.width - padding - width))
  const y = Math.min(Math.max(top, Number.isFinite(rect.y) ? rect.y : top), Math.max(top, viewport.height - padding - height))
  return { x, y, width, height }
}
