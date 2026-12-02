import { RefreshCw, Search, Settings, Sparkles, SquarePen, X } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { shallow } from 'zustand/shallow'
import { resolveLocalAgentContextBudget } from '../../../shared/localAgent/contextBudget'
import type { LocalAgentImageAttachment, LocalAgentMessage, LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { AppRouteHeader } from '../../components/AppRouteHeader'
import { ApprovalCard } from '../../components/approval/ApprovalCard'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { Input } from '../../components/ui/input'
import type { SelectOption } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { agentComposerDraftKey, useAgentComposerDraft } from '../../hooks/useAgentDraft'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { useI18n } from '../../i18n'
import { AGENT_DEMO_QUEUE_KEY, DEMO_QUEUE_PROJECT_ID, DEMO_THREAD_ID, isDemoApproval } from '../../lib/agentDemo'
import { resolveLocalAgentCompressNotice } from '../../lib/localAgentCompressError'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'
import { localAgentPendingKey, localAgentThreadKey } from '../../stores/appStore.localAgentSlice'
import type { LocalAgentQueuedMessage } from '../../stores/appStore.types'
import type { AgentApprovalPreset } from '../agent/AgentApprovalMode'
import { AgentCapabilitiesDialog } from '../agent/AgentCapabilitiesDialog'
import { AgentChangesDialog } from '../agent/AgentChangesDialog'
import { AgentComposer } from '../agent/AgentComposer'
import { AgentContextDialog } from '../agent/AgentContextDialog'
import { AgentConversation } from '../agent/AgentConversation'
import { AgentEmptyHero } from '../agent/AgentEmptyHero'
import { AgentJournalDialog } from '../agent/AgentJournalDialog'
import { AgentPlanBar } from '../agent/AgentPlanBar'
import { AgentQuestionPanel } from '../agent/AgentQuestionPanel'
import { AgentRequirementRail, renderAgentRequirementRailItems } from '../agent/AgentRequirementRail'
import { AgentRunHeader } from '../agent/AgentRunHeader'
import { AgentRunStatsDialog } from '../agent/AgentRunStatsDialog'
import { AgentSettingsPane } from '../agent/AgentSettingsPane'
import { AgentStatusPill } from '../agent/AgentStatusPill'
import { AgentWorkspaceSidebarFrame } from '../agent/AgentWorkspaceSidebarFrame'
import { appendEchoMessage, buildPendingEchoDetail, groupLocalAgentThreads, isLocalAgentRunActive, latestLocalAgentPlan } from '../agent/agent.ui'
import { compressImageForAgent, MAX_AGENT_IMAGES } from '../agent/agentImage'
import { useAgentMessageSend } from '../agent/useAgentMessageSend'
import { useAgentRequirements } from '../agent/useAgentRequirements'
import { isOpenRequirementStatus } from '../requirements/requirementPage.utils'
import { SessionProjectContextMenu } from '../sessions/SessionProjectContextMenu'
import { AgentsWorkspaceSidebar } from './AgentsWorkspaceSidebar'

const AGENTS_PROJECT_STORAGE_KEY = 'app:agents-current-project-id'
const EMPTY_REQUIREMENT_SUMMARIES: RequirementSummary[] = []
const EMPTY_QUEUED_MESSAGES: LocalAgentQueuedMessage[] = []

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
  const saveConfig = useAppStore((s) => s.saveLocalAgentConfig)
  const threadTurns = useAppStore((s) => s.localAgentThreadTurns, shallow)
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const approvalRequests = useAppStore((s) => s.approvalRequests)
  const approvalsLoaded = useAppStore((s) => s.approvalsLoaded)
  const loadRuns = useAppStore((s) => s.loadLocalAgentRuns)
  const loadConfig = useAppStore((s) => s.loadLocalAgentConfig)
  const loadWorkspaceConfig = useAppStore((s) => s.loadConfig)
  const loadThread = useAppStore((s) => s.loadLocalAgentThread)
  const cancelRun = useAppStore((s) => s.cancelLocalAgentRun)
  const steerRun = useAppStore((s) => s.steerLocalAgentRun)
  const pendingMessages = useAppStore((s) => s.localAgentPendingMessages)
  const enqueueMessage = useAppStore((s) => s.enqueueLocalAgentMessage)

  const removeQueuedMessage = useAppStore((s) => s.removeLocalAgentQueuedMessage)
  const updateQueuedMessage = useAppStore((s) => s.updateLocalAgentQueuedMessage)
  const moveQueuedMessage = useAppStore((s) => s.moveLocalAgentQueuedMessage)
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
  const composerDraftKey = agentComposerDraftKey(currentProjectId ?? activeThread?.projectId ?? '', activeThread?.threadId)
  const [prompt, setPrompt] = useAgentComposerDraft(composerDraftKey)
  const [startError, setStartError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false)
  const [journalOpen, setJournalOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const [undoOpen, setUndoOpen] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)
  const [compressingContext, setCompressingContext] = useState(false)
  const [conversationMenu, setConversationMenu] = useState<{ x: number; y: number } | null>(null)
  const [attachments, setAttachments] = useState<LocalAgentImageAttachment[]>([])
  const searchRef = useRef<HTMLInputElement | null>(null)
  const focusSearchFrameRef = useRef<number | null>(null)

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
  const queueThreadId = activeThread?.threadId ?? latestTurn?.summary.threadId ?? null
  const queueProjectId = activeThread?.projectId ?? null
  const pendingKey = queueProjectId && queueThreadId ? localAgentPendingKey(queueProjectId, queueThreadId) : null
  const queuedMessages = pendingKey ? (pendingMessages[pendingKey] ?? EMPTY_QUEUED_MESSAGES) : EMPTY_QUEUED_MESSAGES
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
  // 与项目内会话页一致：计划跨 run 持续显示，直到新 run 发布新计划。
  const planSource = useMemo(() => {
    for (let index = activeTurns.length - 1; index >= 0; index -= 1) {
      const plan = latestLocalAgentPlan(activeTurns[index].messages)
      if (plan) return { plan, status: activeTurns[index].summary.status }
    }
    return null
  }, [activeTurns])
  const onRunStarted = useCallback(
    (started: { projectId: string; threadId: string }) => {
      setActiveThread({ projectId: started.projectId, threadId: started.threadId })
      void loadRuns()
    },
    [loadRuns],
  )
  const { starting, echoMessage, handleSend, clearEcho } = useAgentMessageSend({
    projectId: chatProjectId ?? '',
    threadId: activeThread?.threadId ?? null,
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
  const pendingDetail = buildPendingEchoDetail(echoMessage, { projectId: chatProjectId ?? '', projectPath: currentProject?.path ?? '', modelId, modelName: echoModel?.name ?? '', model: echoModel?.model ?? '' })
  const approval = latestTurn ? (approvalRequests.find((request) => request.context?.runId === latestTurn.summary.id) ?? (approvalsLoaded ? null : (latestTurn.summary.pendingApproval ?? null))) : null
  const otherThreadRunning = useMemo(() => allThreads.some((thread) => thread.projectId === chatProjectId && thread.id !== activeThread?.threadId && isLocalAgentRunActive(thread.status)), [allThreads, chatProjectId, activeThread])
  const activeProject = activeThreadSummary ? (projectById.get(activeThreadSummary.projectId) ?? null) : null
  const activeProjectName = activeProject ? projectDisplayName(activeProject) : (activeThreadSummary?.projectPath ?? (currentProject ? projectDisplayName(currentProject) : ''))
  const contextProject = chatProjectId ? (projectById.get(chatProjectId) ?? null) : null
  // 对话区域右键：打开当前会话所属项目的右键卡片（输入框/侧栏不受影响）。
  const handleConversationContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!contextProject || event.defaultPrevented) return
      event.preventDefault()
      setConversationMenu({ x: event.clientX, y: event.clientY })
    },
    [contextProject],
  )
  const contextBudget = resolveLocalAgentContextBudget(config.models.find((model) => model.id === modelId)?.contextWindow).usableTokens
  const contextTokens = activeThreadSummary?.contextTokens ?? latestTurn?.summary.contextTokens ?? null
  const contextBreakdown = latestTurn?.summary.contextBreakdown ?? null
  const runningStep = active ? (latestTurn?.summary.step ?? null) : null
  // 右 rail 跟随当前对话/选中项目的需求；全局页与项目页共用同一条数据链。
  const railProjectId = chatProjectId
  const railProject = railProjectId ? (projectById.get(railProjectId) ?? null) : null
  useAgentRequirements(railProjectId)
  const railRequirementSummaries = useAppStore((s) => (railProjectId ? (s.requirementSummariesByProjectId[railProjectId] ?? EMPTY_REQUIREMENT_SUMMARIES) : EMPTY_REQUIREMENT_SUMMARIES))
  const openRailRequirementItems = useMemo(() => railRequirementSummaries.filter((item) => isOpenRequirementStatus(item.status)), [railRequirementSummaries])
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
      clearEcho()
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
  }, [demoDetail, currentProjectId, currentProject, clearThread, clearEcho, t, startAgentDemo])

  const demoApproval = demoDetail ? (approvalRequests.find((request) => isDemoApproval(request) && request.context?.runId === demoDetail.summary.id) ?? null) : null
  const demoQueuedMessages = pendingMessages[AGENT_DEMO_QUEUE_KEY] ?? EMPTY_QUEUED_MESSAGES
  const handleDemoSend = useCallback(() => {
    const text = prompt.trim()
    if (!text && attachments.length === 0) return
    enqueueMessage({
      id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      projectId: DEMO_QUEUE_PROJECT_ID,
      threadId: DEMO_THREAD_ID,
      modelId: 'demo',
      prompt: text,
      ...(attachments.length ? { attachments } : {}),
      createdAt: Date.now(),
      demo: true,
    })
    setPrompt('')
    setAttachments([])
  }, [prompt, attachments, enqueueMessage, setPrompt, setAttachments])

  const handleDemoApprovalDecision = useCallback(
    async (approved: boolean, remember?: boolean, answers?: string[][]) => {
      if (!demoApproval) return
      await respondApproval(demoApproval.id, approved, remember, answers)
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
    clearEcho()
  }, [exitDemo, clearEcho])

  const handleSelectProject = useCallback(
    (projectId: string) => {
      setSettingsOpen(false)
      exitDemo()
      setCurrentProjectId(projectId)
      setActiveThread(null)
      setPrompt('')
      setStartError(null)
      setNotice(null)
      clearEcho()
    },
    [exitDemo, clearEcho],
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
      clearEcho()
      const enabled = config.models.filter((model) => model.enabled !== false)
      if (enabled.some((model) => model.id === thread.modelId)) setModelId(thread.modelId)
    },
    [config.models, exitDemo, clearEcho],
  )

  /** 需求 rail 派发/绑定会话跳转：先确认 thread 还在，再切项目与当前对话。 */
  const handleOpenRailThread = useCallback(
    async (threadId: string, targetProjectId?: string) => {
      const target = targetProjectId || railProjectId
      if (!target) return
      const latestRuns = await loadRuns()
      if (!latestRuns.some((run) => run.projectId === target && (run.threadId ?? run.id) === threadId)) {
        toast.warning(t('localAgent.requirements.sessionMissing'))
        return
      }
      setSettingsOpen(false)
      exitDemo()
      setCurrentProjectId(target)
      setActiveThread({ projectId: target, threadId })
      setPrompt('')
      setStartError(null)
      setNotice(null)
      clearEcho()
    },
    [exitDemo, loadRuns, railProjectId, t, clearEcho],
  )

  /** 全局视图没有项目路由上下文，需求页交还主窗口打开。 */
  const handleOpenRequirementPage = useCallback(
    (requirementId?: string) => {
      if (!railProjectId) return
      const query = requirementId ? `?requirement=${encodeURIComponent(requirementId)}` : ''
      void window.electronAPI.navigateMainWindow(`/project/${railProjectId}/requirements${query}`)
    },
    [railProjectId],
  )

  const handleApprovalPolicyChange = useCallback(
    (policy: AgentApprovalPreset) => {
      if (policy === config.commandPolicy) return
      void saveConfig({ ...config, commandPolicy: policy })
    },
    [config, saveConfig],
  )

  const handleQueuedSendNow = useCallback(
    async (id: string) => {
      if (!chatProjectId || !pendingKey || !latestTurn || !active) return
      const item = queuedMessages.find((message) => message.id === id)
      if (!item || item.attachments?.length || item.sending) return
      setStartError(null)
      updateQueuedMessage(pendingKey, id, { sending: true, sendingAt: Date.now(), error: undefined })
      const result = await steerRun(chatProjectId, latestTurn.summary.id, item.prompt)
      if (!result.accepted) {
        updateQueuedMessage(pendingKey, id, { sending: false, sendingAt: undefined, error: t('localAgent.sendQueue.injectFailed') })
      }
    },
    [chatProjectId, pendingKey, latestTurn, active, queuedMessages, steerRun, updateQueuedMessage, t],
  )

  // 等待消息真正进入对话流后再移出队列；run 结束后仍未消费则恢复排队。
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

  useEffect(() => {
    setAttachments([])
  }, [chatProjectId, activeThread?.threadId])

  const handleStop = useCallback(async () => {
    if (!chatProjectId) return
    await cancelRun(chatProjectId)
  }, [chatProjectId, cancelRun])

  const handleApprovalDecision = useCallback(
    async (approved: boolean, remember?: boolean, answers?: string[][]) => {
      if (!approval) return
      await respondApproval(approval.id, approved, remember, answers)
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

  const composerElement = (
    <AgentComposer
      projectName={activeProjectName}
      value={prompt}
      onChange={setPrompt}
      attachments={attachments}
      onAttachFiles={(files) => {
        void handleAttachFiles(files)
      }}
      onRemoveAttachment={(id) => setAttachments((previous) => previous.filter((item) => item.id !== id))}
      approvalPolicy={config.commandPolicy}
      onApprovalPolicyChange={handleApprovalPolicyChange}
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
      contextBudget={contextBudget}
      sentMessages={latestTurn?.summary.sentMessages}
      totalMessages={latestTurn?.summary.totalMessages}
      runningStep={runningStep}
      autoFocus={!activeThread}
    />
  )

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

      <div className="relative flex min-h-0 flex-1">
        <AgentWorkspaceSidebarFrame
          pane="agents"
          side="left"
          defaultWidth={300}
          minWidth={230}
          maxWidth={420}
          collapsedItems={() => (
            <>
              <SidebarRailItem label={t('localAgent.newChat')} onClick={handleNewChat}>
                <SquarePen className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
              <SidebarRailItem label={t('localAgent.search')} onClick={focusSearch}>
                <Search className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
              <SidebarRailItem label={demoDetail ? t('localAgent.demo.append') : t('localAgent.demo.entry')} onClick={startDemo}>
                <Sparkles className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
              <SidebarRailItem label={t('localAgent.settingsLabel')} onClick={openAgentSettings}>
                <Settings className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
            </>
          )}
        >
          <AgentsWorkspaceSidebar
            mode="global"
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
        </AgentWorkspaceSidebarFrame>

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
              <AgentConversation detail={demoDetail} projectPath={currentProject?.path ?? ''} approvalPending={Boolean(demoApproval)} />
              {demoApproval ? (
                <div className="px-6 pb-2">
                  <ApprovalCard
                    request={demoApproval}
                    onDecision={(approved, remember) => {
                      void handleDemoApprovalDecision(approved, remember)
                    }}
                  />
                </div>
              ) : null}
              <div className="px-6 pb-3">
                <AgentComposer
                  demoMode
                  projectName={t('localAgent.demo.title')}
                  value={prompt}
                  onChange={setPrompt}
                  attachments={attachments}
                  onAttachFiles={(files) => {
                    void handleAttachFiles(files)
                  }}
                  onRemoveAttachment={(id) => setAttachments((previous) => previous.filter((item) => item.id !== id))}
                  queuedMessages={demoQueuedMessages}
                  sendWhileRunning="queue"
                  queueModeText={t('localAgent.demo.queueMode')}
                  placeholderOverride={t('localAgent.demo.queuePlaceholder')}
                  onQueuedRemove={(id) => removeQueuedMessage(AGENT_DEMO_QUEUE_KEY, id)}
                  onQueuedEdit={(id, next) => updateQueuedMessage(AGENT_DEMO_QUEUE_KEY, id, { prompt: next })}
                  onQueuedMove={(fromId, toId) => moveQueuedMessage(AGENT_DEMO_QUEUE_KEY, fromId, toId)}
                  onSend={handleDemoSend}
                  onStop={() => undefined}
                  modelId="demo"
                  modelOptions={[]}
                  onModelChange={() => undefined}
                  onManageModels={() => undefined}
                  onOpenCapabilities={() => undefined}
                  active={false}
                  busy={false}
                  error={null}
                />
              </div>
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
                <AgentConversation detail={displayDetail} projectPath={latestTurn.summary.projectPath} approvalPending={Boolean(approval)} pendingReply={Boolean(echoMessage)} pendingMessageId={echoMessage?.id ?? null} />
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
                <AgentPlanBar plan={planSource?.plan ?? null} active={planSource ? isLocalAgentRunActive(planSource.status) : false} />
                {composerElement}
              </div>
            </>
          ) : pendingDetail ? (
            <>
              <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
                <AgentConversation detail={pendingDetail} projectPath={pendingDetail.summary.projectPath} approvalPending={false} pendingReply pendingMessageId={pendingDetail.messages[0]?.id ?? null} />
              </div>
              <div className="px-6 pb-6 pt-3">{composerElement}</div>
            </>
          ) : activeThread ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
          ) : (
            <>
              <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
                <AgentEmptyHero projectName={currentProject ? projectDisplayName(currentProject) : null} />
              </div>
              <div className="px-6 pb-6">{composerElement}</div>
            </>
          )}
        </main>

        {railProjectId ? (
          <AgentWorkspaceSidebarFrame pane="agent-requirements" side="right" defaultWidth={320} minWidth={260} maxWidth={520} minRestWidth={760} collapsedItems={(expand) => renderAgentRequirementRailItems(openRailRequirementItems, expand)}>
            <AgentRequirementRail
              projectId={railProjectId}
              projectPath={railProject?.path ?? ''}
              selectedThreadId={activeThread?.threadId ?? null}
              modelId={modelId}
              dispatchBlockedHint={requirementsDispatchBlockedHint}
              onOpenThread={(threadId, targetProjectId) => {
                void handleOpenRailThread(threadId, targetProjectId)
              }}
              onOpenPage={handleOpenRequirementPage}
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
      {contextProject && conversationMenu ? (
        <SessionProjectContextMenu
          project={contextProject}
          activePane="agent"
          position={conversationMenu}
          onClose={() => setConversationMenu(null)}
          onOpenPane={(pane) => {
            void window.electronAPI.navigateMainWindow(`/project/${contextProject.id}/${pane}`)
          }}
        />
      ) : null}
    </div>
  )
}
