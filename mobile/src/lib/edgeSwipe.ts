/**
 * 边缘滑动是否已被系统返回手势占用。
 *
 * 只能靠实测：系统手势区存在不等于边缘滑动一定触发返回（有的机型手势导航下边缘内滑并不回退），
 * 所以默认开启，只有真的被系统抢走过才停用。
 *
 * 只在本次会话内记住：误判不该让边缘滑动从此再也用不了，重开应用会重新试一次。
 * 起手期间有返回拦截层兜着，被系统抢走的那一次不会把预览关掉。
 */
let blocked = false

export function isEdgeSwipeBlockedBySystem(): boolean {
  return blocked
}

export function markEdgeSwipeBlockedBySystem(): void {
  blocked = true
}
