import { useCallback, useMemo, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { ProjectHeaderActions } from '../../components/ProjectHeaderActions'
import { ProjectPageShell, useProjectHeaderCollapsed } from '../../components/ProjectPageShell'
import type { ProjectPaneTab } from '../../components/ProjectPaneTabs'
import { ProjectRunTasksDialog } from '../../components/run-tasks/ProjectRunTasksDialog'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { useI18n } from '../../i18n'
import { projectDisplayName } from '../../lib/projectDisplay'
import { preloadProjectPane } from '../../lib/projectPagePreload'
import { useAppStore } from '../../stores/appStore'
import { SessionHistoryPanel } from './SessionHistoryPanel'
import { SessionProjectContextMenu } from './SessionProjectContextMenu'

export function SessionsPage() {
  const { t } = useI18n()
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const goBack = useBackToPreviousRoute(projectId ? `/project/${projectId}/code` : '/')
  const location = useLocation()
  const focusSessionKey = (location.state as { focusSessionKey?: string } | null)?.focusSessionKey ?? null
  const [projectHeaderCollapsed, setProjectHeaderCollapsed] = useProjectHeaderCollapsed()
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null)
  // 右键卡片里再右键「启动/停止项目」打开的任务管理弹窗：卡片关闭即卸载，弹窗按项目 id 留在页面层。
  const [runTasksProjectId, setRunTasksProjectId] = useState<string | null>(null)
  const closeRunTasksDialog = useCallback(() => setRunTasksProjectId(null), [])
  const project = useAppStore((s) => {
    const found = s.projects.find((item) => item.id === projectId)
    if (!found) return undefined
    return { id: found.id, path: found.path, name: found.name, customName: found.customName, pinned: found.pinned, aiRuntimeProfileId: found.aiRuntimeProfileId, cli: found.cli }
  }, shallow)
  const projectNames = useAppStore((s) => s.projects, shallow)
  const projectNameMap = useMemo(() => new Map(projectNames.map((item) => [item.id, projectDisplayName(item)])), [projectNames])

  const handleOpenProjectSession = useCallback(
    (targetProjectId: string, sessionKey: string) => {
      navigate(`/project/${targetProjectId}/sessions`, { state: { focusSessionKey: sessionKey } })
    },
    [navigate],
  )

  const navigateToPane = useCallback(
    (pane: ProjectPaneTab) => {
      if (!projectId) return
      navigate(`/project/${projectId}/${pane}`)
    },
    [navigate, projectId],
  )

  const handleSelectPane = useCallback(
    (pane: ProjectPaneTab) => {
      if (pane === 'sessions') return
      navigateToPane(pane)
    },
    [navigateToPane],
  )

  return (
    <ProjectPageShell
      title={project ? projectDisplayName(project) : t('common.workspace')}
      titleTooltip={project?.path}
      onBack={goBack}
      activePane="sessions"
      onPreloadPane={preloadProjectPane}
      onSelectPane={handleSelectPane}
      projectHeaderCollapsed={projectHeaderCollapsed}
      onProjectHeaderCollapsedChange={setProjectHeaderCollapsed}
      actions={projectId ? <ProjectHeaderActions projectId={projectId} /> : undefined}
      bleed
      contentClassName="flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      <div
        className="flex min-h-0 flex-1 flex-col"
        onContextMenu={(event) => {
          if (!project) return
          event.preventDefault()
          setMenuPosition({ x: event.clientX, y: event.clientY })
        }}
      >
        {projectId && project ? (
          <SessionHistoryPanel projectId={projectId} projectPath={project.path} focusSessionKey={focusSessionKey} projectNames={projectNameMap} onOpenProjectSession={handleOpenProjectSession} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-[color:var(--color-muted-foreground)]">{t('common.workspace')}</div>
        )}
        {project && menuPosition && <SessionProjectContextMenu project={project} position={menuPosition} onClose={() => setMenuPosition(null)} onOpenRunTasks={() => setRunTasksProjectId(project.id)} />}
        {runTasksProjectId ? <ProjectRunTasksDialog projectId={runTasksProjectId} onClose={closeRunTasksDialog} /> : null}
      </div>
    </ProjectPageShell>
  )
}
