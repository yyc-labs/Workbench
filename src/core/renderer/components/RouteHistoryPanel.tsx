import { ArrowUpRight, ChevronRight, Folder } from 'lucide-react'
import { memo, type MouseEvent as ReactMouseEvent, useCallback, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { ProjectInfo } from '../../shared/types'
import { resolveProjectAccentKey } from '../../shared/types/project'
import { useI18n } from '../i18n'
import { projectDisplayName } from '../lib/projectDisplay'
import { preloadProjectPane } from '../lib/projectPagePreload'
import { isProjectPane, type ProjectPane } from '../lib/projectPaneNavigation'
import { isBigRoutePath } from '../lib/bigRoutes'
import { describeRouteHistoryPath } from '../lib/routeHistoryDisplay'
import { groupRouteHistory, type RouteHistoryGroup } from '../lib/routeHistoryGroups'
import { ToolbarPopover } from '../pages/sessions/ToolbarPopover'
import { useAppStore } from '../stores/appStore'
import { routeHistoryIconMap } from './HistoryGestureStage'

type RouteHistoryPanelProps = {
  onClose: () => void
}

type PopoverState = {
  key: string
  anchor: HTMLElement
}

const POPOVER_Z_INDEX = 20006
const POPOVER_WIDTH = 236

function paneFromPath(pathname: string): ProjectPane | null {
  const segments = pathname.split('/').filter(Boolean)
  if (segments[0] !== 'project') return null
  const segment = segments[2]
  if (segment === 'git') return 'aicommit'
  return segment && isProjectPane(segment) ? segment : null
}

function findProject(projects: ProjectInfo[], projectId: string): ProjectInfo | undefined {
  return projects.find((project) => project.id === projectId)
}

/**
 * 全部项目抽屉右栏：本会话的路由历史。
 * 项目按 projectId 合并、其它路由按 pathname 合并；点行按栈内位移跳转，多访项目可弹卡选面板。
 */
export const RouteHistoryPanel = memo(function RouteHistoryPanel({ onClose }: RouteHistoryPanelProps) {
  const { t, getSettingsSectionLabel } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const routeHistory = useAppStore((s) => s.routeHistory)
  const projects = useAppStore((s) => s.projects)
  const [popover, setPopover] = useState<PopoverState | null>(null)
  const currentPath = location.pathname

  // 常驻大路由由右栏下方固定展示，历史里剔除这些页面，避免同一入口出现两次。
  const groups = useMemo(() => {
    const all = groupRouteHistory(routeHistory)
    const pages = all.pages.filter((group) => !isBigRoutePath(group.ref))
    const totalVisits = all.projects.reduce((sum, group) => sum + group.visitCount, 0) + pages.reduce((sum, group) => sum + group.visitCount, 0)
    return { projects: all.projects, pages, totalVisits }
  }, [routeHistory])
  const groupCount = groups.projects.length + groups.pages.length
  const isEmpty = groupCount === 0

  const describe = useCallback((path: string) => describeRouteHistoryPath(path, { projects, t, settingsLabel: t('settings.title'), getSettingsSectionLabel }), [projects, t, getSettingsSectionLabel])

  const jumpToIndex = useCallback(
    (targetIndex: number) => {
      const entries = routeHistory.entries
      const currentIndex = Math.min(routeHistory.index, Math.max(0, entries.length - 1))
      if (targetIndex === currentIndex) return
      const targetPath = entries[targetIndex]
      if (!targetPath) return
      const pane = paneFromPath(targetPath)
      if (pane) preloadProjectPane(pane, { intent: 'navigate' })
      navigate(targetIndex - currentIndex)
      onClose()
    },
    [navigate, onClose, routeHistory],
  )

  const handleTogglePopover = useCallback((event: ReactMouseEvent<HTMLButtonElement>, key: string) => {
    event.stopPropagation()
    const row = event.currentTarget.closest<HTMLElement>('[data-route-history-row]')
    if (!row) return
    setPopover((current) => (current?.key === key ? null : { key, anchor: row }))
  }, [])

  const closePopover = useCallback(() => setPopover(null), [])
  const anchorRef = useMemo(() => ({ current: popover?.anchor ?? null }), [popover])
  const poppedGroup = popover ? ([...groups.projects, ...groups.pages].find((group) => group.key === popover.key) ?? null) : null
  const poppedProject = poppedGroup && poppedGroup.kind === 'project' ? findProject(projects, poppedGroup.ref) : undefined
  const poppedAccent = poppedProject ? `var(--project-accent-${resolveProjectAccentKey(poppedProject)})` : 'var(--color-muted-foreground)'

  const projectLabel = useCallback(
    (group: RouteHistoryGroup) => {
      const project = group.kind === 'project' ? findProject(projects, group.ref) : undefined
      return project ? projectDisplayName(project) : group.ref.slice(0, 8)
    },
    [projects],
  )

  const paneLabel = useCallback(
    (group: RouteHistoryGroup, path: string) => {
      const label = describe(path).label
      if (group.kind !== 'project') return label
      const prefix = `${projectLabel(group)} · `
      if (label.startsWith(prefix)) return label.slice(prefix.length)
      return label === projectLabel(group) ? '' : label
    },
    [describe, projectLabel],
  )

  const renderRow = (group: RouteHistoryGroup) => {
    const project = group.kind === 'project' ? findProject(projects, group.ref) : undefined
    const representative = group.containsCurrent ? (group.entries.find((entry) => entry.path === currentPath) ?? group.entries[0]) : group.entries[0]
    const label = group.kind === 'project' ? projectLabel(group) : describe(group.ref).label
    const Icon = routeHistoryIconMap[describe(representative?.path ?? '').icon] ?? routeHistoryIconMap.route
    const accent = project ? `var(--project-accent-${resolveProjectAccentKey(project)})` : 'var(--color-muted-foreground)'
    const paneText = representative ? paneLabel(group, representative.path) : ''
    const suffix = group.kind === 'project' ? (group.containsCurrent ? t('common.routeHistoryCumulative', { count: group.visitCount }) : t('common.routeHistoryLatest')) : ''
    const subtitle = group.kind === 'project' ? [paneText, suffix].filter(Boolean).join(' · ') : ''
    const canPopover = group.kind === 'project' && group.entries.length >= 2
    const popped = popover?.key === group.key

    return (
      <div key={group.key} data-route-history-row="" className={`recent-project-history-row ${group.containsCurrent ? 'is-current' : ''} ${popped ? 'is-popped' : ''}`}>
        <button type="button" className="recent-project-history-main" disabled={group.containsCurrent} onClick={() => jumpToIndex(group.latestIndex)} aria-current={group.containsCurrent ? 'page' : undefined}>
          <span className="recent-project-history-tile" style={{ color: accent, background: `color-mix(in srgb, ${accent} 13%, transparent)` }}>
            <Icon className="h-3 w-3" strokeWidth={1.75} />
          </span>
          <span className="recent-project-history-text">
            <span className="recent-project-history-name">
              <span className="recent-project-history-name-text">{label}</span>
              {group.containsCurrent && <span className="recent-project-history-current">{t('common.recentProjectsCurrent')}</span>}
              {!group.containsCurrent && group.kind === 'project' && group.visitCount > 1 && <span className="recent-project-history-count">{group.visitCount}</span>}
            </span>
            {subtitle && <span className="recent-project-history-sub">{subtitle}</span>}
          </span>
          {!canPopover && (
            <span className="recent-project-history-go">
              <ArrowUpRight className="h-3 w-3" />
            </span>
          )}
        </button>
        {canPopover && (
          <button type="button" className="recent-project-history-chev" aria-expanded={popped} aria-haspopup="dialog" title={t('common.routeHistoryTitle')} onClick={(event) => handleTogglePopover(event, group.key)}>
            <ChevronRight className="h-3 w-3" />
          </button>
        )}
      </div>
    )
  }

  const renderPopoverRow = (group: RouteHistoryGroup, entry: RouteHistoryGroup['entries'][number], isLatest: boolean) => {
    const isCurrentEntry = entry.path === currentPath
    const EntryIcon = routeHistoryIconMap[describe(entry.path).icon] ?? routeHistoryIconMap.route
    const label = paneLabel(group, entry.path) || t('common.routeCatalog.routes.projectDefaultLabel')
    return (
      <button key={entry.path} type="button" className={`recent-project-history-pop-row ${isCurrentEntry ? 'is-current' : ''}`} disabled={isCurrentEntry} onClick={() => jumpToIndex(entry.latestIndex)}>
        <EntryIcon className="h-3 w-3" strokeWidth={1.75} />
        <span className="recent-project-history-pop-label">{label}</span>
        {isCurrentEntry ? <span className="recent-project-history-pop-meta is-current">{t('common.recentProjectsCurrent')}</span> : <span className="recent-project-history-pop-meta">{isLatest ? t('common.routeHistoryLatest') : entry.visitCount}</span>}
        {!isCurrentEntry && (
          <span className="recent-project-history-pop-go">
            <ArrowUpRight className="h-3 w-3" />
          </span>
        )}
      </button>
    )
  }

  return (
    <aside className={`recent-project-history${isEmpty ? ' is-empty' : ''}`} aria-label={t('common.routeHistoryTitle')}>
      <div className="recent-project-history-head">
        <span className="recent-project-history-title">{t('common.routeHistoryTitle')}</span>
        <span className="recent-project-history-count-badge">{groupCount}</span>
        <span className="recent-project-history-session">{t('common.routeHistorySession')}</span>
      </div>
      <div className="recent-project-history-list">
        {groups.projects.length > 0 && (
          <div className="recent-project-history-group">
            {t('common.routeHistoryProjects')} <span className="recent-project-history-count-badge">{groups.projects.length}</span>
          </div>
        )}
        {groups.projects.map(renderRow)}
        {groups.pages.length > 0 && (
          <div className="recent-project-history-group">
            {t('common.routeHistoryPages')} <span className="recent-project-history-count-badge">{groups.pages.length}</span>
          </div>
        )}
        {groups.pages.map(renderRow)}
        {groups.totalVisits <= 1 && <div className="recent-project-history-empty">{t('common.routeHistoryEmpty')}</div>}
      </div>
      {!isEmpty && (
        <div className="recent-project-history-foot">
          <span>{t('common.routeHistoryMergeHint')}</span>
          <span>{t('common.routeHistoryVisits', { count: groups.totalVisits })}</span>
        </div>
      )}

      {poppedGroup && (
        <ToolbarPopover open onClose={closePopover} anchorRef={anchorRef} placement="left-top" width={POPOVER_WIDTH} maxHeight={340} zIndex={POPOVER_Z_INDEX}>
          <div className="recent-project-history-pop">
            <div className="recent-project-history-pop-head">
              <span className="recent-project-history-tile" style={{ color: poppedAccent, background: `color-mix(in srgb, ${poppedAccent} 13%, transparent)` }}>
                <Folder className="h-3 w-3" strokeWidth={1.75} />
              </span>
              <span className="recent-project-history-pop-name">{projectLabel(poppedGroup)}</span>
              <span className="recent-project-history-count">{t('common.routeHistoryVisitCount', { count: poppedGroup.visitCount })}</span>
            </div>
            <div className="recent-project-history-pop-list">{poppedGroup.entries.map((entry, index) => renderPopoverRow(poppedGroup, entry, index === 0))}</div>
            <div className="recent-project-history-pop-foot">{t('common.routeHistoryJumpHint')}</div>
          </div>
        </ToolbarPopover>
      )}
    </aside>
  )
})
