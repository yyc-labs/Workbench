import { Folder } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ProjectInfo } from '../../../shared/types'
import { ProjectContextMenu } from '../../components/ProjectContextMenu'
import { RecentProjectsMetaDialogHost } from '../../components/RecentProjectsDrawer'
import { RunTasksDialog } from '../../components/run-tasks/RunTasksDialog'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { projectDisplayName } from '../../lib/projectDisplay'
import type { ProjectPane } from '../../lib/projectPaneNavigation'
import { useAppStore } from '../../stores/appStore'

const DEFAULT_RAIL_RECENT_COUNT = 10

type ContextMenuState = { projectId: string; x: number; y: number }

type HomeRecentProjectsRailProps = {
  projects: ProjectInfo[]
  onSelect: (id: string, pane?: ProjectPane) => void
}

function RecentProjectRailItem({ project, onSelect, onOpenContextMenu }: { project: ProjectInfo; onSelect: (id: string, pane?: ProjectPane) => void; onOpenContextMenu: (projectId: string, x: number, y: number) => void }) {
  const session = useAppStore((s) => s.sessions[project.id])
  const devStatus = useAppStore((s) => s.processes[project.id]?.status ?? 'stopped')
  const displayName = projectDisplayName(project)
  // 只在真有运行态时点缀状态点，空闲项目保持干净。
  const statusDotClass = session?.status === 'attached' || devStatus === 'running' ? 'bg-[color:var(--color-success)]' : session?.status === 'detached' ? 'bg-[color:var(--color-warning)]' : null

  return (
    <Tooltip content={project.path} side="left">
      <button
        type="button"
        aria-label={displayName}
        className="group flex w-full min-w-0 items-center gap-2.5 rounded-[14px] px-2 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]/60"
        onClick={() => onSelect(project.id)}
        onContextMenu={(event) => {
          event.preventDefault()
          onOpenContextMenu(project.id, event.clientX, event.clientY)
        }}
      >
        <span className="quiet-control relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-[color:var(--color-primary)]">
          <Folder className="h-4 w-4" strokeWidth={1.7} />
          {statusDotClass && <span className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-[color:var(--color-popover)] ${statusDotClass}`} />}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[color:var(--color-foreground)]">{displayName}</span>
      </button>
    </Tooltip>
  )
}

/**
 * 首页右侧悬浮轨道：最近打开的项目，只做快速入口；条数由设置项 homeRecentRailCount 控制（默认 10）。
 * 绝对定位悬浮在项目列表之上、不占布局宽度；卡片本体可点，周边空白放行底层滚动与点击。
 * 左键进代码页、右键复用项目卡片菜单，窄窗口下隐藏。
 */
export function HomeRecentProjectsRail({ projects, onSelect }: HomeRecentProjectsRailProps) {
  const { t } = useI18n()
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [metaDialogProjectId, setMetaDialogProjectId] = useState<string | null>(null)
  const [runConfigProject, setRunConfigProject] = useState<ProjectInfo | null>(null)
  const railRecentCount = useAppStore((s) => s.config.homeRecentRailCount ?? DEFAULT_RAIL_RECENT_COUNT)

  const recentProjects = useMemo(() => [...projects].sort((a, b) => (b.lastOpened ?? 0) - (a.lastOpened ?? 0)).slice(0, railRecentCount), [projects, railRecentCount])

  const contextMenuProject = useAppStore((s) => (contextMenu ? s.projects.find((project) => project.id === contextMenu.projectId) : undefined))

  useEffect(() => {
    if (contextMenu && !projects.some((project) => project.id === contextMenu.projectId)) setContextMenu(null)
  }, [contextMenu, projects])

  const handleOpenContextMenu = useCallback((projectId: string, x: number, y: number) => {
    setContextMenu({ projectId, x, y })
  }, [])
  const closeContextMenu = useCallback(() => setContextMenu(null), [])
  const closeMetaDialog = useCallback(() => setMetaDialogProjectId(null), [])
  const closeRunConfig = useCallback(() => setRunConfigProject(null), [])

  if (recentProjects.length === 0) return null

  return (
    <aside className="pointer-events-none absolute right-4 top-1/2 z-20 hidden max-h-[calc(100%-32px)] -translate-y-1/2 items-center min-[1100px]:flex">
      <div className="pointer-events-auto flex max-h-full min-h-0 w-[212px] flex-col rounded-[22px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] p-2 shadow-[var(--shadow-popover)] backdrop-blur-md">
        <div className="shrink-0 px-2 pb-1.5 pt-1">
          <p className="section-label">{t('home.recentProjectsRailTitle')}</p>
        </div>
        <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {recentProjects.map((project) => (
            <RecentProjectRailItem key={project.id} project={project} onSelect={onSelect} onOpenContextMenu={handleOpenContextMenu} />
          ))}
        </div>
      </div>

      {contextMenu && contextMenuProject && (
        <ProjectContextMenu project={contextMenuProject} x={contextMenu.x} y={contextMenu.y} onClose={closeContextMenu} onActionComplete={closeContextMenu} onEditMetadata={(projectId) => setMetaDialogProjectId(projectId)} onOpenRunConfig={() => setRunConfigProject(contextMenuProject)} />
      )}

      {metaDialogProjectId && <RecentProjectsMetaDialogHost projectId={metaDialogProjectId} onClose={closeMetaDialog} />}
      {runConfigProject && <RunTasksDialog project={runConfigProject} open onClose={closeRunConfig} />}
    </aside>
  )
}
