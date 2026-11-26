import type { StartupDefaultFilter } from '../../shared/types'
import { DEFAULT_SETTINGS_SECTION } from '../pages/settings/settings.types'
import { PROJECT_DETAIL_GESTURE_PANE_ORDER } from './projectPaneNavigation'
import type { RouteHistoryStack } from './routeHistoryStack'
import { getProjectIdFromPath } from './routeProjectContext'

/** delta = 走 MemoryRouter 栈内位移；replace = 覆盖当前格；push = 作为新页面写入历史；homeDefault = 停在首页，只把标签切回默认。 */
export type HistoryJumpAction = 'delta' | 'replace' | 'push' | 'homeDefault'

export type HistoryJumpTarget = {
  path: string
  action: HistoryJumpAction
  /** action 为 delta 时的栈位移，其它为 0。 */
  delta: number
  /** 项目面板名，非项目目标为 null；有值时可以在松手前预热对应模块。 */
  pane: string | null
}

export type HistoryJumpPlan = {
  currentPath: string
  /** 由近到远的后退目标。 */
  back: HistoryJumpTarget[]
  /** 由近到远的前进目标。 */
  forward: HistoryJumpTarget[]
}

function normalizePaneSegment(segment: string | undefined): string | null {
  if (segment === 'git') return 'aicommit'
  return segment && (PROJECT_DETAIL_GESTURE_PANE_ORDER as readonly string[]).includes(segment) ? segment : null
}

function paneOf(pathname: string): string | null {
  const segments = pathname.split('/').filter(Boolean)
  return segments[0] === 'project' ? normalizePaneSegment(segments[2]) : null
}

/**
 * 路由结构轴：首页 → 当前项目的四个面板 → 学习中心 → Markdown 文档 → 设置。
 * 历史用完之后，轨道沿这条轴继续补目标，用户往任一方向滑都能落到一个真实存在的页面。
 */
function structureAxis(currentPath: string): string[] {
  const projectId = getProjectIdFromPath(currentPath)
  const pane = paneOf(currentPath)
  const panes = projectId && pane ? PROJECT_DETAIL_GESTURE_PANE_ORDER.map((item) => `/project/${projectId}/${item}`) : []
  return ['/', ...panes, '/learning', '/markdown', `/settings/${DEFAULT_SETTINGS_SECTION}`]
}

function toStructureTarget(path: string, currentProjectId: string | undefined): HistoryJumpTarget {
  const projectId = getProjectIdFromPath(path)
  const pane = paneOf(path)
  // 同项目面板沿用标签页点击的 replace 语义（面板不进历史），跨族目标才当作新页面 push。
  const sameProjectPane = Boolean(projectId && pane && projectId === currentProjectId)
  return { path, action: sameProjectPane ? 'replace' : 'push', delta: 0, pane }
}

/**
 * 首页的标签切换是状态不是路由：只要当前标签和默认标签不一致，路由历史里就没有这一格，
 * 回退方向得手动补上「回到默认标签」，否则在首页滑左什么都不会发生。
 */
export type HomeTabState = {
  current: StartupDefaultFilter
  defaultFilter: StartupDefaultFilter | undefined
}

function sameFilter(left: StartupDefaultFilter, right: StartupDefaultFilter): boolean {
  if (left.type !== right.type) return false
  if (left.type === 'folder' && right.type === 'folder') return left.folderId === right.folderId
  if (left.type === 'tag' && right.type === 'tag') return left.tagId === right.tagId
  return true
}

export function isHomeOnDefaultTab(state: HomeTabState): boolean {
  return sameFilter(state.current, state.defaultFilter ?? { type: 'all' })
}

/**
 * 把「后退 N 步 / 前进 N 步」会落到哪些路由摊平成两条有序列表。
 *
 * 先给真实历史，历史见底后再按路由结构补未访问过的页面。补进来的项目面板即使没打开过
 * 也能直达，松手时按路径导航并预热该面板的模块。
 *
 * 首页不占列表里的格：既然末格必定是首页，历史中那些 `/` 格就只是重复入口，所以整条
 * 列表（含前进方向）都会跳过它，只保留最远那一格。delta 仍按原始栈的位移算，
 * 否则 `navigate(delta)` 会和路由器错格。
 */
