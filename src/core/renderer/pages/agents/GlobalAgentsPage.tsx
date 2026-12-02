import { RefreshCw, Search, Settings, Sparkles, SquarePen, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { shallow } from 'zustand/shallow'
import type { LocalAgentMessage, LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW } from '../../../shared/localAgent/types'
import { AppRouteHeader } from '../../components/AppRouteHeader'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { Input } from '../../components/ui/input'
import type { SelectOption } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { useI18n } from '../../i18n'
import { isDemoApproval } from '../../lib/agentDemo'
import { resolveLocalAgentCompressNotice } from '../../lib/localAgentCompressError'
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
import { AgentSettingsPane } from '../agent/AgentSettingsPane'
import { AgentStatusPill } from '../agent/AgentStatusPill'
import { groupLocalAgentThreads, isLocalAgentRunActive } from '../agent/agent.ui'
import { AgentsWorkspaceSidebar } from './AgentsWorkspaceSidebar'

const AGENTS_PROJECT_STORAGE_KEY = 'app:agents-current-project-id'

/** 记住上次在 Agents 工作区选中的项目，重开页面/独立窗口时恢复，而不是永远落到第一个。 */
function readStoredProjectId(): string | null {
  try {
    const value = window.localStorage.getItem(AGENTS_PROJECT_STORAGE_KEY)
    return value && value.trim() ? value : null
  } catch {
    return null
  }
}

function storeProjectId(projectId: string): void {
  try {
    window.localStorage.setItem(AGENTS_PROJECT_STORAGE_KEY, projectId)
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

export function GlobalAgentsPage() {
  const { t } = useI18n()

  const goBack = useBackToPreviousRoute('/')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const openAgentSettings = useCallback(() => setSettingsOpen(true), [])
  const runs = useAppStore((s) => s.localAgentRuns, shallow)
  const projects = useAppStore((s) => s.projects, shallow)
  const config = useAppStore((s) => s.localAgentConfig)
  const busyProjectId = useAppStore((s) => s.localAgentBusyProjectId)
  const threadTurns = useAppStore((s) => s.localAgentThreadTurns, shallow)
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const approvalRequests = useAppStore((s) => s.approvalRequests)
  const approvalsLoaded = useAppStore((s) => s.approvalsLoaded)
  const loadRuns = useAppStore((s) => s.loadLocalAgentRuns)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const loadWorkspaceConfig = useAppStore((s) => s.loadConfig)
  const loadThread = useAppStore((s) => s.loadLocalAgentThread)
  const startRun = useAppStore((s) => s.startLocalAgentRun)
  const cancelRun = useAppStore((s) => s.cancelLocalAgentRun)
  const respondApproval = useAppStore((s) => s.respondApproval)
  const compressContext = useAppStore((s) => s.compressLocalAgentContext)
  const compressProgress = useAppStore((s) => s.localAgentCompressProgress)
  const undoRun = useAppStore((s) => s.undoLocalAgentRun)
  const clearThread = useAppStore((s) => s.clearLocalAgentThread)
  // 演示会话放在 store：切换路由/页面卸载时继续跑，审批和系统通知照常触发。
  const demoDetail = useAppStore((s) => s.agentDemoDetail)
  const startAgentDemo = useAppStore((s) => s.startAgentDemo)
  const exitAgentDemo = useAppStore((s) => s.exitAgentDemo)

  const [query, setQuery] = useState('')
  const [cardOpen, setCardOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(() => readStoredProjectId())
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
  const [compressingContext, setCompressingContext] = useState(false)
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
      const stored = readStoredProjectId()
      if (stored && projects.some((project) => project.id === stored)) return stored
      return projects[0]?.id ?? null
    })
  }, [projects])

  useEffect(() => {
    if (currentProjectId && projects.some((project) => project.id === currentProjectId)) storeProjectId(currentProjectId)
  }, [currentProjectId, projects])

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
  const chatProjectId = activeThread?.projectId ?? currentProjectId
  // 压缩进行中在对话流末尾插入一条待定分隔行：摘要增量流式展示，完成后由落盘消息接管。
  const compressPendingMessage = useMemo<LocalAgentMessage | null>(() => {
    if (!compressingContext) return null
    const streamed = compressProgress && compressProgress.projectId === chatProjectId && compressProgress.threadId === activeThread?.threadId ? compressProgress.content : ''
    return { id: 'compress-pending', role: 'system', content: t('localAgent.context.compressing'), at: Date.now(), pending: true, ...(streamed.trim() ? { compressSummary: streamed } : {}) }
  }, [compressingContext, compressProgress, chatProjectId, activeThread, t])
  const mergedDetail = latestTurn
    ? {
        ...latestTurn,
        summary: {
          ...latestTurn.summary,
          title: activeThreadSummary?.title ?? latestTurn.summary.title,
          status: activeThreadSummary?.status ?? latestTurn.summary.status,
        },
        messages: [...activeTurns.flatMap((turn) => turn.messages), ...(compressPendingMessage ? [compressPendingMessage] : [])],
      }
    : null
  const selectedStatus = activeThreadSummary?.status ?? latestTurn?.summary.status ?? null
  const active = selectedStatus ? isLocalAgentRunActive(selectedStatus) : false
  const starting = Boolean(chatProjectId && busyProjectId === chatProjectId)
  const approval = latestTurn ? (approvalRequests.find((request) => request.context?.runId === latestTurn.summary.id) ?? (approvalsLoaded ? null : (latestTurn.summary.pendingApproval ?? null))) : null
  const otherThreadRunning = useMemo(() => allThreads.some((thread) => thread.projectId === chatProjectId && thread.id !== activeThread?.threadId && isLocalAgentRunActive(thread.status)), [allThreads, chatProjectId, activeThread])
  const activeProject = activeThreadSummary ? (projectById.get(activeThreadSummary.projectId) ?? null) : null
  const activeProjectName = activeProject ? projectDisplayName(activeProject) : (activeThreadSummary?.projectPath ?? (currentProject ? projectDisplayName(currentProject) : ''))
  const contextWindow = config.models.find((model) => model.id === modelId)?.contextWindow ?? DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW
  const contextTokens = activeThreadSummary?.contextTokens ?? latestTurn?.summary.contextTokens ?? null
  const contextBreakdown = latestTurn?.summary.contextBreakdown ?? null
  const runStep = active && latestTurn ? { current: latestTurn.summary.step, max: latestTurn.summary.maxSteps } : null

  const focusSearch = useCallback(() => {
    setCardOpen(true)
    if (focusSearchFrameRef.current !== null) cancelAnimationFrame(focusSearchFrameRef.current)
    focusSearchFrameRef.current = requestAnimationFrame(() => {
      focusSearchFrameRef.current = requestAnimationFrame(() => searchRef.current?.focus())
    })
  }, [])

  const exitDemo = useCallback(() => {
    exitAgentDemo()
  }, [exitAgentDemo])

  const startDemo = useCallback(() => {
    if (demoDetail && isLocalAgentRunActive(demoDetail.summary.status)) return
    setSettingsOpen(false)
    if (!demoDetail) {
      setActiveThread(null)
      clearThread()
      setPrompt('')
    }
    setStartError(null)
    setNotice(null)
    startAgentDemo({
      projectId: currentProjectId ?? '',
      projectPath: currentProject?.path ?? '',
      labels: {
        prompt: t('localAgent.demo.prompt'),
        intro: t('localAgent.demo.intro'),
        plan: t('localAgent.demo.plan'),
        reasoning: t('localAgent.demo.reasoning'),
        afterRead: t('localAgent.demo.afterRead'),
        afterEdit: t('localAgent.demo.afterEdit'),
        beforeCommand: t('localAgent.demo.beforeCommand'),
        commandRejected: t('localAgent.demo.commandRejected'),
        final: t('localAgent.demo.final'),
        followUp: t('localAgent.demo.followUp'),
        followPlan: t('localAgent.demo.followPlan'),
        followAfter: t('localAgent.demo.followAfter'),
        followFinal: t('localAgent.demo.followFinal'),
        rejectedSummary: t('localAgent.demo.rejectedSummary'),
        compressed: t('localAgent.demo.compressed'),
        compressedSummary: t('localAgent.demo.compressedSummary'),
        compressing: t('localAgent.context.compressing'),
      },
    })
  }, [demoDetail, currentProjectId, currentProject, clearThread, t, startAgentDemo])

  const demoApproval = demoDetail ? (approvalRequests.find((request) => isDemoApproval(request) && request.context?.runId === demoDetail.summary.id) ?? null) : null

  const handleDemoApprovalDecision = useCallback(
    async (approved: boolean, remember?: boolean) => {
      if (!demoApproval) return
      await respondApproval(demoApproval.id, approved, remember)
    },
    [demoApproval, respondApproval],
  )

  const handleCompressContext = useCallback(async () => {
    if (!chatProjectId || !activeThread || compressingContext) return
    setCompressingContext(true)
    const result = await compressContext(chatProjectId, activeThread.threadId)
    setCompressingContext(false)
    if (!result.ok) {
      const compressNotice = resolveLocalAgentCompressNotice(result, t)
      toast[compressNotice.kind](compressNotice.title, { description: compressNotice.description, durationMs: 5_000 })
    }
  }, [chatProjectId, activeThread, compressingContext, compressContext, t])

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
    setSettingsOpen(false)
    exitDemo()
    setActiveThread(null)
    setPrompt('')
    setStartError(null)
    setNotice(null)
  }, [exitDemo])

  const handleSelectProject = useCallback(
    (projectId: string) => {
      setSettingsOpen(false)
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
      setSettingsOpen(false)
      exitDemo()
      setCurrentProjectId(thread.projectId)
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
    async (approved: boolean, remember?: boolean) => {
      if (!approval) return
      await respondApproval(approval.id, approved, remember)
    },
    [approval, respondApproval],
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
            <SidebarRailItem label={t('localAgent.settingsLabel')} onClick={openAgentSettings}>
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
              demoRunning={demoDetail ? isLocalAgentRunActive(demoDetail.summary.status) : false}
              onOpenSettings={openAgentSettings}
              onSearch={focusSearch}
            />
          </div>
        )}
        {sidebar.collapsed ? null : <SidebarEdgeDivider side="left" collapsed={false} isResizing={sidebar.isResizing} onToggleCollapsed={() => sidebar.setCollapsed(true)} onStartResize={(event) => sidebar.startResize(event, sidebarResizeTarget.current)} />}

        <main className="flex min-w-0 flex-1 flex-col">
          {settingsOpen ? (
            <AgentSettingsPane onBack={() => setSettingsOpen(false)} />
          ) : demoDetail ? (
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
              <AgentConversation detail={demoDetail} projectPath={currentProject?.path ?? ''} approval={demoApproval} onApprovalDecision={handleDemoApprovalDecision} />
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
                  onManageModels={openAgentSettings}
                  onOpenCapabilities={() => setCapabilitiesOpen(true)}
                  active={active}
                  busy={starting}
                  error={startError}
                  disabled={otherThreadRunning}
                  disabledHint={otherThreadRunning ? t('localAgent.projectBusy') : undefined}
                  contextTokens={contextTokens}
                  contextBreakdown={contextBreakdown}
                  onCompressContext={handleCompressContext}
                  compressingContext={compressingContext}
                  canCompressContext={Boolean(latestTurn && !active)}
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
                  onManageModels={openAgentSettings}
                  onOpenCapabilities={() => setCapabilitiesOpen(true)}
                  active={false}
                  busy={starting}
                  error={startError}
                  disabled={otherThreadRunning}
                  disabledHint={otherThreadRunning ? t('localAgent.projectBusy') : undefined}
                  contextTokens={contextTokens}
                  contextBreakdown={contextBreakdown}
                  onCompressContext={handleCompressContext}
                  compressingContext={compressingContext}
                  canCompressContext={Boolean(latestTurn && !active)}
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
