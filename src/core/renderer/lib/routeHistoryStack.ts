export type RouteHistoryStack = {
  entries: string[]
  index: number
}

export const ROUTE_HISTORY_MAX_ENTRIES = 60

/** 路由器告诉我们的那一次变更类型，对应 react-router 的 useNavigationType（小写以匹配本仓库语义）。 */
export type RouteNavigationKind = 'push' | 'replace' | 'pop'

/**
 * 把一次 location 变更按路由器真实的 push / replace / POP 折叠进历史栈。
 *
 * 早先是拿路径猜的（同族即视为 replace），猜错一次就和路由器错位一格：多步 POP 被当成新页面压栈，
 * 顺手截掉 forward，之后往右滑预览到的全是幽灵目标。按 navigationType 折叠之后栈与路由器的
 * entries 一一对应，`navigate(delta)` 才永远落在轨道高亮那一格。
 */
export function reduceRouteHistory(state: RouteHistoryStack, pathname: string, kind: RouteNavigationKind): RouteHistoryStack {
  const { entries, index } = state
  if (entries.length === 0) return { entries: [pathname], index: 0 }

  if (kind === 'pop') {
    const target = nearestOtherIndex(entries, index, pathname)
    // POP 只移动指针不改动条目；找不到目标格说明栈还没跟上，宁可原样返回也不要凭空多压一格。
    return target === null ? state : { entries, index: target }
  }

  if (kind === 'replace') {
    if (entries[index] === pathname) return state
    const next = entries.slice()
    next[index] = pathname
    return { entries: next, index }
  }

  const next = [...entries.slice(0, index + 1), pathname]
  const overflow = next.length - ROUTE_HISTORY_MAX_ENTRIES
  if (overflow > 0) return { entries: next.slice(overflow), index: next.length - 1 - overflow }
  return { entries: next, index: next.length - 1 }
}

/** POP 的目标一定是别的格子，所以取离当前格最近、但不等于当前格的那一处同路径条目。 */
function nearestOtherIndex(entries: string[], from: number, pathname: string): number | null {
  let best: number | null = null
  let bestDistance = Infinity
  for (let i = 0; i < entries.length; i++) {
    if (i === from || entries[i] !== pathname) continue
    const distance = Math.abs(i - from)
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
    }
  }
  return best
}
