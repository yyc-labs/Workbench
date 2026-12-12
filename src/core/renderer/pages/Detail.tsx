import { ChevronLeft, RefreshCw, TriangleAlert } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { CardContextMenu } from '../components/CardContextMenu'
import { ProjectHeaderActions } from '../components/ProjectHeaderActions'
import { ProjectMetaDialog } from '../components/ProjectMetaDialog'
import { ProjectPageShell, useProjectHeaderCollapsed } from '../components/ProjectPageShell'
import { RunTasksDialog } from '../components/run-tasks/RunTasksDialog'
import { useBackToPreviousRoute } from '../hooks/useBackToPreviousRoute'
import { useOpenProjectTerminal } from '../hooks/useOpenProjectTerminal'
import { useProjectContextMenuProps } from '../hooks/useProjectContextMenuProps'
import { useI18n } from '../i18n'
import { projectDisplayName } from '../lib/projectDisplay'
import { loadCodeWorkspacePanelModule, loadDetailAiCommitPaneHostModule, preloadProjectPane } from '../lib/projectPagePreload'
import { useAppStore } from '../stores/appStore'
import { DetailDocumentationCard } from './detail/DetailDocumentationCard'
import { useProjectDocLinks } from './detail/useProjectDocLinks'

const CodeWorkspacePanel = lazy(() => loadCodeWorkspacePanelModule().then((module) => ({ default: module.CodeWorkspacePanel })))
const DetailAiCommitPaneHost = lazy(() => loadDetailAiCommitPaneHostModule().then((module) => ({ default: module.DetailAiCommitPaneHost })))

const PROJECT_PAGE_CONTEXT_MENU_IGNORE_SELECTOR = ['button', 'a', 'input', 'textarea', 'select', '[contenteditable="true"]', '.monaco-editor', '.xterm', '[role="dialog"]'].join(', ')

// Stable fallback so the processUrls selector keeps its reference between store updates.
const EMPTY_URLS: string[] = []

function shouldSkipProjectPageContextMenu(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(PROJECT_PAGE_CONTEXT_MENU_IGNORE_SELECTOR))
}

function DetailPaneFallback() {
  const { t } = useI18n()

  return <div className="flex h-full min-h-0 items-center justify-center rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/50 text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
}

