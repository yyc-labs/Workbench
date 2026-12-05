import { ArrowDownToLine, FolderOpen, Search, X } from 'lucide-react'
import { type CSSProperties, memo, type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectInfo } from '../../shared/types'
import { useI18n } from '../i18n'
import { middleTruncatePath, projectDisplayName } from '../lib/projectDisplay'
import { useAppStore } from '../stores/appStore'
import { ProjectContextMenu } from './ProjectContextMenu'
import { ProjectMetaDialog } from './ProjectMetaDialog'
import { RunTasksDialog } from './run-tasks/RunTasksDialog'
import { Input } from './ui/input'

type RecentProjectDrawerCardProps = {
  project: RecentProjectListItem
  isContextActive: boolean
  isKeyboardActive: boolean
  /** 虚拟滚动定位:由抽屉按可见窗口计算并传入(top 绝对定位),非虚拟渲染时不传。 */
  style?: CSSProperties
  onHoverProject: (projectId: string) => void
  onSelectProject: (projectId: string) => void
  onMoveToBottom: (projectId: string) => void
  onOpenContextMenu: (projectId: string, x: number, y: number) => void
}

type RecentProjectsDrawerProps = {
  open: boolean
  currentProjectId?: string
  onClose: () => void
  onSelectProject: (projectId: string) => void
  onMoveToBottom: (projectId: string) => void
  onEditProjectMetadata: (projectId: string) => void
}

type RecentProjectListItem = Pick<ProjectInfo, 'id' | 'path' | 'name' | 'customName' | 'lastOpened'>

type ContextMenuState = {
  projectId: string
  x: number
  y: number
}

export type RecentProjectsMetaDialogHostProps = {
  projectId: string
  onClose: () => void
}

const DRAWER_TRANSITION_MS = 220
const DRAWER_CONTENT_REVEAL_MS = 70
const EMPTY_RECENT_PROJECTS: RecentProjectListItem[] = []
/** 列表项间距,与 styles/parts/code-drawers.css 中 .recent-project-drawer-list 的 gap 保持一致。 */
const LIST_GAP_PX = 6
/** 虚拟滚动上下各多渲染的条数,保证键盘/滚动切换时高亮项始终已渲染。 */
const VIRTUAL_OVERSCAN = 6

function getProjectById(projects: ProjectInfo[], projectId?: string | null): ProjectInfo | undefined {
  if (!projectId) return undefined
  return projects.find((project) => project.id === projectId)
}

/** 模糊匹配:先做字段子串匹配,再做子序列匹配(名称/路径按顺序包含查询字符)。 */
function fuzzyMatchProject(project: RecentProjectListItem, query: string): boolean {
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

const RecentProjectDrawerCard = memo(function RecentProjectDrawerCard({ project, isContextActive, isKeyboardActive, style, onHoverProject, onSelectProject, onMoveToBottom, onOpenContextMenu }: RecentProjectDrawerCardProps) {
  const { t, formatDateTime } = useI18n()

  return (
    <div
      id={`recent-project-option-${project.id}`}
      role="option"
      aria-selected={isKeyboardActive}
      style={style}
      className={`recent-project-drawer-item ${isContextActive ? 'is-context-active' : ''} ${isKeyboardActive ? 'is-keyboard-active' : ''}`}
      onMouseEnter={() => onHoverProject(project.id)}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onOpenContextMenu(project.id, event.clientX, event.clientY)
      }}
    >
      <button type="button" className="recent-project-drawer-open" onClick={() => onSelectProject(project.id)} title={project.path}>
        <span className="recent-project-drawer-name">{projectDisplayName(project)}</span>
        <span className="recent-project-drawer-meta">
          <span>{middleTruncatePath(project.path, 24, 18)}</span>
          <span>·</span>
          <span>{project.lastOpened ? formatDateTime(project.lastOpened) : t('common.notOpened')}</span>
        </span>
      </button>
      <button type="button" className="recent-project-drawer-move-bottom" title={t('common.moveToBottom')} onClick={() => onMoveToBottom(project.id)}>
        <ArrowDownToLine className="h-3.5 w-3.5" />
      </button>
    </div>
  )
})

export const RecentProjectsMetaDialogHost = memo(function RecentProjectsMetaDialogHost({ projectId, onClose }: RecentProjectsMetaDialogHostProps) {
  const project = useAppStore((s) => getProjectById(s.projects, projectId))
  const folders = useAppStore((s) => s.folders)
  const tags = useAppStore((s) => s.tags)
  const assignProjectFolder = useAppStore((s) => s.assignProjectFolder)
  const setProjectTags = useAppStore((s) => s.setProjectTags)
  const setProjectCustomName = useAppStore((s) => s.setProjectCustomName)
  const setProjectCustomType = useAppStore((s) => s.setProjectCustomType)
  const setProjectColor = useAppStore((s) => s.setProjectColor)

  if (!project) return null

  return <ProjectMetaDialog open project={project} folders={folders} tags={tags} onClose={onClose} onAssignFolder={assignProjectFolder} onSetProjectTags={setProjectTags} onSetProjectCustomName={setProjectCustomName} onSetProjectCustomType={setProjectCustomType} onSetProjectColor={setProjectColor} />
})

