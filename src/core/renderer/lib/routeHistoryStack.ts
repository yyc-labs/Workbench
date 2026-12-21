export type RouteHistoryStack = {
  entries: string[]
  /** 与 entries 一一对应的路由器 location.key；POP 靠它精确定位落点，不按 pathname 猜。 */
  keys: string[]
  index: number
}

export const ROUTE_HISTORY_MAX_ENTRIES = 60

/** 路由器告诉我们的那一次变更类型，对应 react-router 的 useNavigationType（小写以匹配本仓库语义）。 */
export type RouteNavigationKind = 'push' | 'replace' | 'pop'

/**
 * 把一次 location 变更按路由器真实的 push / replace / POP 折叠进历史栈。
 *
 * 栈与路由器 entries 一一对应，`navigate(delta)` 才能永远落在抽屉/轨道高亮的那一格。
 * POP 只移动指针不改动条目：按 location.key 定位目标格，同一路径出现多次也不会猜错方向；
 * key 不在窗口内（如超过上限被裁掉）时把栈重定位到当前页，避免 index 与路由器长期错位。
 */
export function reduceRouteHistory(state: RouteHistoryStack, pathname: string, kind: RouteNavigationKind, key: string): RouteHistoryStack {
  const { entries, keys, index } = state
  if (entries.length === 0) return { entries: [pathname], keys: [key], index: 0 }

  if (kind === 'pop') {
    const target = keys.indexOf(key)
    if (target === -1) return { entries: [pathname], keys: [key], index: 0 }
    return target === index ? state : { entries, keys, index: target }
  }

  if (kind === 'replace') {
    if (entries[index] === pathname && keys[index] === key) return state
    const nextEntries = entries.slice()
    nextEntries[index] = pathname
    const nextKeys = keys.slice()
    nextKeys[index] = key
    return { entries: nextEntries, keys: nextKeys, index }
  }

  const nextEntries = [...entries.slice(0, index + 1), pathname]
  const nextKeys = [...keys.slice(0, index + 1), key]
  const overflow = nextEntries.length - ROUTE_HISTORY_MAX_ENTRIES
  if (overflow > 0) return { entries: nextEntries.slice(overflow), keys: nextKeys.slice(overflow), index: nextEntries.length - 1 - overflow }
  return { entries: nextEntries, keys: nextKeys, index: nextEntries.length - 1 }
}