export function DetailPage() {
  const { t } = useI18n()
  const { projectId, pane } = useParams<{ projectId: string; pane?: string }>()
  const navigate = useNavigate()
  const goBack = useBackToPreviousRoute('/')
  const project = useAppStore((s) => {
    const found = s.projects.find((p) => p.id === projectId)
    if (!found) return undefined
    return {
      id: found.id,
      path: found.path,
      name: found.name,
      customName: found.customName,
      type: found.type,
      customType: found.customType,
      command: found.command,
      customCommand: found.customCommand,
      runWorkingDirectory: found.runWorkingDirectory,
      runStartupMode: found.runStartupMode,
      packageManager: found.packageManager,
      pinned: found.pinned,
      cli: found.cli,
      aiRuntimeProfileId: found.aiRuntimeProfileId,
      docLinks: found.docLinks,
      sharedDocLinkGroupIds: found.sharedDocLinkGroupIds,
      folderId: found.folderId,
      tagIds: found.tagIds,
    }
  }, shallow)
  const folders = useAppStore((s) => s.folders)
  const tags = useAppStore((s) => s.tags)
  const processStatus = projectId ? useAppStore((s) => s.processes[projectId]?.status ?? 'stopped') : 'stopped'
  const processUrls = projectId ? useAppStore((s) => s.processUrls[projectId] ?? EMPTY_URLS) : EMPTY_URLS
  const runTaskStates = projectId ? useAppStore((s) => s.runTaskStates[projectId]) : undefined
  const runTaskConfig = projectId ? useAppStore((s) => s.runTaskConfigs[projectId]) : undefined
  const loadRunTaskConfig = useAppStore((s) => s.loadRunTaskConfig)
  const aiCommitConfig = useAppStore((s) => s.config.aiCommit)
  const themeMode = useAppStore((s) => s.config.theme)
  const updateProjectMeta = useAppStore((s) => s.updateProjectMeta)

  const activePane = pane === 'aicommit' || pane === 'git' ? 'aicommit' : 'code'
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [runTasksOpen, setRunTasksOpen] = useState(false)
  // Stable callback so memoized RunTasksDialog doesn't re-render with the page.
  const closeRunTasksDialog = useCallback(() => setRunTasksOpen(false), [])
  const [metaDialogOpen, setMetaDialogOpen] = useState(false)
  const [projectHeaderCollapsed, setProjectHeaderCollapsed] = useProjectHeaderCollapsed()
  const { cardContextMenuProps, runtimeStartError } = useProjectContextMenuProps(project)

  // HTML/PDF preview guests forward their mouse sequence as synthetic events
  // dispatched straight on `document` (target === document), which never reach
  // the React onContextMenu below. Ctrl+right-click inside a preview therefore
  // opens the project context menu card here; right-drag gestures are skipped
  // because the gesture navigator already consumed (prevented) them.
  useEffect(() => {
    const onPreviewContextMenu = (event: MouseEvent) => {
      if (event.target !== document) return
      if (event.defaultPrevented) return
      if (!event.ctrlKey) return
      event.preventDefault()
      setMenuPos({ x: event.clientX, y: event.clientY })
    }
    document.addEventListener('contextmenu', onPreviewContextMenu)
    return () => document.removeEventListener('contextmenu', onPreviewContextMenu)
  }, [])

  const projectPath = project?.path
  const isRunning = processStatus === 'running'
  const isStopping = processStatus === 'stopping'
  const hasActiveRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting' || item.state === 'ready' || item.state === 'running' || item.state === 'stopping'))
  // Starting always goes through the run-task pipeline (legacy commands are
  // synthesized into a default task), so task activity counts as project activity.
  const isActive = isRunning || isStopping || hasActiveRunTasks
  // Ready = bare process with a URL, or run tasks that are active and no
  // longer ramping (no task left in starting/waiting).
  const hasStartingRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting'))
  const isDevReady = (isRunning && processUrls.length > 0) || (hasActiveRunTasks && !hasStartingRunTasks)
  // At least one task logged an error hint — badge the status pill so the
  // user notices a task may be failing without opening the logs.
  const hasRunTaskWarning = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.warning && (item.state === 'starting' || item.state === 'waiting' || item.state === 'running')))
  const openProjectTerminal = useOpenProjectTerminal()
  const docLinkState = useProjectDocLinks({ project })
  const {
    docLinks,
    docMenuItems,
    linkSettingsOpen,
    setLinkSettingsOpen,
    docTitleInput,
    setDocTitleInput,
    docUrlInput,
    setDocUrlInput,
    docTagInput,
    setDocTagInput,
    docLinkTagOptions: docLinkTagOptionsFromHook,
    docNoteInput,
    setDocNoteInput,
    docAccountInput,
    setDocAccountInput,
    docSecretInput,
    setDocSecretInput,
    docError,
    setDocError,
    handleAddDocLink,
    handleAddDocTag,
    handleRenameDocTag,
    handleRemoveDocTag,
    handleUpdateDocLink,
    handleSetDefaultDocLink,
    handleReorderDocLinks,
    handleRemoveDocLink,
    handleCopyDocLinkAccount,
    handleCopyDocLinkSecret,
    handleGetDocLinkSecret,
    handleOpenDocLink,
  } = docLinkState
  const openProjectLinksManager = useCallback(() => {
    setLinkSettingsOpen(true)
  }, [setLinkSettingsOpen])
  const hasProjectDocLinks = docMenuItems.length > 0

  useEffect(() => {
    if (!projectId) return
    if (pane === 'transcript') {
      navigate(`/project/${projectId}/transcript`, { replace: true })
      return
    }
    if (pane === 'sessions') {
      navigate(`/project/${projectId}/sessions`, { replace: true })
      return
    }
    if (pane === 'git') {
      navigate(`/project/${projectId}/aicommit`, { replace: true })
      return
    }
    if (pane === 'code' || pane === 'aicommit') return
    navigate(`/project/${projectId}/code`, { replace: true })
  }, [projectId, pane, navigate])

  useEffect(() => {
    // Lazily discover the project's run task config so primaryUrl ordering works.
    if (projectId && runTaskConfig === undefined && projectPath) {
      void loadRunTaskConfig(projectId, projectPath)
    }
  }, [projectId, runTaskConfig, projectPath, loadRunTaskConfig])

  const resolvedProjectPath = project?.path ?? ''
  const projectRenderKey = `${projectId ?? 'unknown'}:${resolvedProjectPath}`
  const codePaneRef = useRef<HTMLDivElement | null>(null)
  const aiCommitPaneRef = useRef<HTMLDivElement | null>(null)
  const [paneMountState, setPaneMountState] = useState(() => ({
    projectKey: projectRenderKey,
    code: activePane === 'code',
    aicommit: activePane === 'aicommit',
  }))
  const hasMountedCodePane = paneMountState.projectKey === projectRenderKey ? paneMountState.code : activePane === 'code'
  const hasMountedAiCommitPane = paneMountState.projectKey === projectRenderKey ? paneMountState.aicommit : activePane === 'aicommit'

  useEffect(() => {
    setPaneMountState((prev) => {
      if (prev.projectKey !== projectRenderKey) {
        return {
          projectKey: projectRenderKey,
          code: activePane === 'code',
          aicommit: activePane === 'aicommit',
        }
      }
      if (activePane === 'code') {
        if (prev.code) return prev
        return { ...prev, code: true }
      }
      if (prev.aicommit) return prev
      return { ...prev, aicommit: true }
    })
  }, [activePane, projectRenderKey])

  useEffect(() => {
    const hiddenPane = activePane === 'code' ? aiCommitPaneRef.current : codePaneRef.current
    const activeElement = document.activeElement
    if (!hiddenPane || !(activeElement instanceof HTMLElement)) return
    if (!hiddenPane.contains(activeElement)) return
    activeElement.blur()
  }, [activePane])

  if (!project || !projectId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <h2 className="text-lg font-semibold text-[color:var(--color-foreground)]">{t('detail.projectNotFound')}</h2>
        <button className="inline-flex items-center gap-1.5 text-sm text-primary transition-colors hover:text-primary" onClick={() => navigate('/')}>
          <ChevronLeft className="h-4 w-4" strokeWidth={1.8} />
          {t('detail.backToHome')}
        </button>
      </div>
    )
  }

  return (
    <ProjectPageShell
      title={projectDisplayName(project)}
      titleTooltip={project.path}
      titleBadge={
        isActive ? (
          <div
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 ${
              isStopping ? 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]' : isDevReady ? 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]' : 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]'
            }`}
            title={runtimeStartError ?? (hasRunTaskWarning ? t('runTasks.outputErrorHint') : isStopping ? t('common.stopping') : isDevReady ? t('common.running') : t('common.starting'))}
            aria-label={isStopping ? t('common.stopping') : isDevReady ? t('common.running') : t('common.starting')}
          >
            {isStopping ? <RefreshCw className="h-3 w-3 animate-spin" /> : <span className={`h-1.5 w-1.5 rounded-full ${isDevReady ? 'bg-[color:var(--color-success)]' : 'bg-[color:var(--color-warning)]'}`} />}
            {hasRunTaskWarning && !isStopping && <TriangleAlert className="h-3 w-3 shrink-0" />}
          </div>
        ) : null
      }
      onBack={goBack}
      activePane={activePane}
      onPreloadPane={preloadProjectPane}
      onSelectPane={(nextPane) => {
        if (!projectId || nextPane === activePane) return
        navigate(`/project/${projectId}/${nextPane}`)
      }}
      actions={
        <ProjectHeaderActions
          projectId={project.id}
          onOpenRunTasks={() => {
            setMenuPos(null)
            setRunTasksOpen(true)
          }}
          onOpenLinksManager={openProjectLinksManager}
        />
      }
      projectHeaderCollapsed={projectHeaderCollapsed}
      onProjectHeaderCollapsedChange={setProjectHeaderCollapsed}
      contentClassName="relative h-full min-h-0 w-full"
      onContextMenu={(event) => {
        if (shouldSkipProjectPageContextMenu(event.target)) return
        event.preventDefault()
        setMenuPos({ x: event.clientX, y: event.clientY })
      }}
    >
      {menuPos && (
        <CardContextMenu
          x={menuPos.x}
          y={menuPos.y}
          onClose={() => setMenuPos(null)}
          {...cardContextMenuProps}
          onEditMetadata={() => setMetaDialogOpen(true)}
          onOpenRunTasks={() => setRunTasksOpen(true)}
          activePane={activePane}
          onOpenPane={(nextPane) => {
            if (!projectId || nextPane === activePane) return
            navigate(`/project/${projectId}/${nextPane}`)
          }}
        />
      )}

      {metaDialogOpen && <ProjectMetaDialog open={metaDialogOpen} project={project} folders={folders} tags={tags} onClose={() => setMetaDialogOpen(false)} onSaveMeta={updateProjectMeta} />}

      {/* 条件挂载：关闭时零开销（不订阅 store、不执行任何弹窗渲染）。 */}
      {runTasksOpen && <RunTasksDialog project={project} open onClose={closeRunTasksDialog} />}

      <div ref={codePaneRef} className={`absolute -bottom-6 -left-6 -right-6 -top-3 overflow-hidden sm:-left-8 sm:-right-8 ${activePane === 'code' ? '' : 'pointer-events-none invisible opacity-0'}`} aria-hidden={activePane !== 'code'}>
        <div className="h-full min-h-0 w-full min-w-0">
          <Suspense fallback={<DetailPaneFallback />}>
            {hasMountedCodePane && (
              <CodeWorkspacePanel
                key={projectRenderKey}
                projectId={project.id}
                projectPath={resolvedProjectPath}
                themeMode={themeMode}
                projectHeaderCollapsed={projectHeaderCollapsed}
                projectName={projectDisplayName(project)}
                projectLinkItems={docMenuItems}
                hasProjectDocLinks={hasProjectDocLinks}
                projectLinkTagOptions={docLinkTagOptionsFromHook}
                projectDevUrlReady={isDevReady}
                activePane={activePane}
                onPreloadPane={preloadProjectPane}
                onOpenStartupLogs={() => {
                  if (projectId) openProjectTerminal(projectId)
                }}
                onSwitchPane={(nextPane) => {
                  if (!projectId || nextPane === activePane) return
                  navigate(`/project/${projectId}/${nextPane}`)
                }}
                onOpenTranscript={() => {
                  if (!projectId) return
                  navigate(`/project/${projectId}/transcript`)
                }}
                onOpenSessions={() => {
                  if (!projectId) return
                  navigate(`/project/${projectId}/sessions`)
                }}
                onOpenProjectLinksManager={openProjectLinksManager}
                onOpenRunTasks={() => setRunTasksOpen(true)}
                runTasksActive={hasActiveRunTasks}
                onRequestProjectContextMenu={(x, y) => setMenuPos({ x, y })}
              />
            )}
          </Suspense>
        </div>
      </div>

      <div ref={aiCommitPaneRef} className={`absolute -bottom-6 -left-6 -right-6 -top-3 sm:-left-8 sm:-right-8 ${activePane === 'aicommit' ? 'overflow-x-auto overflow-y-hidden' : 'overflow-hidden pointer-events-none invisible opacity-0'}`} aria-hidden={activePane !== 'aicommit'}>
        <div className="h-full min-h-0 w-full min-w-[1060px] overflow-hidden">
          <Suspense fallback={<DetailPaneFallback />}>{hasMountedAiCommitPane && <DetailAiCommitPaneHost key={projectRenderKey} projectId={project.id} projectPath={resolvedProjectPath} aiCommitConfig={aiCommitConfig} activePane={activePane} onCloseProjectContextMenu={() => setMenuPos(null)} />}</Suspense>
        </div>
      </div>

      <DetailDocumentationCard
        docLinks={docLinks}
        projectId={project?.id}
        docKindInput={docLinkState.docKindInput}
        setDocKindInput={docLinkState.setDocKindInput}
        docTitleInput={docTitleInput}
        setDocTitleInput={setDocTitleInput}
        docUrlInput={docUrlInput}
        setDocUrlInput={setDocUrlInput}
        docTagInput={docTagInput}
        setDocTagInput={setDocTagInput}
        docTagOptions={docLinkTagOptionsFromHook}
        docNoteInput={docNoteInput}
        setDocNoteInput={setDocNoteInput}
        docAccountInput={docAccountInput}
        setDocAccountInput={setDocAccountInput}
        docSecretInput={docSecretInput}
        setDocSecretInput={setDocSecretInput}
        docSshHostInput={docLinkState.docSshHostInput}
        setDocSshHostInput={docLinkState.setDocSshHostInput}
        docSshPortInput={docLinkState.docSshPortInput}
        setDocSshPortInput={docLinkState.setDocSshPortInput}
        docSshUsernameInput={docLinkState.docSshUsernameInput}
        setDocSshUsernameInput={docLinkState.setDocSshUsernameInput}
        docSshShortcutInput={docLinkState.docSshShortcutInput}
        setDocSshShortcutInput={docLinkState.setDocSshShortcutInput}
        docSshRouteInput={docLinkState.docSshRouteInput}
        setDocSshRouteInput={docLinkState.setDocSshRouteInput}
        docError={docError}
        setDocError={setDocError}
        onAddDocLink={handleAddDocLink}
        onAddDocTag={handleAddDocTag}
        onRenameDocTag={handleRenameDocTag}
        onRemoveDocTag={handleRemoveDocTag}
        onUpdateDocLink={handleUpdateDocLink}
        onSetDefaultDocLink={handleSetDefaultDocLink}
        onReorderDocLinks={handleReorderDocLinks}
        onRemoveDocLink={handleRemoveDocLink}
        onCopyDocLinkAccount={handleCopyDocLinkAccount}
        onCopyDocLinkSecret={handleCopyDocLinkSecret}
        onGetDocLinkSecret={handleGetDocLinkSecret}
        onOpenDocLink={handleOpenDocLink}
        settingsOpen={linkSettingsOpen}
        setSettingsOpen={setLinkSettingsOpen}
        hideCard
      />
    </ProjectPageShell>
  )
}
