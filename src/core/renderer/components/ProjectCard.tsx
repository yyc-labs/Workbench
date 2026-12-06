import { ArrowUpRight, BookOpen, Folder, MoreHorizontal, Play, RefreshCw, Sparkles, Square, Terminal, TriangleAlert } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFolder, ProjectInfo, ProjectTag } from '../../shared/types'
import { resolveProjectAccentKey } from '../../shared/types/project'
import { useAiRuntimeProfileActions } from '../hooks/useAiRuntimeProfileActions'
import { useOpenProjectTerminal } from '../hooks/useOpenProjectTerminal'
import { useProjectContextMenuProps } from '../hooks/useProjectContextMenuProps'
import { useProjectDevUrlLauncher } from '../hooks/useProjectDevUrlLauncher'
import { useResolvedProjectDocLinks } from '../hooks/useResolvedProjectDocLinks'
import { useI18n } from '../i18n'
import { buildDevUrlLinkItems } from '../lib/devUrlLinks'
import { middleTruncatePath, projectDisplayName, projectDisplayType } from '../lib/projectDisplay'
import { normalizeProjectDocLinkTag, projectDocLinkCopyValue, projectDocLinkTagLabel, projectDocLinkTarget } from '../lib/projectDocLinks'
import { preloadProjectPane } from '../lib/projectPagePreload'
import type { ProjectPane } from '../lib/projectPaneNavigation'
import { isTmuxRuntimeEntry } from '../lib/runtimePresentation'
import { useProjectDocLinks } from '../pages/detail/useProjectDocLinks'
import { useAppStore } from '../stores/appStore'
import { CardContextMenu } from './CardContextMenu'
import { ProjectDocLinksDialog } from './ProjectDocLinksDialog'
import { ProjectLinksTrigger } from './ProjectLinksTrigger'
import { ProjectMetaDialog } from './ProjectMetaDialog'
import type { ProjectPanePreloadHandle } from './ProjectPaneTabs'
import { RunTasksDialog } from './run-tasks/RunTasksDialog'
import { UrlPopover } from './UrlPopover'
import { Select, type SelectOption } from './ui/select'

interface ProjectCardProps {
  project: ProjectInfo
  folders?: ProjectFolder[]
  tags?: ProjectTag[]
  onSelect: (id: string, pane?: ProjectPane) => void
  index?: number
}

const EMPTY_URLS: string[] = []

