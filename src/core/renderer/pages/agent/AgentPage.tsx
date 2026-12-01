import { Plus, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import type { LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ProjectHeaderActions } from '../../components/ProjectHeaderActions'
import { ProjectPageShell, useProjectHeaderCollapsed } from '../../components/ProjectPageShell'
import type { ProjectPaneTab } from '../../components/ProjectPaneTabs'
import type { SelectOption } from '../../components/ui/select'
import { useI18n } from '../../i18n'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { projectDisplayName } from '../../lib/projectDisplay'
import { preloadProjectPane } from '../../lib/projectPagePreload'
import { useAppStore } from '../../stores/appStore'
import { localAgentThreadKey } from '../../stores/appStore.localAgentSlice'
import { AgentCapabilitiesDialog } from './AgentCapabilitiesDialog'
import { AgentChangesDialog } from './AgentChangesDialog'
import { AgentComposer } from './AgentComposer'
import { AgentConversation } from './AgentConversation'
import { AgentEmptyHero } from './AgentEmptyHero'
import { AgentHistoryList } from './AgentHistoryList'
import { AgentJournalDialog } from './AgentJournalDialog'
import { AgentRunHeader } from './AgentRunHeader'
import { EMPTY_LOCAL_AGENT_RUNS, groupLocalAgentThreads, isLocalAgentRunActive } from './agent.ui'

export function AgentPage() {
  const { t } = useI18n()
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const goBack = useBackToPreviousRoute(projectId ? `/project/${projectId}/code` : '/')
  const [projectHeaderCollapsed, setProjectHeaderCollapsed] = useProjectHeaderCollapsed()
  const project = useAppStore((s) => {
    const found = s.projects.find((item) => item.id === projectId)
    if (!found) return undefined
    return { id: found.id, path: found.path, name: found.name, customName: found.customName, pinned: found.pinned }
  }, shallow)
  const runs = useAppStore((s) => (projectId ? (s.localAgentRunsByProjectId[projectId] ?? EMPTY_LOCAL_AGENT_RUNS) : EMPTY_LOCAL_AGENT_RUNS))
  const config = useAppStore((s) => s.localAgentConfig)
  const busyProjectId = useAppStore((s) => s.localAgentBusyProjectId)
  const threadTurns = useAppStore((s) => s.localAgentThreadTurns, shallow)
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const approvals = useAppStore((s) => s.localAgentApprovalByRunId)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const loadRuns = useAppStore((s) => s.loadLocalAgentRuns)
  const loadThread = useAppStore((s) => s.loadLocalAgentThread)
  const startRun = useAppStore((s) => s.startLocalAgentRun)
  const cancelRun = useAppStore((s) => s.cancelLocalAgentRun)
  const respondApproval = useAppStore((s) => s.respondLocalAgentApproval)
  const undoRun = useAppStore((s) => s.undoLocalAgentRun)
  const clearThread = useAppStore((s) => s.clearLocalAgentThread)

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [modelId, setModelId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [startError, setStartError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false)
  const [journalOpen, setJournalOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const [undoOpen, setUndoOpen] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)

  const projectIdValue = projectId ?? ''
  const threads = useMemo(() => groupLocalAgentThreads(runs), [runs])
  const selectedThread = selectedThreadId ? (threads.find((thread) => thread.id === selectedThreadId) ?? null) : null
  const expectedKey = projectIdValue && selectedThreadId ? localAgentThreadKey(projectIdValue, selectedThreadId) : null
  const activeTurns = expectedKey && threadKey === expectedKey ? threadTurns : []
  const latestTurn = activeTurns[activeTurns.length - 1] ?? null
  const mergedDetail = latestTurn
    ? {
        ...latestTurn,
        summary: {
          ...latestTurn.summary,
          title: selectedThread?.title ?? latestTurn.summary.title,
          status: selectedThread?.status ?? latestTurn.summary.status,
        },
        messages: activeTurns.flatMap((turn) => turn.messages),
      }
    : null
  const selectedStatus = selectedThread?.status ?? latestTurn?.summary.status ?? null
  const active = selectedStatus ? isLocalAgentRunActive(selectedStatus) : false
  const starting = Boolean(projectIdValue && busyProjectId === projectIdValue)
  const approval = latestTurn ? (approvals[latestTurn.summary.id] ?? latestTurn.summary.pendingApproval ?? null) : null
  const otherThreadRunning = useMemo(() => threads.some((thread) => thread.id !== selectedThreadId && isLocalAgentRunActive(thread.status)), [threads, selectedThreadId])
  const contextWindow = config.models.find((model) => model.id === modelId)?.contextWindow ?? DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW
  const contextTokens = selectedThread?.contextTokens ?? latestTurn?.summary.contextTokens ?? null
  const runStep = active && latestTurn ? { current: latestTurn.summary.step, max: latestTurn.summary.maxSteps } : null

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  useEffect(() => {
    setSelectedThreadId(null)
    setPrompt('')
    setStartError(null)
    setNotice(null)
    if (projectIdValue) void loadRuns(projectIdValue)
  }, [projectIdValue, loadRuns])

  const projectExists = Boolean(project)

  useEffect(() => {
    if (!projectIdValue || !projectExists) {
      clearThread()
      return
    }
    return () => clearThread()
  }, [projectIdValue, projectExists, clearThread])

  useEffect(() => {
    if (!projectIdValue || !selectedThreadId) {
      clearThread()
      return
    }
    if (threadKey === localAgentThreadKey(projectIdValue, selectedThreadId)) return
    void loadThread(projectIdValue, selectedThreadId)
  }, [projectIdValue, selectedThreadId, threadKey, loadThread, clearThread])

  useEffect(() => {
    const enabledModels = config.models.filter((model) => model.enabled !== false)
    if (enabledModels.length === 0) {
      if (modelId) setModelId('')
      return
    }
    if (enabledModels.some((model) => model.id === modelId)) return
    setModelId(enabledModels.find((model) => model.id === config.activeModelId)?.id ?? enabledModels[0].id)
  }, [config.models, config.activeModelId, modelId])

  const modelOptions = useMemo<SelectOption[]>(() => config.models.filter((model) => model.enabled !== false).map((model) => ({ value: model.id, label: model.name || model.model || model.id })), [config.models])

  const navigateToPane = useCallback(
    (pane: ProjectPaneTab) => {
      if (!projectId) return
      navigate(`/project/${projectId}/${pane}`)
    },
    [navigate, projectId],
  )

  const handleSelectPane = useCallback(
    (pane: ProjectPaneTab) => {
      if (pane === 'agent') return
      navigateToPane(pane)
    },
    [navigateToPane],
  )

  const handleNewChat = useCallback(() => {
    setSelectedThreadId(null)
    setPrompt('')
    setStartError(null)
    setNotice(null)
  }, [])

  const handleSelectThread = useCallback(
    (thread: LocalAgentThreadSummary) => {
      setSelectedThreadId(thread.id)
      setPrompt('')
      setStartError(null)
      setNotice(null)
      const enabled = config.models.filter((model) => model.enabled !== false)
      if (enabled.some((model) => model.id === thread.modelId)) setModelId(thread.modelId)
    },
    [config.models],
  )

  const refreshSelectedThread = useCallback(async () => {
    if (!projectIdValue || !selectedThreadId) return
    await loadThread(projectIdValue, selectedThreadId)
  }, [projectIdValue, selectedThreadId, loadThread])

  const openJournal = useCallback(async () => {
    await refreshSelectedThread()
    setJournalOpen(true)
  }, [refreshSelectedThread])

  const openChanges = useCallback(async () => {
    await refreshSelectedThread()
    setChangesOpen(true)
  }, [refreshSelectedThread])

  const handleSend = useCallback(async () => {
    if (!projectIdValue || !modelId) return
    const text = prompt.trim()
    if (!text) return
    setStartError(null)
    setNotice(null)
    const result = await startRun({ projectId: projectIdValue, threadId: selectedThreadId ?? undefined, modelId, prompt: text })
    if (!result.ok) {
      setStartError(t('localAgent.runStartedError', { error: result.error }))
      return
    }
    setSelectedThreadId(result.threadId)
    setPrompt('')
    void loadRuns(projectIdValue)
  }, [projectIdValue, selectedThreadId, modelId, prompt, startRun, t, loadRuns])

  const handleStop = useCallback(async () => {
    if (!projectIdValue) return
    await cancelRun(projectIdValue)
  }, [projectIdValue, cancelRun])

  const handleApprovalDecision = useCallback(
    async (approved: boolean) => {
      if (!projectIdValue || !latestTurn || !approval) return
      await respondApproval({ projectId: projectIdValue, runId: latestTurn.summary.id, approvalId: approval.approvalId, approved })
    },
    [projectIdValue, latestTurn, approval, respondApproval],
  )

  const handleUndo = useCallback(async () => {
    if (!projectIdValue || !latestTurn) return
    setUndoBusy(true)
    const result = await undoRun(projectIdValue, latestTurn.summary.id)
    setUndoBusy(false)
    setUndoOpen(false)
    if (!result.ok) {
      setNotice(result.error ? t('localAgent.undoFailed', { error: result.error }) : t('localAgent.undoNothing'))
      return
    }
    const skipped = result.skipped.length > 0 ? ` · ${t('localAgent.undoSkipped', { count: String(result.skipped.length) })}` : ''
    setNotice(result.reverted.length === 0 ? t('localAgent.undoNothing') : `${t('localAgent.undoDone', { count: String(result.reverted.length) })}${skipped}`)
  }, [projectIdValue, latestTurn, undoRun, t])

  const projectName = project ? projectDisplayName(project) : t('common.workspace')

  return (
    <ProjectPageShell
      title={projectName}
      onBack={goBack}
      activePane="agent"
      onPreloadPane={preloadProjectPane}
      onSelectPane={handleSelectPane}
      projectHeaderCollapsed={projectHeaderCollapsed}
      onProjectHeaderCollapsedChange={setProjectHeaderCollapsed}
      actions={projectId ? <ProjectHeaderActions projectId={projectId} /> : undefined}
      contentClassName="mx-auto flex h-full min-h-0 w-full min-w-0 max-w-[1400px] flex-col overflow-hidden"
    >
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[248px] shrink-0 flex-col border-r border-[color:var(--color-border)] bg-[color:var(--color-card)]/30">
          <div className="px-2 pb-2 pt-3">
            <button type="button" className="flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-xs font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60" onClick={handleNewChat}>
              <Plus className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              {t('localAgent.newChat')}
            </button>
          </div>
          <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.runHistory')}</div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            <AgentHistoryList threads={threads} selectedThreadId={selectedThreadId} onSelectThread={handleSelectThread} emptyText={t('localAgent.noChats')} />
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          {selectedThreadId && mergedDetail && latestTurn ? (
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
              <AgentConversation detail={mergedDetail} projectPath={project?.path ?? ''} approval={approval} onApprovalDecision={handleApprovalDecision} />
              <div className="px-6 pb-6 pt-3">
                <AgentComposer
                  projectName={projectName}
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
                  onManageModels={() => navigate('/settings/local-agent')}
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
          ) : selectedThreadId ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
          ) : (
            <>
              <AgentEmptyHero projectName={projectName} />
              <div className="px-6 pb-6">
                <AgentComposer
                  projectName={projectName}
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
                  onManageModels={() => navigate('/settings/local-agent')}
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
    </ProjectPageShell>
  )
}
