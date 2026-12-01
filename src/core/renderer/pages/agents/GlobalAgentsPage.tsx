import { RefreshCw, Search, Settings, Sparkles, SquarePen, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import type { LocalAgentRunDetail, LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW } from '../../../shared/localAgent/types'
import { AppRouteHeader } from '../../components/AppRouteHeader'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { Input } from '../../components/ui/input'
import type { SelectOption } from '../../components/ui/select'
import { useI18n } from '../../i18n'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'
import { localAgentThreadKey } from '../../stores/appStore.localAgentSlice'
import { AgentCapabilitiesDialog } from '../agent/AgentCapabilitiesDialog'
import { AgentChangesDialog } from '../agent/AgentChangesDialog'
import { AgentComposer } from '../agent/AgentComposer'
import { AgentConversation } from '../agent/AgentConversation'
import { AgentEmptyHero } from '../agent/AgentEmptyHero'
import { AgentJournalDialog } from '../agent/AgentJournalDialog'
import { AgentRunHeader } from '../agent/AgentRunHeader'
import { AgentStatusPill } from '../agent/AgentStatusPill'
import { groupLocalAgentThreads, isLocalAgentRunActive } from '../agent/agent.ui'
import { AgentsWorkspaceSidebar } from './AgentsWorkspaceSidebar'
import { runToolCallDemo } from './agentDemo'

export function GlobalAgentsPage() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const goBack = useBackToPreviousRoute('/')
  // 独立窗口路由被锁定在 /agents，跳设置等主窗口路由要交还给主窗口执行。
  const goAgentSettings = useCallback(() => {
    if (window.location.hash === '#agents') {
      void window.electronAPI.navigateMainWindow('/settings/local-agent')
      return
    }
    navigate('/settings/local-agent')
  }, [navigate])
  const runs = useAppStore((s) => s.localAgentRuns, shallow)
  const projects = useAppStore((s) => s.projects, shallow)
  const config = useAppStore((s) => s.localAgentConfig)
  const busyProjectId = useAppStore((s) => s.localAgentBusyProjectId)
  const threadTurns = useAppStore((s) => s.localAgentThreadTurns, shallow)
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const approvals = useAppStore((s) => s.localAgentApprovalByRunId)
  const loadRuns = useAppStore((s) => s.loadLocalAgentRuns)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const loadWorkspaceConfig = useAppStore((s) => s.loadConfig)
  const loadThread = useAppStore((s) => s.loadLocalAgentThread)
  const startRun = useAppStore((s) => s.startLocalAgentRun)
  const cancelRun = useAppStore((s) => s.cancelLocalAgentRun)
  const respondApproval = useAppStore((s) => s.respondLocalAgentApproval)
  const undoRun = useAppStore((s) => s.undoLocalAgentRun)
  const clearThread = useAppStore((s) => s.clearLocalAgentThread)

  const [query, setQuery] = useState('')
  const [cardOpen, setCardOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null)
  const [activeThread, setActiveThread] = useState<{ projectId: string; threadId: string } | null>(null)
  const [modelId, setModelId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [startError, setStartError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false)
  const [journalOpen, setJournalOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const [undoOpen, setUndoOpen] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)
  const [demoDetail, setDemoDetail] = useState<LocalAgentRunDetail | null>(null)
  const demoTokenRef = useRef(0)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const focusSearchFrameRef = useRef<number | null>(null)

  const sidebar = useProjectSidebar({ pane: 'agents', defaultWidth: 300, minWidth: 230, maxWidth: 420 })
  const sidebarRef = useRef<HTMLDivElement | null>(null)
  const sidebarResizeTarget = useRef({
    measure: () => sidebarRef.current?.getBoundingClientRect().width ?? sidebar.resolvedWidth,
    apply: (widthPx: number) => {
      if (sidebarRef.current) sidebarRef.current.style.width = `${widthPx}px`
    },
  })

  useEffect(() => {
    void loadRuns()
    void loadConfig()
  }, [loadRuns, loadConfig])

  useEffect(() => {
    setCurrentProjectId((current) => {
      if (current && projects.some((project) => project.id === current)) return current
      return projects[0]?.id ?? null
    })
  }, [projects])

  useEffect(() => {
    const enabledModels = config.models.filter((model) => model.enabled !== false)
    if (enabledModels.length === 0) {
      if (modelId) setModelId('')
      return
    }
    if (enabledModels.some((model) => model.id === modelId)) return
    setModelId(enabledModels.find((model) => model.id === config.activeModelId)?.id ?? enabledModels[0].id)
  }, [config.models, config.activeModelId, modelId])

  useEffect(() => {
    if (!activeThread) {
      clearThread()
      return
    }
    if (threadKey === localAgentThreadKey(activeThread.projectId, activeThread.threadId)) return
    void loadThread(activeThread.projectId, activeThread.threadId)
  }, [activeThread, threadKey, loadThread, clearThread])

  useEffect(() => {
    return () => {
      demoTokenRef.current += 1
      if (focusSearchFrameRef.current !== null) cancelAnimationFrame(focusSearchFrameRef.current)
      clearThread()
    }
  }, [clearThread])

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects])
  const currentProject = currentProjectId ? (projectById.get(currentProjectId) ?? null) : null
  const modelOptions = useMemo<SelectOption[]>(() => config.models.filter((model) => model.enabled !== false).map((model) => ({ value: model.id, label: model.name || model.model || model.id })), [config.models])
  const allThreads = useMemo(() => groupLocalAgentThreads(runs), [runs])
  const filteredThreads = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return allThreads
    return allThreads.filter((thread) => {
      const project = projectById.get(thread.projectId)
      return `${thread.title} ${thread.modelName} ${thread.model} ${project ? projectDisplayName(project) : ''} ${thread.projectPath}`.toLowerCase().includes(keyword)
    })
  }, [allThreads, query, projectById])

  const activeThreadSummary = activeThread ? (allThreads.find((thread) => thread.id === activeThread.threadId && thread.projectId === activeThread.projectId) ?? null) : null
  const expectedKey = activeThread ? localAgentThreadKey(activeThread.projectId, activeThread.threadId) : null
  const activeTurns = expectedKey && threadKey === expectedKey ? threadTurns : []
  const latestTurn = activeTurns[activeTurns.length - 1] ?? null
  const mergedDetail = latestTurn
    ? {
        ...latestTurn,
        summary: {
          ...latestTurn.summary,
          title: activeThreadSummary?.title ?? latestTurn.summary.title,
          status: activeThreadSummary?.status ?? latestTurn.summary.status,
        },
        messages: activeTurns.flatMap((turn) => turn.messages),
      }
    : null
  const selectedStatus = activeThreadSummary?.status ?? latestTurn?.summary.status ?? null
  const active = selectedStatus ? isLocalAgentRunActive(selectedStatus) : false
  const chatProjectId = activeThread?.projectId ?? currentProjectId
  const starting = Boolean(chatProjectId && busyProjectId === chatProjectId)
  const approval = latestTurn ? (approvals[latestTurn.summary.id] ?? latestTurn.summary.pendingApproval ?? null) : null
  const otherThreadRunning = useMemo(() => allThreads.some((thread) => thread.projectId === chatProjectId && thread.id !== activeThread?.threadId && isLocalAgentRunActive(thread.status)), [allThreads, chatProjectId, activeThread])
  const activeProject = activeThreadSummary ? (projectById.get(activeThreadSummary.projectId) ?? null) : null
  const activeProjectName = activeProject ? projectDisplayName(activeProject) : (activeThreadSummary?.projectPath ?? (currentProject ? projectDisplayName(currentProject) : ''))
  const contextWindow = config.models.find((model) => model.id === modelId)?.contextWindow ?? DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW
  const contextTokens = activeThreadSummary?.contextTokens ?? latestTurn?.summary.contextTokens ?? null
  const runStep = active && latestTurn ? { current: latestTurn.summary.step, max: latestTurn.summary.maxSteps } : null

  const focusSearch = useCallback(() => {
    setCardOpen(true)
    if (focusSearchFrameRef.current !== null) cancelAnimationFrame(focusSearchFrameRef.current)
    focusSearchFrameRef.current = requestAnimationFrame(() => {
      focusSearchFrameRef.current = requestAnimationFrame(() => searchRef.current?.focus())
    })
  }, [])

  const exitDemo = useCallback(() => {
    demoTokenRef.current += 1
    setDemoDetail(null)
  }, [])

  const startDemo = useCallback(() => {
    if (demoDetail?.summary.status === 'running') return
    demoTokenRef.current += 1
    const token = demoTokenRef.current
    const existing = demoDetail
    if (!existing) {
      setActiveThread(null)
      clearThread()
      setPrompt('')
    }
    setStartError(null)
    setNotice(null)
    void runToolCallDemo({
      projectId: currentProjectId ?? '',
      projectPath: currentProject?.path ?? '',
      existing,
      turnIndex: existing ? existing.messages.filter((message) => message.role === 'user').length : 0,
      labels: {
        prompt: t('localAgent.demo.prompt'),
        intro: t('localAgent.demo.intro'),
        afterRead: t('localAgent.demo.afterRead'),
        afterEdit: t('localAgent.demo.afterEdit'),
        final: t('localAgent.demo.final'),
        followUp: t('localAgent.demo.followUp'),
        followPlan: t('localAgent.demo.followPlan'),
        followAfter: t('localAgent.demo.followAfter'),
        followFinal: t('localAgent.demo.followFinal'),
      },
      onUpdate: (detail) => {
        if (demoTokenRef.current === token) setDemoDetail(detail)
      },
      isCancelled: () => demoTokenRef.current !== token,
    })
  }, [demoDetail, currentProjectId, currentProject, clearThread, t])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      // 顺带重读工作区，主窗口新增/删除项目后本窗口（含独立窗口）无需重开。
      await Promise.all([loadRuns(), loadWorkspaceConfig()])
    } finally {
      setRefreshing(false)
    }
  }, [loadRuns, loadWorkspaceConfig])

  const handleNewChat = useCallback(() => {
    exitDemo()
    setActiveThread(null)
    setPrompt('')
    setStartError(null)
    setNotice(null)
  }, [exitDemo])

  const handleSelectProject = useCallback(
    (projectId: string) => {
      exitDemo()
      setCurrentProjectId(projectId)
      setActiveThread(null)
      setPrompt('')
      setStartError(null)
      setNotice(null)
    },
    [exitDemo],
  )

  const handleOpenThread = useCallback(
    (thread: LocalAgentThreadSummary) => {
      exitDemo()
      setActiveThread({ projectId: thread.projectId, threadId: thread.id })
      setPrompt('')
      setStartError(null)
      setNotice(null)
      const enabled = config.models.filter((model) => model.enabled !== false)
      if (enabled.some((model) => model.id === thread.modelId)) setModelId(thread.modelId)
    },
    [config.models, exitDemo],
  )

  const handleSend = useCallback(async () => {
    if (!chatProjectId || !modelId) return
    const text = prompt.trim()
    if (!text) return
    setStartError(null)
    setNotice(null)
    const result = await startRun({ projectId: chatProjectId, threadId: activeThread?.threadId, modelId, prompt: text })
    if (!result.ok) {
      setStartError(t('localAgent.runStartedError', { error: result.error }))
      return
    }
    setActiveThread({ projectId: chatProjectId, threadId: result.threadId })
    setPrompt('')
    void loadRuns()
  }, [chatProjectId, activeThread, modelId, prompt, startRun, t, loadRuns])

  const handleStop = useCallback(async () => {
    if (!chatProjectId) return
    await cancelRun(chatProjectId)
  }, [chatProjectId, cancelRun])

  const handleApprovalDecision = useCallback(
    async (approved: boolean) => {
      if (!chatProjectId || !latestTurn || !approval) return
      await respondApproval({ projectId: chatProjectId, runId: latestTurn.summary.id, approvalId: approval.approvalId, approved })
    },
    [chatProjectId, latestTurn, approval, respondApproval],
  )

  const refreshSelectedThread = useCallback(async () => {
    if (!activeThread) return
    await loadThread(activeThread.projectId, activeThread.threadId)
  }, [activeThread, loadThread])

  const openJournal = useCallback(async () => {
    await refreshSelectedThread()
    setJournalOpen(true)
  }, [refreshSelectedThread])

  const openChanges = useCallback(async () => {
    await refreshSelectedThread()
    setChangesOpen(true)
  }, [refreshSelectedThread])

  const handleUndo = useCallback(async () => {
    if (!chatProjectId || !latestTurn) return
    setUndoBusy(true)
    const result = await undoRun(chatProjectId, latestTurn.summary.id)
    setUndoBusy(false)
    setUndoOpen(false)
    if (!result.ok) {
      setNotice(result.error ? t('localAgent.undoFailed', { error: result.error }) : t('localAgent.undoNothing'))
      return
    }
    const skipped = result.skipped.length > 0 ? ` · ${t('localAgent.undoSkipped', { count: String(result.skipped.length) })}` : ''
    setNotice(result.reverted.length === 0 ? t('localAgent.undoNothing') : `${t('localAgent.undoDone', { count: String(result.reverted.length) })}${skipped}`)
  }, [chatProjectId, latestTurn, undoRun, t])

  return (
    <div className="flex h-full flex-col">
      <AppRouteHeader
        title={t('localAgent.globalTitle')}
        cardLabel={t('common.pageActions')}
        cardOpen={cardOpen}
        onCardOpenChange={setCardOpen}
        onBack={() => {
          if (window.location.hash === '#agents') {
            void window.electronAPI.closeWindow()
            return
          }
          goBack()
        }}
        renderCard={() => ({
          center: (
            <div className="relative w-[clamp(220px,26vw,420px)]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              <Input
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('localAgent.global.searchPlaceholder')}
                textSize="xs"
                className="h-8 rounded-full border-0 py-1 pl-9 pr-3 text-[color:var(--color-foreground)] placeholder:text-[color:var(--color-muted-foreground)] focus-visible:ring-0 focus-visible:ring-offset-0"
                style={{ background: 'transparent', boxShadow: 'none' }}
              />
            </div>
          ),
          end: (
            <button
              type="button"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={() => {
                void handleRefresh()
              }}
              title={t('localAgent.global.refresh')}
              aria-label={t('localAgent.global.refresh')}
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} strokeWidth={1.8} />
            </button>
          ),
        })}
      />

      <div className="flex min-h-0 flex-1">
        {sidebar.collapsed ? (
          <CollapsedSidebarRail expandLabel={t('common.sidebar.expand')} onExpand={() => sidebar.setCollapsed(false)} side="left" className="w-[72px]">
            <SidebarRailItem label={t('localAgent.newChat')} onClick={handleNewChat}>
              <SquarePen className="h-4 w-4" strokeWidth={1.8} />
            </SidebarRailItem>
            <SidebarRailItem label={t('localAgent.search')} onClick={focusSearch}>
              <Search className="h-4 w-4" strokeWidth={1.8} />
            </SidebarRailItem>
            <SidebarRailItem label={demoDetail ? t('localAgent.demo.append') : t('localAgent.demo.entry')} onClick={startDemo} tooltipSide="right">
              <Sparkles className="h-4 w-4" strokeWidth={1.8} />
            </SidebarRailItem>
            <SidebarRailItem label={t('localAgent.settingsLabel')} onClick={goAgentSettings}>
              <Settings className="h-4 w-4" strokeWidth={1.8} />
            </SidebarRailItem>
          </CollapsedSidebarRail>
        ) : (
          <div ref={sidebarRef} className="flex min-h-0 shrink-0" style={{ width: sidebar.resolvedWidth }}>
            <AgentsWorkspaceSidebar
              projects={projects}
              threads={filteredThreads}
              currentProjectId={currentProjectId}
              selectedThreadId={activeThread?.threadId ?? null}
              onSelectProject={handleSelectProject}
              onNewChat={handleNewChat}
              onOpenThread={handleOpenThread}
              onOpenDemo={startDemo}
              demoActive={Boolean(demoDetail)}
              demoRunning={demoDetail?.summary.status === 'running'}
              onOpenSettings={goAgentSettings}
              onSearch={focusSearch}
            />
          </div>
        )}
        {sidebar.collapsed ? null : <SidebarEdgeDivider side="left" collapsed={false} isResizing={sidebar.isResizing} onToggleCollapsed={() => sidebar.setCollapsed(true)} onStartResize={(event) => sidebar.startResize(event, sidebarResizeTarget.current)} />}

        <main className="flex min-w-0 flex-1 flex-col">
          {demoDetail ? (
            <>
              <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
                <Sparkles className="h-4 w-4 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.8} />
                <h2 className="shrink-0 text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.demo.title')}</h2>
                <AgentStatusPill status={demoDetail.summary.status} />
                <span className="min-w-0 truncate text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.demo.hint')}</span>
                <button type="button" className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]" onClick={exitDemo}>
                  <X className="h-3 w-3" />
                  {t('localAgent.demo.exit')}
                </button>
              </div>
              <AgentConversation detail={demoDetail} projectPath={currentProject?.path ?? ''} approval={null} onApprovalDecision={() => undefined} />
              <div className="border-t border-[color:var(--color-border)] px-6 py-3 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{demoDetail.summary.status === 'success' ? `${t('localAgent.demo.hint')} · ${t('localAgent.demo.appendHint')}` : t('localAgent.demo.hint')}</div>
            </>
          ) : activeThread && mergedDetail && latestTurn ? (
            <>
              <AgentRunHeader
                summary={latestTurn.summary}
                title={mergedDetail.summary.title}
                status={mergedDetail.summary.status}
                onOpenChanges={() => {
                  void openChanges()
                }}
                onOpenJournal={() => {
                  void openJournal()
                }}
                onUndo={() => setUndoOpen(true)}
              />
              {notice ? (
                <div className="flex items-center justify-between gap-2 border-b border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40 px-6 py-2 text-[11px] text-[color:var(--color-foreground)]">
                  <span className="min-w-0 truncate">{notice}</span>
                  <button type="button" className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]" onClick={() => setNotice(null)} aria-label={t('common.close')}>
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ) : null}
              <AgentConversation detail={mergedDetail} projectPath={latestTurn.summary.projectPath} approval={approval} onApprovalDecision={handleApprovalDecision} />
              <div className="px-6 pb-6 pt-3">
                <AgentComposer
                  projectName={activeProjectName}
                  value={prompt}
                  onChange={setPrompt}
                  onSend={() => {
                    void handleSend()
                  }}
                  onStop={() => {
                    void handleStop()
                  }}
                  modelId={modelId}
                  modelOptions={modelOptions}
                  onModelChange={setModelId}
                  onManageModels={goAgentSettings}
                  onOpenCapabilities={() => setCapabilitiesOpen(true)}
                  active={active}
                  busy={starting}
                  error={startError}
                  disabled={otherThreadRunning}
                  disabledHint={otherThreadRunning ? t('localAgent.projectBusy') : undefined}
                  contextTokens={contextTokens}
                  contextWindow={contextWindow}
                  runStep={runStep}
                />
              </div>
            </>
          ) : activeThread ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
          ) : (
            <>
              <AgentEmptyHero projectName={currentProject ? projectDisplayName(currentProject) : null} />
              <div className="px-6 pb-6">
                <AgentComposer
                  projectName={currentProject ? projectDisplayName(currentProject) : ''}
                  value={prompt}
                  onChange={setPrompt}
                  onSend={() => {
                    void handleSend()
                  }}
                  onStop={() => {
                    void handleStop()
                  }}
                  modelId={modelId}
                  modelOptions={modelOptions}
                  onModelChange={setModelId}
                  onManageModels={goAgentSettings}
                  onOpenCapabilities={() => setCapabilitiesOpen(true)}
                  active={false}
                  busy={starting}
                  error={startError}
                  disabled={otherThreadRunning}
                  disabledHint={otherThreadRunning ? t('localAgent.projectBusy') : undefined}
                  contextTokens={contextTokens}
                  contextWindow={contextWindow}
                  autoFocus
                />
              </div>
            </>
          )}
        </main>
      </div>

      <AgentCapabilitiesDialog open={capabilitiesOpen} onClose={() => setCapabilitiesOpen(false)} />
      <AgentJournalDialog open={journalOpen} onClose={() => setJournalOpen(false)} entries={mergedDetail?.journal ?? []} />
      <AgentChangesDialog open={changesOpen} onClose={() => setChangesOpen(false)} changes={mergedDetail?.changes ?? []} />
      <ConfirmDialog
        open={undoOpen}
        onClose={() => setUndoOpen(false)}
        onConfirm={() => {
          void handleUndo()
        }}
        ariaLabel={t('localAgent.undo')}
        title={t('localAgent.undoConfirmTitle')}
        description={t('localAgent.undoConfirmDescription')}
        confirmLabel={t('localAgent.undo')}
        busy={undoBusy}
      />
    </div>
  )
}
