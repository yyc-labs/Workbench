import { ArrowUpRight, ListTree, Play, RefreshCw, Square } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { getActiveRunTaskUrls, isPrimaryRunTaskUrlPending } from '../../shared/runTasks'
import { useOpenProjectTerminal } from '../hooks/useOpenProjectTerminal'
import { useProjectDevUrlLauncher } from '../hooks/useProjectDevUrlLauncher'
import { useI18n } from '../i18n'
import { buildDevUrlLinkItems } from '../lib/devUrlLinks'
import { useProjectDocLinks } from '../pages/detail/useProjectDocLinks'
import { useAppStore } from '../stores/appStore'
import { ProjectDocLinksDialog } from './ProjectDocLinksDialog'
import { ProjectLinksTrigger } from './ProjectLinksTrigger'
import { RunTasksDialog } from './run-tasks/RunTasksDialog'
import { RunTasksQuickCard } from './run-tasks/RunTasksQuickCard'
import { UrlPopover } from './UrlPopover'

const EMPTY_URLS: string[] = []

type ProjectHeaderActionsProps = {
  projectId: string
  /** 打开运行任务管理。页面已有该弹窗时传入；不传则由本组件自带一份。 */
  onOpenRunTasks?: () => void
  /** 打开链接管理。页面已有该弹窗时传入；不传则由本组件自带一份。 */
  onOpenLinksManager?: () => void
  /** 一键启动按钮右键打开终端。页面需要定位到自己的终端会话时传入。 */
  onOpenTerminal?: () => void
}

/**
 * 项目子路由共用的头部操作组：运行任务、一键启动（含来源终端标签的开发链接）、
 * 资料链接、启动/停止。状态全部从 store 派生，页面只需给出 projectId。
 */
