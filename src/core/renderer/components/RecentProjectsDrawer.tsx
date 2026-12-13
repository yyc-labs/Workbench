import { ArrowDownToLine, Folder, FolderOpen, MoreHorizontal, Search, Terminal, X } from 'lucide-react'
import { type CSSProperties, memo, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectInfo } from '../../shared/types'
import { resolveProjectAccentKey } from '../../shared/types/project'
import { useOpenProjectTerminal } from '../hooks/useOpenProjectTerminal'
import { useProjectPanelContextMenu } from '../hooks/useProjectPanelContextMenu'
import { useI18n, useLocale } from '../i18n'
import { middleTruncatePath, projectDisplayName } from '../lib/projectDisplay'
import { formatRecentProjectOpened } from '../lib/recentProjectTime'
import { useAppStore } from '../stores/appStore'
import { ProjectContextMenu } from './ProjectContextMenu'
import { ProjectMetaDialog } from './ProjectMetaDialog'
import { RecentProjectDetailPanel } from './RecentProjectDetailPanel'
import { RecentProjectOverviewPanel } from './RecentProjectOverviewPanel'
import { RecentProjectsLeftArt } from './RecentProjectsLeftArt'
import { RouteCatalogPanel } from './RouteCatalogPanel'
import { RouteHistoryPanel } from './RouteHistoryPanel'
import { RunTasksDialog } from './run-tasks/RunTasksDialog'
import { Input } from './ui/input'

type RecentProjectsDrawerProps = {
  open: boolean
  currentProjectId?: string
  onClose: () => void
  onSelectProject: (projectId: string) => void
  onMoveToBottom: (projectId: string) => void
  onEditProjectMetadata: (projectId: string) => void
  onManageProjectLinks: (projectId: string) => void
}

type ContextMenuState = {
  projectId: string
  x: number
  y: number
}

export type RecentProjectsMetaDialogHostProps = {
  projectId: string
  onClose: () => void
}

type RailEntry = { kind: 'group'; key: 'pinned' | 'today' | 'earlier'; label: string; count: number } | { kind: 'project'; project: ProjectInfo }

const DRAWER_TRANSITION_MS = 220
const DRAWER_CONTENT_REVEAL_MS = 70
/** 列表行与分组标题高度：虚拟窗口按这两个常量计算绝对定位。 */
const ROW_HEIGHT = 48
const GROUP_HEIGHT = 28
/** 虚拟滚动上下各多渲染的行数，保证键盘切换时高亮项始终已渲染。 */
const VIRTUAL_OVERSCAN = 8

function getProjectById(projects: ProjectInfo[], projectId?: string | null): ProjectInfo | undefined {
  if (!projectId) return undefined
  return projects.find((project) => project.id === projectId)
}

function sortByLastOpened(a: ProjectInfo, b: ProjectInfo): number {
  return (b.lastOpened ?? 0) - (a.lastOpened ?? 0)
}

