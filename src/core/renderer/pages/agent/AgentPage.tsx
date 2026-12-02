import { Settings, SquarePen, X } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { resolveLocalAgentContextBudget } from '../../../shared/localAgent/contextBudget'
import type { LocalAgentImageAttachment, LocalAgentMessage, LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { ApprovalCard } from '../../components/approval/ApprovalCard'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ProjectHeaderActions } from '../../components/ProjectHeaderActions'
import { ProjectPageShell, useProjectHeaderCollapsed } from '../../components/ProjectPageShell'
import type { ProjectPaneTab } from '../../components/ProjectPaneTabs'
import { SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import type { SelectOption } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { agentComposerDraftKey, useAgentComposerDraft } from '../../hooks/useAgentDraft'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { useI18n } from '../../i18n'
import { resolveLocalAgentCompressNotice } from '../../lib/localAgentCompressError'
import { projectDisplayName } from '../../lib/projectDisplay'
import { preloadProjectPane } from '../../lib/projectPagePreload'
import { useAppStore } from '../../stores/appStore'
import { localAgentPendingKey, localAgentThreadKey } from '../../stores/appStore.localAgentSlice'
import type { LocalAgentQueuedMessage } from '../../stores/appStore.types'
import { AgentsWorkspaceSidebar } from '../agents/AgentsWorkspaceSidebar'
import { isOpenRequirementStatus } from '../requirements/requirementPage.utils'
import { SessionProjectContextMenu } from '../sessions/SessionProjectContextMenu'
import type { AgentApprovalPreset } from './AgentApprovalMode'
import { AgentCapabilitiesDialog } from './AgentCapabilitiesDialog'
import { AgentChangesDialog } from './AgentChangesDialog'
import { AgentComposer } from './AgentComposer'
import { AgentContextDialog } from './AgentContextDialog'
import { AgentConversation } from './AgentConversation'
import { AgentEmptyHero } from './AgentEmptyHero'
import { AgentJournalDialog } from './AgentJournalDialog'
import { AgentPlanBar } from './AgentPlanBar'
import { AgentQuestionPanel } from './AgentQuestionPanel'
import { AgentQueueRail } from './AgentQueueRail'
import { AgentRequirementRail, renderAgentRequirementRailItems } from './AgentRequirementRail'
import { AgentRunHeader } from './AgentRunHeader'
import { AgentRunStatsDialog } from './AgentRunStatsDialog'
import { AgentSettingsPane } from './AgentSettingsPane'
import { AgentWorkspaceSidebarFrame } from './AgentWorkspaceSidebarFrame'
import { appendEchoMessage, buildPendingEchoDetail, EMPTY_LOCAL_AGENT_RUNS, groupLocalAgentThreads, isLocalAgentRunActive, latestLocalAgentPlan } from './agent.ui'
import { compressImageForAgent, MAX_AGENT_IMAGES } from './agentImage'
import { useAgentMessageSend } from './useAgentMessageSend'
import { useAgentRequirements } from './useAgentRequirements'

const EMPTY_REQUIREMENT_SUMMARIES: RequirementSummary[] = []
const EMPTY_QUEUED_MESSAGES: LocalAgentQueuedMessage[] = []

export function AgentPage() {
  const { t } = useI18n()
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const goBack = useBackToPreviousRoute(projectId ? `/project/${projectId}/code` : '/')
  const [projectHeaderCollapsed, setProjectHeaderCollapsed] = useProjectHeaderCollapsed()
  const project = useAppStore((s) => {
    const found = s.projects.find((item) => item.id === projectId)
    if (!found) return undefined
    return { id: found.id, path: found.path, name: found.name, customName: found.customName, pinned: found.pinned, aiRuntimeProfileId: found.aiRuntimeProfileId, cli: found.cli }
  }, shallow)
  const runs = useAppStore((s) => (projectId ? (s.localAgentRunsByProjectId[projectId] ?? EMPTY_LOCAL_AGENT_RUNS) : EMPTY_LOCAL_AGENT_RUNS))
  const config = useAppStore((s) => s.localAgentConfig)
  const threadTurns = useAppStore((s) => s.localAgentThreadTurns, shallow)
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const approvalRequests = useAppStore((s) => s.approvalRequests)
  const approvalsLoaded = useAppStore((s) => s.approvalsLoaded)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const saveConfig = useAppStore((s) => s.saveLocalAgentConfig)
  const loadRuns = useAppStore((s) => s.loadLocalAgentRuns)
  const loadThread = useAppStore((s) => s.loadLocalAgentThread)
  const cancelRun = useAppStore((s) => s.cancelLocalAgentRun)
  const steerRun = useAppStore((s) => s.steerLocalAgentRun)
  const pendingMessages = useAppStore((s) => s.localAgentPendingMessages)
  const removeQueuedMessage = useAppStore((s) => s.removeLocalAgentQueuedMessage)
  const updateQueuedMessage = useAppStore((s) => s.updateLocalAgentQueuedMessage)
  const moveQueuedMessage = useAppStore((s) => s.moveLocalAgentQueuedMessage)
  const respondApproval = useAppStore((s) => s.respondApproval)
  const compressContext = useAppStore((s) => s.compressLocalAgentContext)
  const compressProgress = useAppStore((s) => s.localAgentCompressProgress)
  const undoRun = useAppStore((s) => s.undoLocalAgentRun)
  const clearThread = useAppStore((s) => s.clearLocalAgentThread)
  const requirementSummaries = useAppStore((s) => (projectId ? (s.requirementSummariesByProjectId[projectId] ?? EMPTY_REQUIREMENT_SUMMARIES) : EMPTY_REQUIREMENT_SUMMARIES))
  const location = useLocation()
  const handledFocusThreadRef = useRef<string | null>(null)

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [modelId, setModelId] = useState('')
  const composerDraftKey = agentComposerDraftKey(projectId ?? '', selectedThreadId)
  const [prompt, setPrompt] = useAgentComposerDraft(composerDraftKey)
  const [attachments, setAttachments] = useState<LocalAgentImageAttachment[]>([])
  const [startError, setStartError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [journalOpen, setJournalOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const [undoOpen, setUndoOpen] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)
  const [compressingContext, setCompressingContext] = useState(false)
  const [conversationMenu, setConversationMenu] = useState<{ x: number; y: number } | null>(null)

  const projectIdValue = projectId ?? ''
  const focusThreadId = (location.state as { focusThreadId?: string } | null)?.focusThreadId ?? null
  const threads = useMemo(() => groupLocalAgentThreads(runs), [runs])
  const selectedThread = selectedThreadId ? (threads.find((thread) => thread.id === selectedThreadId) ?? null) : null
  const expectedKey = projectIdValue && selectedThreadId ? localAgentThreadKey(projectIdValue, selectedThreadId) : null
  const activeTurns = expectedKey && threadKey === expectedKey ? threadTurns : []
  const latestTurn = activeTurns[activeTurns.length - 1] ?? null
  const pendingKey = projectIdValue && selectedThreadId ? localAgentPendingKey(projectIdValue, selectedThreadId) : null
  const queuedMessages = pendingKey ? (pendingMessages[pendingKey] ?? EMPTY_QUEUED_MESSAGES) : EMPTY_QUEUED_MESSAGES
  // 压缩进行中在对话流末尾插入一条待定分隔行：摘要增量流式展示，完成后由落盘消息接管。
  const compressPendingMessage = useMemo<LocalAgentMessage | null>(() => {
    if (!compressingContext) return null
    const streamed = compressProgress && compressProgress.projectId === projectIdValue && compressProgress.threadId === selectedThreadId ? compressProgress.content : ''
    return { id: 'compress-pending', role: 'system', content: t('localAgent.context.compressing'), at: Date.now(), pending: true, ...(streamed.trim() ? { compressSummary: streamed } : {}) }
  }, [compressingContext, compressProgress, projectIdValue, selectedThreadId, t])
  const mergedDetail = latestTurn
    ? {
        ...latestTurn,
        summary: {
          ...latestTurn.summary,
          title: selectedThread?.title ?? latestTurn.summary.title,
          status: selectedThread?.status ?? latestTurn.summary.status,
        },
        messages: [...activeTurns.flatMap((turn) => turn.messages), ...(compressPendingMessage ? [compressPendingMessage] : [])],
      }
    : null
  const selectedStatus = selectedThread?.status ?? latestTurn?.summary.status ?? null
  const active = selectedStatus ? isLocalAgentRunActive(selectedStatus) : false
  // 线程内最后一次发布过的计划一直可见，直到某个 run 发布了新计划；归属 run 决定是否还在转圈。
  const planSource = useMemo(() => {
    for (let index = activeTurns.length - 1; index >= 0; index -= 1) {
      const plan = latestLocalAgentPlan(activeTurns[index].messages)
      if (plan) return { plan, status: activeTurns[index].summary.status }
    }
    return null
  }, [activeTurns])
  const onRunStarted = useCallback(
    (started: { projectId: string; threadId: string }) => {
      setSelectedThreadId(started.threadId)
      void loadRuns(started.projectId)
    },
    [loadRuns],
  )
  const { starting, echoMessage, handleSend, clearEcho } = useAgentMessageSend({
    projectId: projectIdValue,
    threadId: selectedThreadId,
    turns: activeTurns,
    modelId,
    prompt,
    setPrompt,
    attachments,
    setAttachments,
    active,
    latestTurn,
    queuedMessages,
    composerDraftKey,
    setStartError,
    setNotice,
    onStarted: onRunStarted,
  })
  const displayDetail = appendEchoMessage(mergedDetail, echoMessage)
  const echoModel = config.models.find((item) => item.id === modelId)
  const pendingDetail = buildPendingEchoDetail(echoMessage, { projectId: projectIdValue, projectPath: project?.path ?? '', modelId, modelName: echoModel?.name ?? '', model: echoModel?.model ?? '' })
  const approval = latestTurn ? (approvalRequests.find((request) => request.context?.runId === latestTurn.summary.id) ?? (approvalsLoaded ? null : (latestTurn.summary.pendingApproval ?? null))) : null
  const otherThreadRunning = useMemo(() => threads.some((thread) => thread.id !== selectedThreadId && isLocalAgentRunActive(thread.status)), [threads, selectedThreadId])
  const openRequirementItems = useMemo(() => requirementSummaries.filter((item) => isOpenRequirementStatus(item.status)), [requirementSummaries])
  const hasLocalAgentModel = config.models.some((model) => model.enabled !== false)
  const requirementsDispatchBlockedHint = !config.enabled
    ? t('localAgent.requirements.disabled')
    : !hasLocalAgentModel
      ? t('localAgent.requirements.noModel')
      : active
        ? t('localAgent.requirements.runningHint')
        : otherThreadRunning
          ? t('localAgent.projectBusy')
          : starting
            ? t('localAgent.requirements.startingHint')
            : null
  const contextBudget = resolveLocalAgentContextBudget(config.models.find((model) => model.id === modelId)?.contextWindow).usableTokens
  const contextTokens = selectedThread?.contextTokens ?? latestTurn?.summary.contextTokens ?? null
  const contextBreakdown = latestTurn?.summary.contextBreakdown ?? null
  const runningStep = active ? (latestTurn?.summary.step ?? null) : null

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  // 需求 rail 与需求页同源：进页拉当前项目列表，文件被外部写入后刷新。
  useAgentRequirements(projectIdValue)

  useEffect(() => {
    setSelectedThreadId(null)
    setPrompt('')
    setStartError(null)
    setNotice(null)
    clearEcho()
    if (projectIdValue) void loadRuns(projectIdValue)
  }, [projectIdValue, loadRuns, clearEcho])

  const projectExists = Boolean(project)

  useEffect(() => {
    if (!projectIdValue || !projectExists) {
      clearThread()
      return
    }
    return () => clearThread()
  }, [projectIdValue, projectExists, clearThread])

  // 进入页面时若该项目有挂起审批，直接打开对应聊天，避免 toast 跳转后看不到审批卡。
  useEffect(() => {
    if (selectedThreadId || !projectIdValue) return
    const pendingThreadId = approvalRequests.find((request) => request.context?.projectId === projectIdValue && request.context?.threadId && threads.some((thread) => thread.id === request.context?.threadId))?.context?.threadId
    if (pendingThreadId) setSelectedThreadId(pendingThreadId)
  }, [approvalRequests, selectedThreadId, projectIdValue, threads])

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

  const handleOpenRequirementsPage = useCallback(
    (requirementId?: string) => {
      if (!projectId) return
      navigate(`/project/${projectId}/requirements`, { state: requirementId ? { focusRequirementId: requirementId } : undefined })
    },
    [navigate, projectId],
  )

  const handleNewChat = useCallback(() => {
    setSettingsOpen(false)
    setSelectedThreadId(null)
    setPrompt('')
    setStartError(null)
    setNotice(null)
    clearEcho()
  }, [clearEcho])

  const handleSelectThread = useCallback(
    (thread: LocalAgentThreadSummary) => {
      setSettingsOpen(false)
      setSelectedThreadId(thread.id)
      setPrompt('')
      setStartError(null)
      setNotice(null)
      clearEcho()
      const enabled = config.models.filter((model) => model.enabled !== false)
      if (enabled.some((model) => model.id === thread.modelId)) setModelId(thread.modelId)
    },
    [config.models, clearEcho],
  )

  /** 打开一个已有会话（需求绑定 / 派发跳转）：先确认它还在，避免选中不存在的 thread 卡在加载态。 */
  const selectThreadById = useCallback(
    async (threadId: string) => {
      if (!projectIdValue) return
      const latestRuns = await loadRuns(projectIdValue)
      if (!latestRuns.some((run) => (run.threadId ?? run.id) === threadId)) {
        toast.warning(t('localAgent.requirements.sessionMissing'))
        return
      }
      setSettingsOpen(false)
      setSelectedThreadId(threadId)
      setPrompt('')
      setStartError(null)
      setNotice(null)
      clearEcho()
    },
    [projectIdValue, loadRuns, t, clearEcho],
  )

  // 需求详情 / 派发结果带 threadId 跳过来时，选中对应会话并把路由状态清掉（只消费一次）。
  useEffect(() => {
    if (!focusThreadId || !projectIdValue) return
    const key = `${projectIdValue}:${focusThreadId}`
    if (handledFocusThreadRef.current === key) return
    handledFocusThreadRef.current = key
    void selectThreadById(focusThreadId).finally(() => {
      navigate(location.pathname, { replace: true, state: null })
    })
  }, [focusThreadId, projectIdValue, selectThreadById, navigate, location.pathname])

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

  /** 粘贴/拖入图片：渲染层先压缩，超过上限的部分丢弃并提示。 */
  const handleAttachFiles = useCallback(
    async (files: File[]) => {
      const room = MAX_AGENT_IMAGES - attachments.length
      if (room <= 0) {
        setStartError(t('localAgent.imageLimit', { count: String(MAX_AGENT_IMAGES) }))
        return
      }
      const compressed = await Promise.all(files.slice(0, room).map((file) => compressImageForAgent(file)))
      const accepted = compressed.filter((item): item is LocalAgentImageAttachment => Boolean(item))
      if (accepted.length === 0) {
        setStartError(t('localAgent.imageUnsupported'))
        return
      }
      setStartError(null)
      setAttachments((previous) => [...previous, ...accepted].slice(0, MAX_AGENT_IMAGES))
    },
    [attachments.length, t],
  )

  const handleApprovalPolicyChange = useCallback(
    (policy: AgentApprovalPreset) => {
      if (policy === config.commandPolicy) return
      void saveConfig({ ...config, commandPolicy: policy })
    },
    [config, saveConfig],
  )

  // 切换会话/项目时不把上一条消息的图片带进新对话。
  useEffect(() => {
    setAttachments([])
  }, [projectIdValue, selectedThreadId])

  const handleStop = useCallback(async () => {
    if (!projectIdValue) return
    await cancelRun(projectIdValue)
  }, [projectIdValue, cancelRun])

  /** 队列项「立即发送」：注入当前 run 的下一步；不接受（已收尾）时保留在队列里等自动发送。 */
  const handleQueuedSendNow = useCallback(
    async (id: string) => {
      if (!projectIdValue || !pendingKey || !latestTurn || !active) return
      const item = queuedMessages.find((message) => message.id === id)
      if (!item || item.attachments?.length || item.sending) return
      setStartError(null)
      // 先标记发送中：消息留在队列里显示 loading，直到它真正出现在对话流。
      updateQueuedMessage(pendingKey, id, { sending: true, sendingAt: Date.now(), error: undefined })
      const result = await steerRun(projectIdValue, latestTurn.summary.id, item.prompt)
      if (!result.accepted) {
        updateQueuedMessage(pendingKey, id, { sending: false, sendingAt: undefined, error: t('localAgent.sendQueue.injectFailed') })
      }
    },
    [projectIdValue, pendingKey, latestTurn, active, queuedMessages, steerRun, updateQueuedMessage, t],
  )

  // 「立即发送」的落地确认：等 worker 把用户消息真正写进本轮对话后再移出队列；
  // run 结束仍未消费则恢复为普通排队项，交给自动派发。
  useEffect(() => {
    if (!pendingKey) return
    const sendingItems = queuedMessages.filter((item) => item.sending)
    if (sendingItems.length === 0) return
    const messages = activeTurns.flatMap((turn) => turn.messages)
    for (const item of sendingItems) {
      const delivered = messages.some((message) => message.role === 'user' && message.interjection === true && message.at >= (item.sendingAt ?? 0) && message.content.trim() === item.prompt.trim())
      if (delivered) removeQueuedMessage(pendingKey, item.id)
      else if (!active) updateQueuedMessage(pendingKey, item.id, { sending: false, sendingAt: undefined })
    }
  }, [activeTurns, queuedMessages, active, pendingKey, removeQueuedMessage, updateQueuedMessage])

  const handleApprovalDecision = useCallback(
    async (approved: boolean, remember?: boolean, answers?: string[][]) => {
      if (!approval) return
      await respondApproval(approval.id, approved, remember, answers)
    },
    [approval, respondApproval],
  )

  const handleCompressContext = useCallback(async () => {
    if (!projectIdValue || !selectedThreadId || compressingContext) return
    setCompressingContext(true)
    const result = await compressContext(projectIdValue, selectedThreadId)
    setCompressingContext(false)
    if (!result.ok) {
      const compressNotice = resolveLocalAgentCompressNotice(result, t)
      toast[compressNotice.kind](compressNotice.title, { description: compressNotice.description, durationMs: 5_000 })
    }
  }, [projectIdValue, selectedThreadId, compressingContext, compressContext, t])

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

  // 对话区域右键：打开本项目的右键卡片（输入框/侧栏不受影响）。
  const handleConversationContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!project || event.defaultPrevented) return
      event.preventDefault()
      setConversationMenu({ x: event.clientX, y: event.clientY })
    },
    [project],
  )

  const composerElement = (
    <AgentComposer
      projectName={projectName}
      value={prompt}
      onChange={setPrompt}
      attachments={attachments}
      onAttachFiles={(files) => {
        void handleAttachFiles(files)
      }}
      onRemoveAttachment={(id) => setAttachments((previous) => previous.filter((item) => item.id !== id))}
      approvalPolicy={config.commandPolicy}
      onApprovalPolicyChange={handleApprovalPolicyChange}
      onSend={() => {
        void handleSend()
      }}
      onStop={() => {
        void handleStop()
      }}
      modelId={modelId}
      modelOptions={modelOptions}
      onModelChange={setModelId}
      onManageModels={() => setSettingsOpen(true)}
      onOpenCapabilities={() => setCapabilitiesOpen(true)}
      active={active}
      queuedMessages={queuedMessages}
      sendWhileRunning={config.sendWhileRunning}
      onQueuedSendNow={(id) => {
        void handleQueuedSendNow(id)
      }}
      onQueuedRemove={(id) => {
        if (pendingKey) removeQueuedMessage(pendingKey, id)
      }}
      onQueuedRetry={(id) => {
        if (pendingKey) updateQueuedMessage(pendingKey, id, { error: undefined })
      }}
      onQueuedEdit={(id, next) => {
        if (pendingKey) updateQueuedMessage(pendingKey, id, { prompt: next })
      }}
      onQueuedMove={(fromId, toId) => {
        if (pendingKey) moveQueuedMessage(pendingKey, fromId, toId)
      }}
      busy={starting}
      error={startError}
      disabled={otherThreadRunning}
      disabledHint={otherThreadRunning ? t('localAgent.projectBusy') : undefined}
      contextTokens={contextTokens}
      contextBreakdown={contextBreakdown}
      onCompressContext={handleCompressContext}
      compressingContext={compressingContext}
      canCompressContext={Boolean(latestTurn && !active)}
      contextBudget={contextBudget}
      sentMessages={latestTurn?.summary.sentMessages}
      totalMessages={latestTurn?.summary.totalMessages}
      runningStep={runningStep}
      autoFocus={!selectedThreadId}
    />
  )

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
      <div className="relative flex min-h-0 flex-1">
        <AgentWorkspaceSidebarFrame
          pane="agent"
          side="left"
          defaultWidth={300}
          minWidth={230}
          maxWidth={420}
          collapsedItems={() => (
            <>
              <SidebarRailItem label={t('localAgent.newChat')} onClick={handleNewChat}>
                <SquarePen className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
              <SidebarRailItem label={t('localAgent.settingsLabel')} onClick={() => setSettingsOpen(true)}>
                <Settings className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
            </>
          )}
        >
          <AgentsWorkspaceSidebar mode="project" threads={threads} selectedThreadId={selectedThreadId} onNewChat={handleNewChat} onOpenThread={handleSelectThread} onOpenSettings={() => setSettingsOpen(true)} />
        </AgentWorkspaceSidebarFrame>

        <main className="flex min-w-0 flex-1 flex-col">
          {settingsOpen ? (
            <AgentSettingsPane onBack={() => setSettingsOpen(false)} />
          ) : selectedThreadId && mergedDetail && latestTurn ? (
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
                onOpenContext={() => setContextOpen(true)}
                onOpenStats={() => setStatsOpen(true)}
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
              <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
                <AgentConversation detail={displayDetail} projectPath={project?.path ?? ''} approvalPending={Boolean(approval)} pendingReply={Boolean(echoMessage)} pendingMessageId={echoMessage?.id ?? null} />
              </div>
              <div className="px-6 pb-6 pt-3">
                {approval && approval.kind !== 'question' ? (
                  <div className="mx-auto w-full max-w-[960px] pb-2">
                    <ApprovalCard
                      request={approval}
                      onDecision={(approved, remember) => {
                        void handleApprovalDecision(approved, remember)
                      }}
                    />
                  </div>
                ) : null}
                {approval?.kind === 'question' ? <AgentQuestionPanel key={approval.id} request={approval} onDecision={handleApprovalDecision} /> : null}
                <AgentQueueRail projectId={projectIdValue} onSelectThread={(threadId) => void selectThreadById(threadId)} />
                <AgentPlanBar plan={planSource?.plan ?? null} active={planSource ? isLocalAgentRunActive(planSource.status) : false} />
                {composerElement}
              </div>
            </>
          ) : pendingDetail ? (
            <>
              <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
                <AgentConversation detail={pendingDetail} projectPath={project?.path ?? ''} approvalPending={false} pendingReply pendingMessageId={pendingDetail.messages[0]?.id ?? null} />
              </div>
              <div className="px-6 pb-6 pt-3">{composerElement}</div>
            </>
          ) : selectedThreadId ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
          ) : (
            <>
              <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
                <AgentEmptyHero projectName={projectName} />
              </div>
              <div className="px-6 pb-6">{composerElement}</div>
            </>
          )}
        </main>

        {projectId ? (
          <AgentWorkspaceSidebarFrame pane="agent-requirements" side="right" defaultWidth={320} minWidth={260} maxWidth={520} minRestWidth={760} collapsedItems={(expand) => renderAgentRequirementRailItems(openRequirementItems, expand)}>
            <AgentRequirementRail
              projectId={projectId}
              projectPath={project?.path ?? ''}
              selectedThreadId={selectedThreadId}
              modelId={modelId}
              dispatchBlockedHint={requirementsDispatchBlockedHint}
              onOpenThread={(threadId, targetProjectId) => {
                if (targetProjectId && targetProjectId !== projectId) {
                  navigate(`/project/${targetProjectId}/agent`, { state: { focusThreadId: threadId } })
                  return
                }
                void selectThreadById(threadId)
              }}
              onOpenPage={handleOpenRequirementsPage}
            />
          </AgentWorkspaceSidebarFrame>
        ) : null}
      </div>

      <AgentCapabilitiesDialog open={capabilitiesOpen} onClose={() => setCapabilitiesOpen(false)} />
      <AgentJournalDialog open={journalOpen} onClose={() => setJournalOpen(false)} entries={mergedDetail?.journal ?? []} />
      <AgentContextDialog open={contextOpen} onClose={() => setContextOpen(false)} summary={mergedDetail?.summary ?? null} />
      <AgentRunStatsDialog open={statsOpen} onClose={() => setStatsOpen(false)} detail={mergedDetail} turns={activeTurns} />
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
        confirmVariant="destructive"
        riskText={t('localAgent.undoConfirmRisk')}
        ackLabel={t('localAgent.undoConfirmAck')}
        ackToken={latestTurn?.summary.id.slice(0, 8)}
        busy={undoBusy}
      />
      {project && conversationMenu ? <SessionProjectContextMenu project={project} activePane="agent" position={conversationMenu} onClose={() => setConversationMenu(null)} /> : null}
    </ProjectPageShell>
  )
}