export function ProjectHeaderActions({ projectId, onOpenRunTasks, onOpenLinksManager, onOpenTerminal }: ProjectHeaderActionsProps) {
  const { t } = useI18n()
  const project = useAppStore((s) => s.projects.find((item) => item.id === projectId))
  const processStatus = useAppStore((s) => s.processes[projectId]?.status ?? 'stopped')
  const processUrls = useAppStore((s) => s.processUrls[projectId] ?? EMPTY_URLS)
  const runTaskStates = useAppStore((s) => s.runTaskStates[projectId])
  const runTaskConfig = useAppStore((s) => s.runTaskConfigs[projectId])
  const loadRunTaskConfig = useAppStore((s) => s.loadRunTaskConfig)
  const startProject = useAppStore((s) => s.startProject)
  const stopProject = useAppStore((s) => s.stopProject)
  const startAllRunTasks = useAppStore((s) => s.startAllRunTasks)
  const stopAllRunTasks = useAppStore((s) => s.stopAllRunTasks)
  const openProjectTerminal = useOpenProjectTerminal()
  const [fallbackRunTasksOpen, setFallbackRunTasksOpen] = useState(false)
  const [fallbackLinksOpen, setFallbackLinksOpen] = useState(false)

  const projectPath = project?.path ?? ''
  const isRunning = processStatus === 'running'
  const isStopping = processStatus === 'stopping'
  const hasActiveRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting' || item.state === 'ready' || item.state === 'running' || item.state === 'stopping'))
  const hasStartingRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting'))
  // Starting always goes through the run-task pipeline, so task activity counts as project activity.
  const isActive = isRunning || isStopping || hasActiveRunTasks
  const isDevReady = (isRunning && processUrls.length > 0) || (hasActiveRunTasks && !hasStartingRunTasks)
  const runTaskUrls = useMemo(() => getActiveRunTaskUrls(runTaskConfig, runTaskStates), [runTaskConfig, runTaskStates])
  const primaryUrlPending = useMemo(() => isPrimaryRunTaskUrlPending(runTaskConfig, runTaskStates), [runTaskConfig, runTaskStates])
  const devUrlLinkItems = useMemo(() => buildDevUrlLinkItems({ processUrls, processLabel: t('project.devUrlDefaultTerminal'), runTaskConfig, runTaskStates }), [processUrls, runTaskConfig, runTaskStates, t])

  useEffect(() => {
    if (!project || runTaskConfig !== undefined) return
    void loadRunTaskConfig(projectId, projectPath)
  }, [loadRunTaskConfig, project, projectId, projectPath, runTaskConfig])

  const { pendingOpenDevUrl, startAndOpenDevUrl } = useProjectDevUrlLauncher({
    projectId,
    processStatus,
    processUrls,
    runStartupMode: project?.runStartupMode,
    startProject,
    extraUrls: runTaskUrls,
    primaryUrlPending,
    isStartPending: hasStartingRunTasks,
    start: () =>
      startAllRunTasks(projectId, projectPath).then((result) => {
        if (!result.started && result.error) console.warn('[ProjectHeaderActions] start all run tasks failed:', result.error)
        return result.started
      }),
  })

  const { docMenuItems, docLinkTagOptions, defaultDocLink, handleOpenDocLink } = useProjectDocLinks({ project })

  const closeFallbackRunTasks = useCallback(() => setFallbackRunTasksOpen(false), [])
  const openRunTasks = useCallback(() => {
    if (onOpenRunTasks) onOpenRunTasks()
    else setFallbackRunTasksOpen(true)
  }, [onOpenRunTasks])
  const openLinksManager = useCallback(() => {
    if (onOpenLinksManager) onOpenLinksManager()
    else setFallbackLinksOpen(true)
  }, [onOpenLinksManager])
  const handleLaunchContextMenu = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (onOpenTerminal) onOpenTerminal()
      else openProjectTerminal(projectId)
    },
    [onOpenTerminal, openProjectTerminal, projectId],
  )

  const handleStart = useCallback(() => {
    void startAllRunTasks(projectId, projectPath)
  }, [projectId, projectPath, startAllRunTasks])

  const handleStop = useCallback(() => {
    void (async () => {
      await stopAllRunTasks(projectId)
      await stopProject(projectId)
    })()
  }, [projectId, stopAllRunTasks, stopProject])

  if (!project) return null

  return (
    <>
      <RunTasksQuickCard project={project} onOpenManager={openRunTasks}>
        <button
          type="button"
          className="quiet-control relative inline-flex items-center gap-1.5 rounded-full border-0 px-2.5 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          title={t('runTasks.title')}
          aria-label={t('runTasks.title')}
        >
          <ListTree className="h-3.5 w-3.5" />
          {hasActiveRunTasks && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[color:var(--color-success)]" />}
        </button>
      </RunTasksQuickCard>

      {(isDevReady || pendingOpenDevUrl || !isActive) && (
        <UrlPopover items={devUrlLinkItems}>
          <button
            type="button"
            className={`quiet-control inline-flex h-8 w-8 items-center justify-center rounded-full border-0 transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-60 ${
              isDevReady ? 'text-primary hover:text-primary' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'
            }`}
            onClick={() => {
              void startAndOpenDevUrl()
            }}
            onContextMenu={handleLaunchContextMenu}
            disabled={pendingOpenDevUrl}
            title={isDevReady ? t('project.openDevUrl') : pendingOpenDevUrl ? t('project.waitingForDevUrl') : t('project.startAndOpenDevUrlShort')}
            aria-label={isDevReady ? t('project.openDevUrl') : pendingOpenDevUrl ? t('project.waitingForDevUrl') : t('project.startAndOpenDevUrlShort')}
          >
            {pendingOpenDevUrl ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpRight className="h-3.5 w-3.5" />}
          </button>
        </UrlPopover>
      )}

      <ProjectLinksTrigger items={docMenuItems} tagOptions={docLinkTagOptions} onOpenDefault={defaultDocLink ? () => handleOpenDocLink(defaultDocLink) : undefined} onOpenManager={openLinksManager} size="icon" title={defaultDocLink ? t('common.leftClickOpenFirstLink') : t('detail.docsSettings')} />

      <button
        type="button"
        className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-all ${
          isActive
            ? isStopping
              ? 'border text-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]'
              : isDevReady
                ? 'border text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]'
                : 'border text-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]'
            : 'bg-primary text-white shadow-sm hover:bg-primary-hover'
        }`}
        style={isActive ? (isStopping ? { borderColor: 'color-mix(in srgb, var(--color-warning) 34%, transparent)' } : isDevReady ? { borderColor: 'color-mix(in srgb, var(--color-destructive) 32%, transparent)' } : { borderColor: 'color-mix(in srgb, var(--color-warning) 32%, transparent)' }) : undefined}
        onClick={() => (isActive ? (isStopping ? undefined : handleStop()) : handleStart())}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          openRunTasks()
        }}
        disabled={isStopping}
        aria-label={isActive ? (isStopping ? t('common.stopping') : isDevReady ? t('common.stop') : t('common.starting')) : t('common.run')}
        title={`${isActive ? (isStopping ? t('common.stopping') : isDevReady ? t('common.stop') : t('common.starting')) : t('common.run')} · ${t('common.leftClickRunRightClickConfig')}`}
      >
        {isActive ? isStopping ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : isDevReady ? <Square className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
      </button>

      {/* 仅在页面没有自备弹窗时挂载，避免同一操作叠出两层对话框。 */}
      {!onOpenRunTasks && fallbackRunTasksOpen && <RunTasksDialog project={project} open onClose={closeFallbackRunTasks} />}
      {!onOpenLinksManager && fallbackLinksOpen && <ProjectDocLinksDialog open project={project} onClose={() => setFallbackLinksOpen(false)} />}
    </>
  )
}
