import type { BrowserPanelGuestRect } from '../../../shared/browserPanel/types'

/**
 * 把 renderer 出版的选择区矩形换算成 WebContentsView.setBounds 用的 DIP。
 *
 * 宿主页面 zoomFactor=1 时 CSS px 与 DIP 一一对应；缩放后 1 CSS px = zoomFactor DIP。
 * 统一取整，避免拖动时出现 1px 抖动。
 */
export function toViewBounds(rect: BrowserPanelGuestRect, zoomFactor: number): BrowserPanelGuestRect {
  const zoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
  return {
    x: Math.round(rect.x * zoom),
    y: Math.round(rect.y * zoom),
    width: Math.max(0, Math.round(rect.width * zoom)),
    height: Math.max(0, Math.round(rect.height * zoom)),
  }
}

/** 矩形要能承载一个可交互页面才算“有效”；隐藏时传零矩形，这里用来判定。 */
export function isUsableRect(rect: BrowserPanelGuestRect | null | undefined): rect is BrowserPanelGuestRect {
  return Boolean(rect && rect.width >= 2 && rect.height >= 2 && Number.isFinite(rect.x) && Number.isFinite(rect.y))
}

/** 视图不能超出窗口内容区，否则会盖住窗口边框/弹出到窗口外。 */
export function clampRectToContent(rect: BrowserPanelGuestRect, contentWidth: number, contentHeight: number): BrowserPanelGuestRect {
  const width = Math.min(rect.width, Math.max(0, contentWidth))
  const height = Math.min(rect.height, Math.max(0, contentHeight))
  const x = Math.min(Math.max(0, rect.x), Math.max(0, contentWidth - width))
  const y = Math.min(Math.max(0, rect.y), Math.max(0, contentHeight - height))
  return { x, y, width, height }
}
