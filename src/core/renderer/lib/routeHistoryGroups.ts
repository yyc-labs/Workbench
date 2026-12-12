import type { RouteHistoryStack } from './routeHistoryStack'
import { getProjectIdFromPath } from './routeProjectContext'

export type RouteHistoryGroupKind = 'project' | 'page'

export type RouteHistoryGroupEntry = {
  path: string
  /** 该路径最近一次出现的栈索引。 */
  latestIndex: number
  visitCount: number
}

export type RouteHistoryGroup = {
  kind: RouteHistoryGroupKind
  /** project:<id> 或 path:<pathname>，组内唯一。 */
  key: string
  /** 项目组为 projectId；页面组为 pathname。 */
  ref: string
  /** 跳转代表格：当前组取当前格；其余取最近一次访问（组内都在前进段时取最靠近当前的一格）。 */
  latestIndex: number
  visitCount: number
  /** 当前路由是否落在该组内。 */
  containsCurrent: boolean
  /** 项目组为各访问过的面板路径；页面组只有一条。按最近访问降序。 */
  entries: RouteHistoryGroupEntry[]
}

export type RouteHistoryGroups = {
  projects: RouteHistoryGroup[]
  pages: RouteHistoryGroup[]
  /** 整个栈的访问次数（含前进段）。 */
  totalVisits: number
}

type GroupAccumulator = {
  kind: RouteHistoryGroupKind
  ref: string
  indices: number[]
  perPath: Map<string, { latestIndex: number; visitCount: number }>
}

/**
 * 把路由历史栈折叠成「项目 / 页面」两组：
 * 项目路由按 projectId 跨面板合并，其它路由按 pathname 合并；组内保留各路径最近一次落点。
 * 当前组不可当作跳转目标（用户已经在那里），代表格直接指向当前格。
 */
export function groupRouteHistory(history: RouteHistoryStack): RouteHistoryGroups {
  const currentIndex = history.entries.length === 0 ? -1 : Math.min(history.index, history.entries.length - 1)
  const groups = new Map<string, GroupAccumulator>()

  history.entries.forEach((path, index) => {
    const projectId = getProjectIdFromPath(path)
    const key = projectId ? `project:${projectId}` : `path:${path}`
    let group = groups.get(key)
    if (!group) {
      group = { kind: projectId ? 'project' : 'page', ref: projectId ?? path, indices: [], perPath: new Map() }
      groups.set(key, group)
    }
    group.indices.push(index)
    const existing = group.perPath.get(path)
    if (existing) {
      existing.visitCount += 1
      existing.latestIndex = index
    } else {
      group.perPath.set(path, { latestIndex: index, visitCount: 1 })
    }
  })

  const result: RouteHistoryGroup[] = []
  for (const [key, group] of groups) {
    const containsCurrent = group.indices.includes(currentIndex)
    const minIndex = group.indices[0]
    const maxIndex = group.indices[group.indices.length - 1]
    // 前进段（全部在当前格之后）没有「最近一次」可言，取最靠近当前的一格；当前组直接落在当前格。
    const latestIndex = containsCurrent ? currentIndex : minIndex > currentIndex ? minIndex : maxIndex
    result.push({
      kind: group.kind,
      key,
      ref: group.ref,
      latestIndex,
      visitCount: group.indices.length,
      containsCurrent,
      entries: [...group.perPath.entries()].map(([path, value]) => ({ path, latestIndex: value.latestIndex, visitCount: value.visitCount })).sort((left, right) => right.latestIndex - left.latestIndex),
    })
  }

  const byLatest = (left: RouteHistoryGroup, right: RouteHistoryGroup) => right.latestIndex - left.latestIndex
  return {
    projects: result.filter((group) => group.kind === 'project').sort(byLatest),
    pages: result.filter((group) => group.kind === 'page').sort(byLatest),
    totalVisits: history.entries.length,
  }
}