function ProjectCardInner({ project, folders = [], tags = [], onSelect, index = 0 }: ProjectCardProps) {
  const { t } = useI18n()
  const devStatus = useAppStore((s) => s.processes[project.id]?.status ?? 'stopped')
  const devUrls = useAppStore((s) => s.processUrls[project.id] ?? EMPTY_URLS)
  const runTaskConfig = useAppStore((s) => s.runTaskConfigs[project.id])
  const runTaskStates = useAppStore((s) => s.runTaskStates[project.id])
  const updateProjectMeta = useAppStore((s) => s.updateProjectMeta)
  const docLinkTagOptions = useAppStore((s) => s.config.docLinkTags)
  const { handleCopyDocLinkAccount, handleCopyDocLinkSecret, handleOpenDocLink } = useProjectDocLinks({ project })
  const { aiRuntimeProfiles, defaultRuntimeProfileLabel, currentRuntimeProfile, currentRuntimeProfileLabel, currentCli, hasProjectAiRuntimeOverride, handleSelectAiRuntimeProfile, handleUseAiRuntimeProfileOnce, handleSwitchAndUseAiRuntimeProfile } = useAiRuntimeProfileActions(project)
  const selectedAiRuntimeProfileValue = hasProjectAiRuntimeOverride ? currentRuntimeProfile.id : ''

  const session = useAppStore((s) => s.sessions[project.id])
  const runtimeEntry = useAppStore((s) => s.runtimeEntries[project.id])
  const aiEnvironmentMode = useAppStore((s) => s.config.aiEnvironment?.mode)
  const isRuntimeAttached = session?.status === 'attached'
  const isRuntimeDetached = session?.status === 'detached'
  const isRuntimeActive = isRuntimeAttached || isRuntimeDetached
  const usesTmuxRuntime = isTmuxRuntimeEntry(runtimeEntry, aiEnvironmentMode)
  const runtimeLabel = isRuntimeAttached ? t('common.active') : isRuntimeDetached ? t('common.background') : t('common.offline')
  const accentColor = isRuntimeAttached ? 'var(--color-success)' : isRuntimeDetached ? 'var(--color-warning)' : 'var(--color-primary)'
  const tileAccent = `var(--project-accent-${resolveProjectAccentKey(project)})`
  const runtimeColorClass = isRuntimeAttached ? 'text-[color:var(--color-success)]' : isRuntimeDetached ? 'text-[color:var(--color-warning)]' : 'text-[color:var(--color-muted-foreground)]'
  const runtimeDotClass = isRuntimeAttached ? 'bg-[color:var(--color-success)]' : isRuntimeDetached ? 'bg-[color:var(--color-warning)]' : 'bg-[color:var(--color-muted-foreground)]/45'

  const aiRuntimeProfileOptions = useMemo<SelectOption[]>(
    () => [
      {
        value: '',
        label: `${t('common.default')} · ${defaultRuntimeProfileLabel}`,
        actions: [
          {
            label: t('common.useAiProfileOnce'),
            ariaLabel: t('common.useAiProfileOnce'),
            onClick: () => handleUseAiRuntimeProfileOnce(''),
          },
          {
            label: t('common.useAndSwitchAiProfile'),
            ariaLabel: t('common.useAndSwitchAiProfile'),
            onClick: () => handleSwitchAndUseAiRuntimeProfile(''),
          },
        ],
      },
      ...aiRuntimeProfiles.map((profile) => ({
        value: profile.id,
        label: profile.name,
        actions: [
          {
            label: t('common.useAiProfileOnce'),
            ariaLabel: t('common.useAiProfileOnce'),
            onClick: () => handleUseAiRuntimeProfileOnce(profile.id),
          },
          {
            label: t('common.useAndSwitchAiProfile'),
            ariaLabel: t('common.useAndSwitchAiProfile'),
            onClick: () => handleSwitchAndUseAiRuntimeProfile(profile.id),
          },
        ],
      })),
    ],
    [aiRuntimeProfiles, defaultRuntimeProfileLabel, handleSwitchAndUseAiRuntimeProfile, handleUseAiRuntimeProfileOnce, t],
  )

  const removeProject = useAppStore((s) => s.removeProject)
  const isDevRunning = devStatus === 'running'
  const isDevStopping = devStatus === 'stopping'
  const activeRunTaskIds = useMemo(() => {
    if (!runTaskStates) return [] as string[]
    return Object.entries(runTaskStates)
      .filter(([, item]) => item.state === 'starting' || item.state === 'waiting' || item.state === 'ready' || item.state === 'running' || item.state === 'stopping')
      .map(([taskId]) => taskId)
  }, [runTaskStates])
  const isAnyRunTaskStopping = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'stopping'))
  // Starting always goes through the run-task pipeline (legacy commands are
  // synthesized into a default task), so task states alone decide "running".
  const runTasksActive = activeRunTaskIds.length > 0
  const hasSteadyRunTasks = useMemo(() => Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'ready' || item.state === 'running')), [runTaskStates])
  const hasStartingRunTasks = useMemo(() => Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting')), [runTaskStates])
  // At least one task logged an error hint — badge the status button so the
  // user notices a task may be failing without opening the logs.
  const hasRunTaskWarning = useMemo(() => Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.warning && (item.state === 'starting' || item.state === 'waiting' || item.state === 'running'))), [runTaskStates])
  // Ready = bare process with a URL, or any run task that reached steady state.
  const isDevReady = (isDevRunning && devUrls.length > 0) || hasSteadyRunTasks
  // Still ramping: at least one task is starting/waiting, so keep the "starting" UI.
  const isProjectReady = isDevReady && !hasStartingRunTasks
  const docLinks = useResolvedProjectDocLinks(project)
  const defaultDocLink = docLinks[0]
  // Dev links surfaced on the card: run-task URLs (primary task/link first)
  // plus legacy bare-process URLs, each labelled with its source terminal.
  const devUrlLinkItems = useMemo(() => buildDevUrlLinkItems({ processUrls: isDevReady ? devUrls : [], processLabel: t('project.devUrlDefaultTerminal'), runTaskConfig, runTaskStates }), [devUrls, isDevReady, runTaskConfig, runTaskStates, t])
  const linkMenuItems = useMemo(
    () => [
      ...docLinks.map((link) => {
        const normalizedTag = normalizeProjectDocLinkTag(link.tag, docLinkTagOptions)
        const isSsh = (link.kind ?? 'url') === 'ssh'
        return {
          url: link.url ?? '',
          label: `${isSsh ? t('documentation.connectSsh') : t('project.docCategoryPrefix')} · ${link.title}`,
          tag: normalizedTag,
          tagLabel: projectDocLinkTagLabel(normalizedTag, docLinkTagOptions),
          onOpen: () => handleOpenDocLink(link),
          kind: link.kind ?? 'url',
          description: projectDocLinkTarget(link),
          copyValue: projectDocLinkCopyValue(link),
          note: link.note,
          source: link.source,
          sharedGroupId: link.sharedGroupId,
          credentialActions: [
            ...(link.account?.trim() || link.sshUsername?.trim()
              ? [
                  {
                    key: 'account',
                    label: t('documentation.copyAccount'),
                    icon: 'account' as const,
                    onCopy: async () => await handleCopyDocLinkAccount(link.id),
                  },
                ]
              : []),
            ...(link.hasSecret
              ? [
                  {
                    key: 'password',
                    label: t('documentation.copyPassword'),
                    icon: 'password' as const,
                    onCopy: async () => await handleCopyDocLinkSecret(link.id),
                  },
                ]
              : []),
          ],
        }
      }),
    ],
    [docLinkTagOptions, docLinks, handleCopyDocLinkAccount, handleCopyDocLinkSecret, handleOpenDocLink, t],
  )
  const hoverDocLabel = defaultDocLink ? `${t('project.runtimeDocsPrefix')} ${defaultDocLink.title}` : docLinks.length > 0 ? t('project.docsCount', { count: docLinks.length }) : null

  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [menuAllowRemove, setMenuAllowRemove] = useState(false)
  const [runTasksOpen, setRunTasksOpen] = useState(false)
  // Stable callback so memoized RunTasksDialog doesn't re-render with the card.
  const closeRunTasksDialog = useCallback(() => setRunTasksOpen(false), [])
  const [metaDialogOpen, setMetaDialogOpen] = useState(false)
  const [docLinksDialogOpen, setDocLinksDialogOpen] = useState(false)
  const projectPanePreloadHandleRef = useRef<ProjectPanePreloadHandle | null>(null)
  const { cardContextMenuProps, startProjectTasks, stopProjectTasks } = useProjectContextMenuProps(project, { enabled: Boolean(menuPos) })

  const { pendingOpenDevUrl, startAndOpenDevUrl } = useProjectDevUrlLauncher({ projectId: project.id })
  const openProjectTerminal = useOpenProjectTerminal()

  const handleOpenFirstLink = useCallback(async () => {
    if (!defaultDocLink) return
    await handleOpenDocLink(defaultDocLink)
  }, [defaultDocLink, handleOpenDocLink])

  const cancelPreloadDefaultProjectPane = useCallback(() => {
    projectPanePreloadHandleRef.current?.cancel()
    projectPanePreloadHandleRef.current = null
  }, [])

  const handlePreloadDefaultProjectPaneIntent = useCallback(() => {
    cancelPreloadDefaultProjectPane()
    projectPanePreloadHandleRef.current = preloadProjectPane('code', { intent: 'intent' })
  }, [cancelPreloadDefaultProjectPane])

  const handlePreloadDefaultProjectPaneNavigate = useCallback(() => {
    cancelPreloadDefaultProjectPane()
    preloadProjectPane('code', { intent: 'navigate' })
  }, [cancelPreloadDefaultProjectPane])

  useEffect(() => {
    return cancelPreloadDefaultProjectPane
  }, [cancelPreloadDefaultProjectPane])

  const handleSelectProject = useCallback(() => {
    handlePreloadDefaultProjectPaneNavigate()
    onSelect(project.id)
  }, [handlePreloadDefaultProjectPaneNavigate, onSelect, project.id])

  const handleOpenPane = useCallback(
    (pane: ProjectPane) => {
      cancelPreloadDefaultProjectPane()
      preloadProjectPane(pane, { intent: 'navigate' })
      onSelect(project.id, pane)
    },
    [cancelPreloadDefaultProjectPane, onSelect, project.id],
  )

  const handleCardFocus = useCallback(() => {
    handlePreloadDefaultProjectPaneIntent()
  }, [handlePreloadDefaultProjectPaneIntent])

  return (
    <div
      className="group relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 overflow-hidden rounded-[18px] px-4 py-3 cursor-pointer card-enter surface-card surface-card-hover"
      style={{
        animationDelay: `${index * 40}ms`,
        background: 'var(--color-card)',
        border: '1px solid var(--color-border)',
        backdropFilter: 'saturate(150%) blur(18px)',
        WebkitBackdropFilter: 'saturate(150%) blur(18px)',
        boxShadow: 'var(--shadow-card)',
      }}
      onMouseEnter={(e) => {
        handlePreloadDefaultProjectPaneIntent()
        e.currentTarget.style.background = 'color-mix(in srgb, var(--color-card) 88%, var(--color-primary) 5%)'
        e.currentTarget.style.borderColor = 'var(--color-border-hover)'
        e.currentTarget.style.transform = 'translateY(-2px)'
        e.currentTarget.style.boxShadow = 'var(--shadow-card-hover)'
      }}
      onMouseLeave={(e) => {
        cancelPreloadDefaultProjectPane()
        e.currentTarget.style.background = 'var(--color-card)'
        e.currentTarget.style.borderColor = 'var(--color-border)'
        e.currentTarget.style.transform = 'translateY(0)'
        e.currentTarget.style.boxShadow = 'var(--shadow-card)'
      }}
      onFocus={handleCardFocus}
      onBlur={cancelPreloadDefaultProjectPane}
      onClick={handleSelectProject}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenuAllowRemove(false)
        setMenuPos({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className="pointer-events-none absolute inset-y-3 left-0 w-1 rounded-r-full opacity-0 transition-opacity duration-300 group-hover:opacity-100" style={{ background: accentColor }} />
      <div
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{
          background: 'linear-gradient(90deg, color-mix(in srgb, var(--color-primary) 7%, transparent), transparent 44%)',
        }}
      />
      <div
        className="quiet-control relative z-10 w-10 h-10 rounded-[14px] flex items-center justify-center shrink-0 transition-transform duration-300 group-hover:scale-[1.04]"
        style={{
          color: tileAccent,
          background: `color-mix(in srgb, ${tileAccent} 13%, transparent)`,
        }}
      >
        <Folder className="h-[18px] w-[18px]" strokeWidth={1.7} />
      </div>

      <div className="relative z-10 flex-1 min-w-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <h3 className="text-[15px] font-medium text-[color:var(--color-foreground)] truncate">{projectDisplayName(project)}</h3>
          {project.pinned && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--color-warning)]" title={t('common.pinned')} />}
          <span className={`inline-flex items-center gap-1 text-[10px] font-medium shrink-0 ${runtimeColorClass}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${runtimeDotClass}`} />
            {runtimeLabel}
          </span>
          {isDevReady && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-primary shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-primary" />
              {t('common.dev')}
            </span>
          )}
        </div>
        {project.tagIds && project.tagIds.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {project.tagIds.slice(0, 3).map((tagId) => {
              const tag = tags.find((item) => item.id === tagId)
              if (!tag) return null
              return (
                <span key={tag.id} className="inline-flex items-center gap-1 rounded-full border px-2 py-[2px] text-[10px] text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: tag.color || 'var(--color-primary)' }} />
                  {tag.name}
                </span>
              )
            })}
            {project.tagIds.length > 3 && <span className="text-[10px] text-[color:var(--color-muted-foreground)]">+{project.tagIds.length - 3}</span>}
          </div>
        )}
        <div className="mt-1.5 flex min-w-0 items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
          <p className="min-w-0 flex-1 truncate" title={project.path}>
            {middleTruncatePath(project.path)}
          </p>
          <span className="shrink-0 text-[color:var(--color-muted-foreground)]/45">/</span>
          <span className="shrink-0 capitalize">{projectDisplayType(project) || t('project.unknownType')}</span>
          {project.packageManager && (
            <>
              <span className="shrink-0 text-[color:var(--color-muted-foreground)]/45">/</span>
              <span className="shrink-0">{project.packageManager}</span>
            </>
          )}
          {isRuntimeActive && session && usesTmuxRuntime && (
            <>
              <span className="hidden shrink-0 text-[color:var(--color-muted-foreground)]/45 opacity-0 transition-opacity duration-300 group-hover:opacity-100 md:inline">/</span>
              <span className="hidden max-w-0 shrink items-center gap-1 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-300 group-hover:max-w-[220px] group-hover:opacity-100 md:inline-flex">
                <Terminal className="h-3 w-3 shrink-0" />
                <span className="truncate">{session.sessionName}</span>
              </span>
            </>
          )}
          {hoverDocLabel && (
            <>
              <span className="hidden shrink-0 text-[color:var(--color-muted-foreground)]/45 opacity-0 transition-opacity duration-300 group-hover:opacity-100 lg:inline">/</span>
              <span className="hidden max-w-0 shrink items-center gap-1 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-300 group-hover:max-w-[180px] group-hover:opacity-100 lg:inline-flex">
                <BookOpen className="h-3 w-3 shrink-0" />
                <span className="truncate">{hoverDocLabel}</span>
              </span>
            </>
          )}
        </div>
      </div>

      {menuPos && (
        <CardContextMenu x={menuPos.x} y={menuPos.y} onClose={() => setMenuPos(null)} {...cardContextMenuProps} onRemoveProject={menuAllowRemove ? () => removeProject(project.id) : undefined} onEditMetadata={() => setMetaDialogOpen(true)} onOpenRunTasks={() => setRunTasksOpen(true)} onOpenPane={handleOpenPane} />
      )}

      <ProjectMetaDialog open={metaDialogOpen} project={project} folders={folders} tags={tags} onClose={() => setMetaDialogOpen(false)} onSaveMeta={updateProjectMeta} />

      {docLinksDialogOpen && <ProjectDocLinksDialog open={docLinksDialogOpen} project={project} onClose={() => setDocLinksDialogOpen(false)} />}

      {/* 条件挂载：关闭时零开销（不订阅 store、不执行任何弹窗渲染）。 */}
      {runTasksOpen && <RunTasksDialog project={project} open onClose={closeRunTasksDialog} />}

      <div className="relative z-10 flex items-center gap-1.5 shrink-0">
        <div className="hidden min-w-0 shrink-0 md:block" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
          <Select
            ariaLabel={t('common.useAiProfile')}
            value={selectedAiRuntimeProfileValue}
            options={aiRuntimeProfileOptions}
            onChange={handleSelectAiRuntimeProfile}
            minDropdownWidth={300}
            matchTriggerWidth={false}
            triggerClassName="h-8 w-auto min-w-[76px] max-w-[220px] px-2"
            textSize={11}
            renderValue={(option) => (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                {currentCli === 'codex' ? <Terminal className="h-3 w-3 shrink-0" /> : <Sparkles className="h-3 w-3 shrink-0" />}
                <span className="truncate">{option?.label ?? currentRuntimeProfileLabel}</span>
              </span>
            )}
          />
        </div>
        <ProjectLinksTrigger items={linkMenuItems} tagOptions={docLinkTagOptions} onOpenDefault={handleOpenFirstLink} onOpenManager={() => setDocLinksDialogOpen(true)} size="icon" splitWhenShort />
        {(isDevReady || pendingOpenDevUrl || (!isDevRunning && !isDevStopping)) && (
          <UrlPopover items={devUrlLinkItems} groupByLabel splitWhenShort>
            <button
              className={`quiet-control inline-flex h-8 w-8 items-center justify-center rounded-full border-0 transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-60 ${
                isDevReady ? 'text-primary hover:text-primary' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'
              }`}
              onClick={(e) => {
                e.stopPropagation()
                void startAndOpenDevUrl()
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openProjectTerminal(project.id)
              }}
              title={isDevReady ? t('project.openDevUrl') : pendingOpenDevUrl ? t('project.waitingForDevUrl') : t('project.startAndOpenDevUrlShort')}
              aria-label={isDevReady ? t('project.openDevUrl') : pendingOpenDevUrl ? t('project.waitingForDevUrl') : t('project.startAndOpenDevUrlShort')}
              disabled={pendingOpenDevUrl}
            >
              {pendingOpenDevUrl ? <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" /> : <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />}
            </button>
          </UrlPopover>
        )}
        {isDevRunning || isDevStopping || runTasksActive ? (
          <button
            className={`h-8 px-3 text-xs rounded-full border flex items-center gap-1 font-medium transition-colors shrink-0 ${
              isDevStopping || isAnyRunTaskStopping
                ? 'text-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]'
                : isProjectReady
                  ? 'text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]'
                  : 'text-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]'
            }`}
            style={{
              borderColor: isDevStopping || isAnyRunTaskStopping || !isProjectReady ? 'color-mix(in srgb, var(--color-warning) 34%, transparent)' : 'color-mix(in srgb, var(--color-destructive) 34%, transparent)',
            }}
            onClick={(e) => {
              e.stopPropagation()
              if (!isDevStopping && !isAnyRunTaskStopping) void stopProjectTasks()
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setRunTasksOpen(true)
            }}
            title={hasRunTaskWarning ? `${t('runTasks.outputErrorHint')}` : isDevStopping || isAnyRunTaskStopping ? undefined : t('common.leftClickStopRightClickConfig')}
          >
            {hasRunTaskWarning && !isDevStopping && !isAnyRunTaskStopping && <TriangleAlert className="h-3 w-3 shrink-0 text-[color:var(--color-warning)]" />}
            {isDevStopping || isAnyRunTaskStopping ? <RefreshCw className="h-3 w-3 animate-spin" /> : isProjectReady ? <Square className="h-3 w-3" /> : <RefreshCw className="h-3 w-3 animate-spin" />}
            <span className="hidden sm:inline">{isDevStopping || isAnyRunTaskStopping ? t('common.stopping') : isProjectReady ? t('common.stop') : t('common.starting')}</span>
          </button>
        ) : (
          <button
            className="h-8 px-3.5 text-xs rounded-full bg-primary text-white hover:bg-primary-hover flex items-center gap-1 font-medium transition-colors shrink-0 shadow-sm"
            onClick={(e) => {
              e.stopPropagation()
              void startProjectTasks()
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setRunTasksOpen(true)
            }}
            title={t('common.leftClickRunRightClickConfig')}
          >
            <Play className="h-3 w-3" />
            <span className="hidden sm:inline">{t('common.run')}</span>
          </button>
        )}
        <button
          className="h-8 w-8 rounded-full flex items-center justify-center text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)] transition-colors"
          title={t('common.moreActions')}
          onClick={(e) => {
            e.stopPropagation()
            setMenuAllowRemove(true)
            setMenuPos({ x: e.clientX, y: e.clientY })
          }}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

export const ProjectCard = memo(ProjectCardInner)
