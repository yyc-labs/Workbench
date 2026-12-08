/**
 * 顶层浏览器卡片窗的复位手势：在窗口里按住右键向下拖动，松开后回到默认居中位置。
 *
 * 只认「向下为主」的位移：横向留给页面自己的手势，向上不触发；阈值同时高于
 * 访客页 8px 的右键拖拽判定，右键轻点或手抖不会误复位。
 */
export const BROWSER_CARD_RESET_GESTURE_TRAVEL = 24

export interface BrowserCardResetGesturePoint {
  x: number
  y: number
}

export function resolveBrowserCardResetGesture(start: BrowserCardResetGesturePoint, end: BrowserCardResetGesturePoint): boolean {
  const dx = end.x - start.x
  const dy = end.y - start.y
  return dy >= BROWSER_CARD_RESET_GESTURE_TRAVEL && dy >= Math.abs(dx)
}
