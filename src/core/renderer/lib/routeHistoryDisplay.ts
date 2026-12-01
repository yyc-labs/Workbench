import type { ProjectInfo } from '../../shared/types'
import type { InterpolationValues, MessageKey } from '../i18n/messages'
import type { Section } from '../pages/settings/settings.types'
import { isSettingsSection } from '../pages/settings/settings.types'
import { projectDisplayName } from './projectDisplay'
import { isProjectPane, type ProjectPane } from './projectPaneNavigation'
import { getProjectIdFromPath } from './routeProjectContext'

export type RouteHistoryIcon = 'home' | 'learning' | 'markdown' | 'project' | 'code' | 'ai' | 'transcript' | 'sessions' | 'requirements' | 'settings' | 'route'

export type RouteHistoryEntry = {
  path: string
  label: string
  icon: RouteHistoryIcon
}

/** 以 ProjectPane 全量约束：新增面板忘记配标签/图标时 typecheck 直接报错。 */
const paneMetaBySegment: Record<ProjectPane | 'git', { key: MessageKey; icon: RouteHistoryIcon }> = {
  code: { key: 'common.routeCatalog.routes.projectCodeLabel', icon: 'code' },
  aicommit: { key: 'common.routeCatalog.routes.projectAiCommitLabel', icon: 'ai' },
  git: { key: 'common.routeCatalog.routes.projectAiCommitLabel', icon: 'ai' },
  transcript: { key: 'common.routeCatalog.routes.projectTranscriptLabel', icon: 'transcript' },
  sessions: { key: 'common.routeCatalog.routes.projectSessionsLabel', icon: 'sessions' },
  requirements: { key: 'common.routeCatalog.routes.projectRequirementsLabel', icon: 'requirements' },
  agent: { key: 'common.routeCatalog.routes.projectAgentLabel', icon: 'ai' },
}

function toFallbackLabel(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean)
  if (segments.length === 0) return 'Home'
  return segments
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ')
    .replace(/-/g, ' ')
}

/**
 * 把 pathname 翻成轨道卡片上的一行短标签：项目路由带项目名（`项目名 · AI 提交`），
 * 设置带分区名，其它走首字母大写的兜底，保证未知路由也不会显示成空白。
 */
export function describeRouteHistoryPath(pathname: string, options: { projects: Array<Pick<ProjectInfo, 'id' | 'name' | 'customName'>>; t: (key: MessageKey, values?: InterpolationValues) => string; settingsLabel: string; getSettingsSectionLabel: (section: Section) => string }): RouteHistoryEntry {
  const segments = pathname.split('/').filter(Boolean)

  if (segments.length === 0) {
    return { path: pathname, label: options.t('common.routeCatalog.routes.homeLabel'), icon: 'home' }
  }

  if (segments[0] === 'learning') {
    return { path: pathname, label: options.t('common.routeCatalog.routes.learningLabel'), icon: 'learning' }
  }

  if (segments[0] === 'markdown') {
    return { path: pathname, label: options.t('common.routeCatalog.routes.markdownLabel'), icon: 'markdown' }
  }

  if (segments[0] === 'settings') {
    const section = segments[1] && isSettingsSection(segments[1]) ? segments[1] : undefined
    const label = section ? `${options.settingsLabel} · ${options.getSettingsSectionLabel(section)}` : options.settingsLabel
    return { path: pathname, label, icon: 'settings' }
  }

  const projectId = getProjectIdFromPath(pathname)
  if (projectId) {
    const project = options.projects.find((item) => item.id === projectId)
    const projectLabel = project ? projectDisplayName(project) : projectId.slice(0, 8)
    const segment = segments[2]
    const pane = segment && (segment === 'git' || isProjectPane(segment)) ? paneMetaBySegment[segment] : undefined
    if (pane) return { path: pathname, label: `${projectLabel} · ${options.t(pane.key)}`, icon: pane.icon }
    return { path: pathname, label: projectLabel, icon: 'project' }
  }

  return { path: pathname, label: toFallbackLabel(pathname), icon: 'route' }
}
