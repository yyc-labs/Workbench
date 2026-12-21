import type { StateCreator } from 'zustand'
import { type RouteHistoryStack, type RouteNavigationKind, reduceRouteHistory } from '../lib/routeHistoryStack'
import type { AppState } from './appStore.types'

/**
 * 路由历史栈：MemoryRouter 自身不暴露「后退 N 步会落到哪」，组合手势的多步预览需要能随机读目标条目，
 * 因此按路由器真实的 push / replace / POP 把每次 location 变更折叠成本地栈。
 * 栈只随 location 变化更新（见 AppGlobalEffects 的 recorder），不主动导航，避免与路由器双写。
 */
export type NavigationSlice = {
  routeHistory: RouteHistoryStack
  /** 折叠一次 location 变更；kind 与 key 必须来自同一份 location，否则位移会与路由器错位。 */
  recordRoute: (pathname: string, kind: RouteNavigationKind, key: string) => void
}

export const EMPTY_ROUTE_HISTORY: RouteHistoryStack = { entries: [], keys: [], index: 0 }

export const createNavigationSlice: StateCreator<AppState, [], [], NavigationSlice> = (set) => ({
  routeHistory: EMPTY_ROUTE_HISTORY,
  recordRoute: (pathname, kind, key) =>
    set((state) => {
      const next = reduceRouteHistory(state.routeHistory, pathname, kind, key)
      return next === state.routeHistory ? state : { routeHistory: next }
    }),
})