function startOfToday(now = Date.now()): number {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** 模糊匹配：先做字段子串匹配，再做子序列匹配（名称/路径按顺序包含查询字符）。 */
function fuzzyMatchProject(project: ProjectInfo, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return true
  const fields = [project.customName ?? '', project.name ?? '', project.path]
  if (fields.some((field) => field.toLowerCase().includes(normalizedQuery))) return true
  const targets = [projectDisplayName(project), project.path]
  return targets.some((target) => {
    const normalizedTarget = target.toLowerCase()
    let cursor = 0
    for (const char of normalizedTarget) {
      if (char === normalizedQuery[cursor]) cursor += 1
      if (cursor === normalizedQuery.length) return true
    }
    return false
  })
}

type RecentProjectRailItemProps = {
  project: ProjectInfo
  isCurrent: boolean
  isContextActive: boolean
  isKeyboardActive: boolean
  /** 虚拟滚动定位：由抽屉按可见窗口计算并传入（top 绝对定位）。 */
  style?: CSSProperties
  onHoverProject: (projectId: string) => void
  onSelectProject: (projectId: string) => void
  onMoveToBottom: (projectId: string) => void
  onOpenTerminal: (projectId: string) => void
  onOpenContextMenu: (projectId: string, x: number, y: number) => void
}

const RecentProjectRailItem = memo(function RecentProjectRailItem({ project, isCurrent, isContextActive, isKeyboardActive, style, onHoverProject, onSelectProject, onMoveToBottom, onOpenTerminal, onOpenContextMenu }: RecentProjectRailItemProps) {
  const { t } = useI18n()
  const locale = useLocale()
  const session = useAppStore((s) => s.sessions[project.id])
  const accent = `var(--project-accent-${resolveProjectAccentKey(project)})`
  const runtimeTone = session?.status === 'attached' ? 'is-ok' : session?.status === 'detached' ? 'is-warn' : 'is-off'
  const runtimeLabel = session?.status === 'attached' ? t('common.active') : session?.status === 'detached' ? t('common.background') : t('common.offline')
  const openedLabel = project.lastOpened
    ? formatRecentProjectOpened(project.lastOpened, locale, {
        today: t('common.recentProjectsToday'),
        yesterday: t('common.recentProjectsYesterday'),
        notOpened: t('common.notOpened'),
        unknown: t('common.unknownTime'),
      })
    : ''

  return (
    <div
      id={`recent-project-option-${project.id}`}
      role="option"
      tabIndex={-1}
      aria-selected={isKeyboardActive}
      style={style}
      className={`recent-project-rail-item ${isContextActive ? 'is-context-active' : ''} ${isKeyboardActive ? 'is-keyboard-active' : ''}`}
      onMouseEnter={() => onHoverProject(project.id)}
      onClick={(event) => {
        // 行内按钮各自处理动作；点到其余区域（时间、运行状态等）等同点击卡片进入项目。
        if (event.target instanceof Element && event.target.closest('button')) return
        onSelectProject(project.id)
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onOpenContextMenu(project.id, event.clientX, event.clientY)
      }}
    >
      <span className="recent-project-rail-tile" style={{ color: accent, background: `color-mix(in srgb, ${accent} 13%, transparent)` }}>
        <Folder className="h-3.5 w-3.5" strokeWidth={1.7} />
      </span>
      <button type="button" className="recent-project-rail-open" onClick={() => onSelectProject(project.id)} title={project.path}>
        <span className="recent-project-rail-name">
          <span className="recent-project-rail-name-text">{projectDisplayName(project)}</span>
          {isCurrent && <span className="recent-project-rail-current">{t('common.recentProjectsCurrent')}</span>}
          {project.pinned && <span className="recent-project-rail-pin" title={t('common.pinned')} />}
        </span>
        <span className="recent-project-rail-path">{middleTruncatePath(project.path, 30, 14)}</span>
      </button>
      <div className="recent-project-rail-meta">
        {openedLabel && <span className="recent-project-rail-when">{openedLabel}</span>}
        <span className={`recent-project-rail-runtime ${runtimeTone}`} title={`${t('common.runtime')} · ${runtimeLabel}`}>
          <i />
          {runtimeLabel}
        </span>
        <span className="recent-project-rail-actions">
          <button
            type="button"
            className="recent-project-rail-action"
            title={t('common.terminal')}
            aria-label={t('common.terminal')}
            onClick={(event) => {
              event.stopPropagation()
              onOpenTerminal(project.id)
            }}
          >
            <Terminal className="h-3 w-3" />
          </button>
          <button
            type="button"
            className="recent-project-rail-action"
            title={t('common.moreActions')}
            aria-label={t('common.moreActions')}
            onClick={(event) => {
              event.stopPropagation()
              onOpenContextMenu(project.id, event.clientX, event.clientY)
            }}
          >
            <MoreHorizontal className="h-3 w-3" />
          </button>
        </span>
        <button
          type="button"
          className="recent-project-rail-move"
          title={t('common.moveToBottom')}
          onClick={(event) => {
            event.stopPropagation()
            onMoveToBottom(project.id)
          }}
        >
          <ArrowDownToLine className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
})

export const RecentProjectsMetaDialogHost = memo(function RecentProjectsMetaDialogHost({ projectId, onClose }: RecentProjectsMetaDialogHostProps) {
  const project = useAppStore((s) => getProjectById(s.projects, projectId))
  const folders = useAppStore((s) => s.folders)
  const tags = useAppStore((s) => s.tags)
  const updateProjectMeta = useAppStore((s) => s.updateProjectMeta)

  if (!project) return null

  return <ProjectMetaDialog open project={project} folders={folders} tags={tags} onClose={onClose} onSaveMeta={updateProjectMeta} />
})

// Memoized: the host re-renders on every route change; stable host callbacks
// + memo keep the drawer (and its rows) from re-rendering with it.
export const RecentProjectsDrawer = memo(function RecentProjectsDrawer({ open, currentProjectId, onClose, onSelectProject, onMoveToBottom, onEditProjectMetadata, onManageProjectLinks }: RecentProjectsDrawerProps) {
  const { t } = useI18n()
  const openProjectTerminal = useOpenProjectTerminal()
  const [shouldRender, setShouldRender] = useState(open)
  const [visible, setVisible] = useState(open)
  const [contentVisible, setContentVisible] = useState(open)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [runConfigOpen, setRunConfigOpen] = useState(false)
  // Stable callback so memoized RunTasksDialog doesn't re-render with the drawer.
  const closeRunConfigDialog = useCallback(() => setRunConfigOpen(false), [])
  const [runConfigProject, setRunConfigProject] = useState<ProjectInfo | null>(null)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  // 窄窗（<1040 抽屉宽度）下，资料收进「更多」浮层。
  const [narrowMoreOpen, setNarrowMoreOpen] = useState(false)
  const narrowBarRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const infoPaneRef = useRef<HTMLDivElement | null>(null)
  const shouldScrollToActiveRef = useRef(false)
  const initialActiveAppliedRef = useRef(false)
  const mouseXRef = useRef<number | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  // Subscribe to the projects array reference only; grouping/sorting is derived below.
  const projects = useAppStore((s) => s.projects)

  const trimmedQuery = query.trim()
  const filteredProjects = useMemo(() => {
    const base = trimmedQuery ? projects.filter((project) => fuzzyMatchProject(project, trimmedQuery)) : projects
    const pinned = base.filter((project) => project.pinned).sort(sortByLastOpened)
    const rest = base.filter((project) => !project.pinned).sort(sortByLastOpened)
    const todayStart = startOfToday()
    const today = rest.filter((project) => (project.lastOpened ?? 0) >= todayStart)
    const earlier = rest.filter((project) => (project.lastOpened ?? 0) < todayStart)
    return { pinned, today, earlier }
  }, [projects, trimmedQuery])

  const entries = useMemo<RailEntry[]>(() => {
    const result: RailEntry[] = []
    const pushGroup = (key: 'pinned' | 'today' | 'earlier', label: string, items: ProjectInfo[]) => {
      if (items.length === 0) return
      result.push({ kind: 'group', key, label, count: items.length })
      for (const project of items) result.push({ kind: 'project', project })
    }
    pushGroup('pinned', t('common.pinned'), filteredProjects.pinned)
    pushGroup('today', t('common.recentProjectsToday'), filteredProjects.today)
    pushGroup('earlier', t('common.recentProjectsEarlier'), filteredProjects.earlier)
    return result
  }, [filteredProjects, t])

  const orderedProjects = useMemo(() => entries.flatMap((entry) => (entry.kind === 'project' ? [entry.project] : [])), [entries])
  const activeProject = orderedProjects[Math.min(activeIndex, Math.max(orderedProjects.length - 1, 0))]
  const activeProjectId = activeProject?.id

  const layoutRows = useMemo(() => {
    let top = 0
    const rows = entries.map((entry) => {
      const height = entry.kind === 'group' ? GROUP_HEIGHT : ROW_HEIGHT
      const row = { entry, top, height }
      top += height
      return row
    })
    return { rows, totalHeight: top }
  }, [entries])

  const virtualRows = useMemo(() => {
    if (layoutRows.rows.length === 0) return []
    const maxScrollTop = Math.max(0, layoutRows.totalHeight - viewportHeight)
    const effectiveScrollTop = Math.min(Math.max(scrollTop, 0), maxScrollTop)
    const overscanPx = VIRTUAL_OVERSCAN * ROW_HEIGHT
    const from = effectiveScrollTop - overscanPx
    const to = effectiveScrollTop + viewportHeight + overscanPx
    return layoutRows.rows.filter((row) => row.top + row.height >= from && row.top <= to)
  }, [layoutRows, scrollTop, viewportHeight])

  const contextMenuProjectId = contextMenu?.projectId
  const contextMenuProject = useAppStore((s) => getProjectById(s.projects, contextMenuProjectId))

  const handleOpenContextMenu = useCallback((projectId: string, x: number, y: number) => {
    setContextMenu({ projectId, x, y })
  }, [])

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null)
  }, [])

  const handleOpenRunConfig = useCallback(() => {
    if (!contextMenuProject) return
    setRunConfigProject(contextMenuProject)
    setRunConfigOpen(true)
  }, [contextMenuProject])

  const handleHoverProject = useCallback(
    (projectId: string) => {
      // 鼠标悬浮接管高亮时，丢弃可能残留的键盘滚动意图，避免触发一次意外滚动
      shouldScrollToActiveRef.current = false
      setActiveIndex((current) => {
        if (orderedProjects[current]?.id === projectId) return current
        const nextIndex = orderedProjects.findIndex((project) => project.id === projectId)
        return nextIndex === -1 ? current : nextIndex
      })
    },
    [orderedProjects],
  )

  const handleRowOpenTerminal = useCallback(
    (projectId: string) => {
      openProjectTerminal(projectId)
      onClose()
    },
    [openProjectTerminal, onClose],
  )

  const handleWingEnter = useCallback(() => {
    if (!activeProjectId) return
    onSelectProject(activeProjectId)
  }, [activeProjectId, onSelectProject])

  const handleWingTerminal = useCallback(() => {
    if (!activeProjectId) return
    openProjectTerminal(activeProjectId)
    onClose()
  }, [activeProjectId, openProjectTerminal, onClose])

  const handleWingEditMetadata = useCallback(() => {
    if (!activeProjectId) return
    onClose()
    onEditProjectMetadata(activeProjectId)
  }, [activeProjectId, onClose, onEditProjectMetadata])

  const handleWingManageLinks = useCallback(() => {
    if (!activeProjectId) return
    onClose()
    onManageProjectLinks(activeProjectId)
  }, [activeProjectId, onClose, onManageProjectLinks])

  const handleWingOpenContextMenu = useCallback(
    (x: number, y: number) => {
      if (!activeProjectId) return
      handleOpenContextMenu(activeProjectId, x, y)
    },
    [activeProjectId, handleOpenContextMenu],
  )

  useProjectPanelContextMenu(infoPaneRef, handleWingOpenContextMenu)

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        shouldScrollToActiveRef.current = true
        setActiveIndex((current) => Math.min(current + 1, Math.max(orderedProjects.length - 1, 0)))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        shouldScrollToActiveRef.current = true
        setActiveIndex((current) => Math.max(current - 1, 0))
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        const project = orderedProjects[activeIndex]
        if (!project) return
        const rect = document.getElementById(`recent-project-option-${project.id}`)?.getBoundingClientRect()
        if (!rect) return
        // 等效右键菜单：优先用鼠标当前 x 作为起始位置（鼠标未经过抽屉时回退到激活项位置），y 取激活项底部；CardContextMenu 内部会做视口边界钳制
        const x = mouseXRef.current ?? rect.left + 12
        setContextMenu({ projectId: project.id, x, y: rect.bottom + 4 })
        return
      }
      if (event.key === 'Enter') {
        if (event.nativeEvent.isComposing) return
        const project = orderedProjects[activeIndex]
        if (project) onSelectProject(project.id)
      }
    },
    [activeIndex, onSelectProject, orderedProjects],
  )

  useEffect(() => {
    if (open) {
      setShouldRender(true)
      setContentVisible(false)
      const enterTimer = window.setTimeout(() => setVisible(true), 16)
      const revealTimer = window.setTimeout(() => setContentVisible(true), DRAWER_CONTENT_REVEAL_MS)
      return () => {
        window.clearTimeout(enterTimer)
        window.clearTimeout(revealTimer)
      }
    }
    setContentVisible(false)
    setVisible(false)
    const closeTimer = window.setTimeout(() => setShouldRender(false), DRAWER_TRANSITION_MS)
    return () => {
      window.clearTimeout(closeTimer)
    }
  }, [open])

  useEffect(() => {
    // 组件常驻，全局记录最近鼠标 x，保证抽屉首次打开时就有可用的菜单起始位置；仅写 ref，无渲染开销
    const onMouseMove = (event: MouseEvent) => {
      mouseXRef.current = event.clientX
    }
    window.addEventListener('mousemove', onMouseMove, { passive: true })
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
    }
  }, [])

  // 布局阶段读取视口高度，保证首帧即按虚拟窗口渲染
  useLayoutEffect(() => {
    if (!shouldRender) return
    const container = scrollContainerRef.current
    if (container) setViewportHeight(container.clientHeight)
  }, [shouldRender])

  // 监听滚动与容器尺寸变化，驱动虚拟窗口重算
  useEffect(() => {
    if (!shouldRender) return
    const container = scrollContainerRef.current
    if (!container) return
    const onScroll = () => setScrollTop(container.scrollTop)
    container.addEventListener('scroll', onScroll, { passive: true })
    const resizeObserver = new ResizeObserver(() => setViewportHeight(container.clientHeight))
    resizeObserver.observe(container)
    return () => {
      container.removeEventListener('scroll', onScroll)
      resizeObserver.disconnect()
    }
  }, [shouldRender])

  useEffect(() => {
    if (!shouldRender) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [shouldRender, onClose])

  // 窄窗「更多」浮层：点击浮层与身份条之外的区域收起。
  useEffect(() => {
    if (!narrowMoreOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (narrowBarRef.current?.contains(target)) return
      setNarrowMoreOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [narrowMoreOpen])

  useEffect(() => {
    if (open) return
    setContextMenu(null)
    setRunConfigOpen(false)
    setRunConfigProject(null)
    setNarrowMoreOpen(false)
    setQuery('')
    setActiveIndex(0)
    shouldScrollToActiveRef.current = false
    initialActiveAppliedRef.current = false
    const container = scrollContainerRef.current
    if (container) container.scrollTop = 0
    setScrollTop(0)
  }, [open])

  useEffect(() => {
    if (!open || !shouldRender) return
    searchInputRef.current?.focus()
  }, [open, shouldRender])

  // 打开时默认选中当前项目；仅首次分组结果生效，之后交给悬浮/键盘。
  useEffect(() => {
    if (!open || initialActiveAppliedRef.current || orderedProjects.length === 0) return
    initialActiveAppliedRef.current = true
    const index = currentProjectId ? orderedProjects.findIndex((project) => project.id === currentProjectId) : 0
    shouldScrollToActiveRef.current = true
    setActiveIndex(index >= 0 ? index : 0)
  }, [open, orderedProjects, currentProjectId])

  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(orderedProjects.length - 1, 0)))
  }, [orderedProjects.length])

  useEffect(() => {
    if (!activeProjectId || !shouldScrollToActiveRef.current) return
    shouldScrollToActiveRef.current = false
    const element = document.getElementById(`recent-project-option-${activeProjectId}`)
    if (element) {
      element.scrollIntoView({ block: 'nearest' })
      return
    }
    // 目标行尚未进入虚拟窗口（打开时默认选中较靠后的当前项目）：直接按布局偏移滚动。
    const row = layoutRows.rows.find((item) => item.entry.kind === 'project' && item.entry.project.id === activeProjectId)
    const container = scrollContainerRef.current
    if (row && container) container.scrollTop = Math.max(0, row.top - ROW_HEIGHT)
  }, [activeProjectId, layoutRows])

  useEffect(() => {
    if (!contextMenuProjectId || contextMenuProject) return
    setContextMenu(null)
  }, [contextMenuProject, contextMenuProjectId])

  if (!shouldRender) return null

  return (
    <>
      <button type="button" data-allow-recent-gesture="true" className={`fixed inset-0 z-[20000] bg-[color:var(--color-background-sunken)]/42 backdrop-blur-[3px] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`} aria-label={t('common.closeRecentProjectsBackdrop')} onClick={onClose} />

      <aside className={`recent-project-drawer ${visible ? 'is-open' : ''}`} data-allow-recent-gesture="true" data-recent-project-drawer-open={open ? 'true' : 'false'}>
        <div className={`flex h-full min-h-0 flex-col transition-opacity duration-150 ${contentVisible ? 'opacity-100' : 'opacity-0'}`}>
          <div className="recent-project-drawer-header">
            <div className="min-w-0">
              <p className="recent-project-drawer-title">
                {t('common.recentProjects')}
                <span className="recent-project-drawer-count">{projects.length}</span>
              </p>
              <p className="recent-project-drawer-hint">{t('common.recentProjectsHint')}</p>
            </div>
            <button
              type="button"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background)]/72 text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onClose}
              title={t('common.close')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeProject && (
            <div ref={narrowBarRef} className="recent-project-drawer-narrowbar">
              <RecentProjectOverviewPanel project={activeProject} variant="strip" isCurrentProject={activeProject.id === currentProjectId} onEnterProject={handleWingEnter} onOpenTerminal={handleWingTerminal} onEditMetadata={handleWingEditMetadata} onOpenContextMenu={handleWingOpenContextMenu} />
              <div className="recent-project-narrowbar-actions">
                <button type="button" className="recent-project-narrowbar-enter" onClick={handleWingEnter}>
                  {t('common.recentProjectsEnter')}
                </button>
                <button type="button" className="recent-project-detail-icon" aria-haspopup="dialog" aria-expanded={narrowMoreOpen} title={t('common.moreActions')} onClick={() => setNarrowMoreOpen((value) => !value)}>
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </div>
              {narrowMoreOpen && (
                <div className="recent-project-narrow-more" role="dialog" aria-label={t('common.moreActions')}>
                  <RecentProjectDetailPanel project={activeProject} variant="popover" onManageLinks={handleWingManageLinks} onOpenContextMenu={handleWingOpenContextMenu} />
                </div>
              )}
            </div>
          )}

          <div className={`recent-project-drawer-split ${activeProject ? '' : 'is-empty'}`}>
            {activeProject && (
              <div ref={infoPaneRef} className="recent-project-drawer-info">
                <RecentProjectsLeftArt />
              </div>
            )}
            <div className="recent-project-drawer-rail">
              <div className="recent-project-drawer-search">
                <Search className="recent-project-drawer-search-icon" />
                <Input
                  ref={searchInputRef}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    shouldScrollToActiveRef.current = false
                    setActiveIndex(0)
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={t('common.searchProjects')}
                  className="recent-project-drawer-search-input h-8 px-3 pl-9 pr-12"
                  textSize="xs"
                  spellCheck={false}
                  role="combobox"
                  aria-expanded={entries.length > 0}
                  aria-controls="recent-project-drawer-list"
                  aria-activedescendant={activeProjectId ? `recent-project-option-${activeProjectId}` : undefined}
                />
                <span className="recent-project-drawer-search-esc">Esc</span>
              </div>

              <div ref={scrollContainerRef} className="recent-project-drawer-content">
                {orderedProjects.length === 0 ? (
                  <div className="recent-project-drawer-empty">
                    <FolderOpen className="h-4 w-4" />
                    <span>{trimmedQuery ? t('common.noRecentProjectMatches') : t('common.noRecentProjects')}</span>
                  </div>
                ) : (
                  <div id="recent-project-drawer-list" role="listbox" className="recent-project-drawer-list" style={{ height: layoutRows.totalHeight }}>
                    {virtualRows.map((row) =>
                      row.entry.kind === 'group' ? (
                        <div key={`group-${row.entry.key}`} className="recent-project-rail-group" style={{ top: row.top }} role="presentation">
                          <span>{row.entry.label}</span>
                          <span className="recent-project-rail-group-count">{row.entry.count}</span>
                        </div>
                      ) : (
                        <RecentProjectRailItem
                          key={row.entry.project.id}
                          project={row.entry.project}
                          style={{ top: row.top }}
                          isCurrent={row.entry.project.id === currentProjectId}
                          isContextActive={contextMenuProjectId === row.entry.project.id}
                          isKeyboardActive={row.entry.project.id === activeProjectId}
                          onHoverProject={handleHoverProject}
                          onSelectProject={onSelectProject}
                          onMoveToBottom={onMoveToBottom}
                          onOpenTerminal={handleRowOpenTerminal}
                          onOpenContextMenu={handleOpenContextMenu}
                        />
                      ),
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="recent-project-drawer-right">
              <RouteHistoryPanel onClose={onClose} />
              <RouteCatalogPanel onClose={onClose} />
            </div>
          </div>

          <div className="recent-project-drawer-footer">
            <div className="recent-project-drawer-hint-group">
              <span className="recent-project-drawer-key-hint">
                <kbd className="recent-project-drawer-kbd">↑</kbd>
                <kbd className="recent-project-drawer-kbd">↓</kbd>
                {t('common.recentProjectsNavigate')}
              </span>
              <span className="recent-project-drawer-key-hint">
                <kbd className="recent-project-drawer-kbd">↵</kbd>
                {t('common.recentProjectsSwitch')}
              </span>
              <span className="recent-project-drawer-key-hint">
                <kbd className="recent-project-drawer-kbd">→</kbd>
                {t('common.recentProjectsMenu')}
              </span>
              <span className="recent-project-drawer-key-hint">
                <kbd className="recent-project-drawer-kbd">Esc</kbd>
                {t('common.close')}
              </span>
            </div>
            <span>{t('common.recentProjectsCount', { count: orderedProjects.length })}</span>
          </div>
        </div>
      </aside>

      {contextMenu && contextMenuProject && (
        <ProjectContextMenu project={contextMenuProject} x={contextMenu.x} y={contextMenu.y} zIndex={20002} onClose={handleCloseContextMenu} onActionComplete={onClose} onEditMetadata={onEditProjectMetadata} onManageLinks={onManageProjectLinks} onEnterProject={onSelectProject} onOpenRunConfig={handleOpenRunConfig} />
      )}

      {runConfigOpen && runConfigProject && <RunTasksDialog project={runConfigProject} open onClose={closeRunConfigDialog} baseZIndex={20010} />}
    </>
  )
})