// Memoized: the host re-renders on every route change; stable host callbacks
// + memo keep the drawer (and its project cards) from re-rendering with it.
export const RecentProjectsDrawer = memo(function RecentProjectsDrawer({ open, currentProjectId, onClose, onSelectProject, onMoveToBottom, onEditProjectMetadata }: RecentProjectsDrawerProps) {
  const { t } = useI18n()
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
  const searchInputRef = useRef<HTMLInputElement>(null)
  const shouldScrollToActiveRef = useRef(false)
  const mouseXRef = useRef<number | null>(null)
  // 虚拟滚动:滚动容器/视口高度/滚动偏移,以及由隐藏探针卡片测出的单项高度
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const probeRef = useRef<HTMLDivElement | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [itemHeight, setItemHeight] = useState(0)
  const currentProject = useAppStore((s) => getProjectById(s.projects, currentProjectId))
  // Subscribe to the projects array reference only; deriving the sorted list
  // in a selector would re-run filter+sort on every store notification.
  const projects = useAppStore((s) => s.projects)
  const allProjects = useMemo(() => {
    if (!open && !shouldRender) return EMPTY_RECENT_PROJECTS
    return projects.filter((project) => project.id !== currentProjectId).sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0))
  }, [projects, currentProjectId, open, shouldRender])
  const trimmedQuery = query.trim()
  const visibleProjects = useMemo(() => {
    if (!trimmedQuery) return allProjects
    return allProjects.filter((project) => fuzzyMatchProject(project, trimmedQuery))
  }, [allProjects, trimmedQuery])
  const activeProjectId = visibleProjects[activeIndex]?.id
  const contextMenuProjectId = contextMenu?.projectId
  const contextMenuProject = useAppStore((s) => getProjectById(s.projects, contextMenuProjectId))
  const slotHeight = itemHeight > 0 ? itemHeight + LIST_GAP_PX : 0
  const virtualRange = useMemo(() => {
    if (slotHeight <= 0 || viewportHeight <= 0 || visibleProjects.length === 0) return null
    const start = Math.max(0, Math.floor(scrollTop / slotHeight) - VIRTUAL_OVERSCAN)
    const end = Math.min(visibleProjects.length, start + Math.ceil(viewportHeight / slotHeight) + VIRTUAL_OVERSCAN * 2)
    return { start, end }
  }, [slotHeight, viewportHeight, scrollTop, visibleProjects.length])

  const handleOpenContextMenu = useCallback((projectId: string, x: number, y: number) => {
    setContextMenu({ projectId, x, y })
  }, [])

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null)
  }, [])

  // Stable prop for the memoized context menu; contextMenuProject is a store
  // object whose reference only changes when the project itself is edited.
  const handleOpenRunConfig = useCallback(() => {
    if (!contextMenuProject) return
    setRunConfigProject(contextMenuProject)
    setRunConfigOpen(true)
  }, [contextMenuProject])

  const handleHoverProject = useCallback(
    (projectId: string) => {
      // 鼠标悬浮接管高亮时,丢弃可能残留的键盘滚动意图,避免触发一次意外滚动
      shouldScrollToActiveRef.current = false
      setActiveIndex((current) => {
        if (visibleProjects[current]?.id === projectId) return current
        const nextIndex = visibleProjects.findIndex((project) => project.id === projectId)
        return nextIndex === -1 ? current : nextIndex
      })
    },
    [visibleProjects],
  )

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        shouldScrollToActiveRef.current = true
        setActiveIndex((current) => Math.min(current + 1, Math.max(visibleProjects.length - 1, 0)))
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
        const project = visibleProjects[activeIndex]
        if (!project) return
        const rect = document.getElementById(`recent-project-option-${project.id}`)?.getBoundingClientRect()
        if (!rect) return
        // 等效右键菜单:优先用鼠标当前 x 作为起始位置(鼠标未经过抽屉时回退到激活项位置),y 取激活项底部;CardContextMenu 内部会做视口边界钳制
        const x = mouseXRef.current ?? rect.left + 12
        setContextMenu({ projectId: project.id, x, y: rect.bottom + 4 })
        return
      }
      if (event.key === 'Enter') {
        if (event.nativeEvent.isComposing) return
        const project = visibleProjects[activeIndex]
        if (project) onSelectProject(project.id)
      }
    },
    [activeIndex, onSelectProject, visibleProjects],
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
    // 组件常驻,全局记录最近鼠标 x,保证抽屉首次打开时就有可用的菜单起始位置;仅写 ref,无渲染开销
    const onMouseMove = (event: MouseEvent) => {
      mouseXRef.current = event.clientX
    }
    window.addEventListener('mousemove', onMouseMove, { passive: true })
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
    }
  }, [])

  // 虚拟滚动测量:布局阶段读取视口高度与探针卡片高度,保证首帧即按虚拟窗口渲染
  useLayoutEffect(() => {
    if (!shouldRender) return
    const container = scrollContainerRef.current
    if (container) setViewportHeight(container.clientHeight)
    const probe = probeRef.current
    if (probe) setItemHeight(probe.getBoundingClientRect().height)
  }, [shouldRender])

  // 监听滚动与容器尺寸变化,驱动虚拟窗口重算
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

  useEffect(() => {
    if (open) return
    setContextMenu(null)
    setRunConfigOpen(false)
    setRunConfigProject(null)
    setQuery('')
    setActiveIndex(0)
    shouldScrollToActiveRef.current = false
    const container = scrollContainerRef.current
    if (container) container.scrollTop = 0
    setScrollTop(0)
  }, [open])

  useEffect(() => {
    if (!open || !shouldRender) return
    searchInputRef.current?.focus()
  }, [open, shouldRender])

  useEffect(() => {
    shouldScrollToActiveRef.current = false
    setActiveIndex(0)
  }, [trimmedQuery])

  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(visibleProjects.length - 1, 0)))
  }, [visibleProjects.length])

  useEffect(() => {
    if (!activeProjectId || !shouldScrollToActiveRef.current) return
    shouldScrollToActiveRef.current = false
    document.getElementById(`recent-project-option-${activeProjectId}`)?.scrollIntoView({ block: 'nearest' })
  }, [activeProjectId])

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
              <p className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('common.recentProjects')}</p>
              <p className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('common.recentProjectsHint')}</p>
            </div>
            <div className="recent-project-drawer-current" title={currentProject?.path} aria-label={currentProject ? `${t('common.currentProject')}: ${projectDisplayName(currentProject)}` : undefined}>
              {currentProject ? projectDisplayName(currentProject) : null}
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

          <div className="recent-project-drawer-search">
            <Search className="recent-project-drawer-search-icon" />
            <Input
              ref={searchInputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder={t('common.searchProjects')}
              className="recent-project-drawer-search-input h-8 px-3 pl-9 text-xs"
              spellCheck={false}
              role="combobox"
              aria-expanded={visibleProjects.length > 0}
              aria-controls="recent-project-drawer-list"
              aria-activedescendant={activeProjectId ? `recent-project-option-${activeProjectId}` : undefined}
            />
          </div>

          <div ref={scrollContainerRef} className="recent-project-drawer-content">
            {visibleProjects.length > 0 && (
              <div ref={probeRef} aria-hidden="true" className="recent-project-drawer-item recent-project-drawer-probe">
                <div className="recent-project-drawer-open">
                  <span className="recent-project-drawer-name">Me</span>
                  <span className="recent-project-drawer-meta">
                    <span>0</span>
                  </span>
                </div>
              </div>
            )}
            {visibleProjects.length === 0 ? (
              <div className="recent-project-drawer-empty">
                <FolderOpen className="h-4 w-4" />
                <span>{trimmedQuery ? t('common.noRecentProjectMatches') : t('common.noRecentProjects')}</span>
              </div>
            ) : virtualRange ? (
              <div id="recent-project-drawer-list" role="listbox" className="recent-project-drawer-list is-virtual" style={{ height: visibleProjects.length * slotHeight - LIST_GAP_PX }}>
                {visibleProjects.slice(virtualRange.start, virtualRange.end).map((project, offset) => {
                  const index = virtualRange.start + offset
                  return (
                    <RecentProjectDrawerCard
                      key={project.id}
                      project={project}
                      style={{ top: index * slotHeight }}
                      isContextActive={contextMenuProjectId === project.id}
                      isKeyboardActive={index === activeIndex}
                      onHoverProject={handleHoverProject}
                      onSelectProject={onSelectProject}
                      onMoveToBottom={onMoveToBottom}
                      onOpenContextMenu={handleOpenContextMenu}
                    />
                  )
                })}
              </div>
            ) : (
              <div id="recent-project-drawer-list" role="listbox" className="recent-project-drawer-list">
                {visibleProjects.map((project, index) => (
                  <RecentProjectDrawerCard key={project.id} project={project} isContextActive={contextMenuProjectId === project.id} isKeyboardActive={index === activeIndex} onHoverProject={handleHoverProject} onSelectProject={onSelectProject} onMoveToBottom={onMoveToBottom} onOpenContextMenu={handleOpenContextMenu} />
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      {contextMenu && contextMenuProject && <ProjectContextMenu project={contextMenuProject} x={contextMenu.x} y={contextMenu.y} zIndex={20002} onClose={handleCloseContextMenu} onActionComplete={onClose} onEditMetadata={onEditProjectMetadata} onOpenRunConfig={handleOpenRunConfig} />}

      {runConfigOpen && runConfigProject && <RunTasksDialog project={runConfigProject} open onClose={closeRunConfigDialog} baseZIndex={20010} />}
    </>
  )
})