export function planHistoryJumps(history: RouteHistoryStack, pathname: string, homeTab?: HomeTabState | null): HistoryJumpPlan {
  const index = Math.min(history.index, Math.max(0, history.entries.length - 1))
  const currentPath = history.entries[index] ?? pathname

  const realForward: HistoryJumpTarget[] = history.entries
    .slice(index + 1)
    .map((path, offset) => ({ path, action: 'delta' as const, delta: offset + 1, pane: null }))
    .filter((target) => target.path !== '/')
  const realBack: HistoryJumpTarget[] = history.entries
    .slice(0, index)
    .reverse()
    .map((path, offset) => ({ path, action: 'delta' as const, delta: -(offset + 1), pane: null }))
    .filter((target) => target.path !== '/')

  const projectId = getProjectIdFromPath(currentPath)
  const pane = paneOf(currentPath)
  // git 是 aicommit 的别名路径，规范化后才能定位结构轴上的自己。
  const anchor = projectId && pane ? `/project/${projectId}/${pane}` : currentPath

  const visited = new Set(history.entries)
  visited.add(anchor)

  const axis = structureAxis(currentPath)
  const anchorIndex = axis.indexOf(anchor)
  const structureBack: HistoryJumpTarget[] = []
  const structureForward: HistoryJumpTarget[] = []
  if (anchorIndex >= 0) {
    for (let i = anchorIndex - 1; i >= 0; i--) {
      if (!visited.has(axis[i])) structureBack.push(toStructureTarget(axis[i], projectId))
    }
    for (let i = anchorIndex + 1; i < axis.length; i++) {
      if (!visited.has(axis[i])) structureForward.push(toStructureTarget(axis[i], projectId))
    }
  }

  // 「回到默认标签」是比任何路由都更近的一步状态，排在后退列表最前。
  const homeReset: HistoryJumpTarget[] = homeTab && currentPath === '/' && !isHomeOnDefaultTab(homeTab) ? [{ path: '/', action: 'homeDefault', delta: 0, pane: null }] : []

  const backTargets = [...homeReset, ...realBack, ...structureBack]
  // 后退到底那一格永远是「首页 + 默认启动标签」：历史里的 `/` 格已经整条跳过，结构轴上的
  // 首页也可能因为「访问过」被跳过，所以末格不是首页时补一格。
  // 只有「已经在首页、而且就是默认标签」才真的没有得更退——补一格等于原地不动；
  // 在首页但标签不是默认时仍要补，此时落点还是首页，所以走只切标签的 homeDefault，
  // 不再往栈里塞一格重复路由。
  const alreadyOnHomeDefaultTab = currentPath === '/' && homeReset.length === 0
  const endsOnHome = backTargets.length > 0 && backTargets[backTargets.length - 1].path === '/'
  if (!alreadyOnHomeDefaultTab && !endsOnHome) {
    backTargets.push({ path: '/', action: currentPath === '/' ? 'homeDefault' : 'push', delta: 0, pane: null })
  }

  return {
    currentPath,
    back: backTargets,
    forward: [...realForward, ...structureForward],
  }
}

/** 按位移方向和像素距离挑出本次要跳的那一格；越界或该方向无目标时返回 null。 */
export function selectHistoryTarget(plan: HistoryJumpPlan, direction: 'back' | 'forward', steps: number): HistoryJumpTarget | null {
  if (steps <= 0) return null
  const targets = direction === 'back' ? plan.back : plan.forward
  return targets[Math.min(steps, targets.length) - 1] ?? null
}

/** 当前格到目标格之间经过的路由，按「从当前往外」排序，供轨道逐格显示中间页。 */
export function selectHistoryTrail(plan: HistoryJumpPlan, direction: 'back' | 'forward', steps: number): string[] {
  if (steps <= 1) return []
  const targets = direction === 'back' ? plan.back : plan.forward
  return targets.slice(0, Math.min(steps, targets.length) - 1).map((target) => target.path)
}
