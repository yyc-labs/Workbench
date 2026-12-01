/** 项目面板的唯一事实来源：新增面板只改这里，标签页、手势补页、预热归一化都随之生效。 */
export const PROJECT_PANES = ['code', 'aicommit', 'transcript', 'sessions', 'requirements', 'agent'] as const

export type ProjectPane = (typeof PROJECT_PANES)[number]

/** 手势在面板之间的前进/后退顺序即标签页顺序。 */
export const PROJECT_DETAIL_GESTURE_PANE_ORDER: readonly ProjectPane[] = PROJECT_PANES

export function isProjectPane(segment: string | undefined): segment is ProjectPane {
  return Boolean(segment && (PROJECT_PANES as readonly string[]).includes(segment))
}

export type ProjectDetailGestureDirection = 'back' | 'forward'

function normalizeProjectDetailGesturePane(segment: string | undefined): ProjectPane | null {
  if (!segment) return 'code'
  if (segment === 'git') return 'aicommit'
  return isProjectPane(segment) ? segment : null
}

export function resolveProjectDetailGestureTarget(pathname: string, direction: ProjectDetailGestureDirection): string | null {
  const segments = pathname.split('/').filter(Boolean)
  if (segments[0] !== 'project' || segments.length < 2) return null

  const projectId = segments[1]
  const currentPane = normalizeProjectDetailGesturePane(segments[2])
  if (!projectId || !currentPane) return null

  const currentIndex = PROJECT_DETAIL_GESTURE_PANE_ORDER.indexOf(currentPane)
  const nextPane = direction === 'forward' ? PROJECT_DETAIL_GESTURE_PANE_ORDER[currentIndex + 1] : PROJECT_DETAIL_GESTURE_PANE_ORDER[currentIndex - 1]

  return nextPane ? `/project/${projectId}/${nextPane}` : null
}
