import type { BrowserPanelGuestGestureMessage } from '../../shared/browserPanel/types'

/**
 * WebContentsView 访客事件在 renderer 的落地登记处。
 *
 * 主进程把访客鼠标/快捷键扇出到所有窗口；真正消费方分两类：
 * - 全局面板：ctrl/⌘+右键拖动要走自己的状态机（面板注册 handler）；
 * - 其它宿主（Agent 右 rail）：只把序列还原成宿主事件，交给应用级手势。
 * 矩形由各宿主在出版 setBounds 时同步登记，用于把访客坐标换算成宿主坐标。
 */

export type BrowserPanelGestureHandler = (tabId: string, message: BrowserPanelGuestGestureMessage) => boolean

let gestureHandler: BrowserPanelGestureHandler | null = null
const guestRects = new Map<string, DOMRect>()

export function registerBrowserPanelGestureHandler(handler: BrowserPanelGestureHandler | null): void {
  gestureHandler = handler
}

export function setBrowserPanelGuestRect(tabId: string, rect: DOMRect | null): void {
  if (rect) guestRects.set(tabId, rect)
  else guestRects.delete(tabId)
}

export function getBrowserPanelGuestRect(tabId: string): DOMRect {
  return guestRects.get(tabId) ?? new DOMRect(0, 0, 0, 0)
}

export function consumeBrowserPanelGesture(tabId: string, message: BrowserPanelGuestGestureMessage): boolean {
  return gestureHandler ? gestureHandler(tabId, message) : false
}
