import { Info, Loader2, RefreshCw, Search, Settings, Sparkles, SquarePen, X } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { isValidCommandRulePattern, type LocalAgentCommandRule, suggestCommandRulePattern } from '../../../shared/localAgent/commandRules'
import { resolveLocalAgentContextBudget } from '../../../shared/localAgent/contextBudget'
import { localAgentPricingCurrencyForLocale } from '../../../shared/localAgent/pricing'
import { isTerminalLocalAgentStatus } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentContextNote, LocalAgentFileAttachment, LocalAgentMessage, LocalAgentRunSummary, LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { localAgentThreadArchiveKey, MAX_AGENT_CONTEXT_NOTES } from '../../../shared/localAgent/types'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { AppRouteHeader } from '../../components/AppRouteHeader'
import { ApprovalCard } from '../../components/approval/ApprovalCard'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { ProjectHeaderActions } from '../../components/ProjectHeaderActions'
import { ProjectPageShell, useProjectHeaderCollapsed } from '../../components/ProjectPageShell'
import type { ProjectPaneTab } from '../../components/ProjectPaneTabs'
import { ProjectRunTasksDialog } from '../../components/run-tasks/ProjectRunTasksDialog'
import { SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { PROJECT_SIDEBAR_RAIL_WIDTH, readProjectSidebarCollapsed } from '../../components/project-sidebar/useProjectSidebar'
import { Input } from '../../components/ui/input'
import type { SelectOption } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { agentComposerDraftKey, useAgentComposerDraft } from '../../hooks/useAgentDraft'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import { useI18n } from '../../i18n'
import { AGENT_DEMO_ENTRY_VISIBLE, AGENT_DEMO_QUEUE_KEY, DEMO_QUEUE_PROJECT_ID, DEMO_THREAD_ID, isDemoApproval } from '../../lib/agentDemo'
import { appendAnnotationsToContextNote, BROWSER_CONTEXT_NOTES_EVENT, browserTabIdFromContextNote, browserUrlFromContextNote, consumePendingContextNotes, readBrowserContextNotes } from '../../lib/browserAnnotationContext'
import { AGENT_RAIL_OPEN_BROWSER_EVENT, openBrowserInAgentRail } from '../../lib/browserPanelEvents'
import { browserPanelTabGroup } from '../../lib/browserPanelModel'
import { resolveLocalAgentCompressNotice } from '../../lib/localAgentCompressError'
import { projectDisplayName } from '../../lib/projectDisplay'
import { preloadProjectPane } from '../../lib/projectPagePreload'
import { useAppStore } from '../../stores/appStore'
import { localAgentPendingKey, localAgentThreadKey } from '../../stores/appStore.localAgentSlice'
import type { LocalAgentQueuedMessage } from '../../stores/appStore.types'
import { AgentsWorkspaceSidebar } from '../agents/AgentsWorkspaceSidebar'
import { isOpenRequirementStatus } from '../requirements/requirementPage.utils'
import { SessionProjectContextMenu, type SessionProjectContextTarget } from '../sessions/SessionProjectContextMenu'
import type { AgentApprovalPreset } from './AgentApprovalMode'
import { AgentBrowserPill } from './AgentBrowserPill'
import { AgentCapabilitiesDialog } from './AgentCapabilitiesDialog'
import { AgentChangesDialog } from './AgentChangesDialog'
import { AgentCommandRulesDialog } from './AgentCommandRulesDialog'
import { AgentComposer } from './AgentComposer'
import { AgentComposerDock } from './AgentComposerDock'
import { AgentContextDialog } from './AgentContextDialog'
import { AgentConversation, type AgentConversationFollowController } from './AgentConversation'
import { AgentEmptyHero } from './AgentEmptyHero'
import { AgentJournalDialog } from './AgentJournalDialog'
import { AgentQuestionPanel } from './AgentQuestionPanel'
import { AgentRightRail, renderAgentRightRailCollapsedItems } from './AgentRightRail'
import { AgentRunHeader } from './AgentRunHeader'
import { AgentRunStatsDialog } from './AgentRunStatsDialog'
import { AgentSendQueue } from './AgentSendQueue'
import { AGENT_QUEUE_INJECT_UNCONFIRMED, isAgentQueueItemPendingDelivery, resolveAgentQueueSteerState } from '../../lib/agentSendQueueState'
import { AgentSettingsPane } from './AgentSettingsPane'
import { AgentStatusPill } from './AgentStatusPill'
import { AgentThreadContextMenu } from './AgentThreadContextMenu'
import type { AgentTurnTimelineItem } from './AgentTurnTimeline'
import type { AgentWorkspaceFilesFocusRequest } from './AgentWorkspaceFilesRail'
import { AgentWorkspaceSidebarFrame } from './AgentWorkspaceSidebarFrame'
import { computeThreadSpend, createLocalAgentPricingResolver, formatSpendEstimate } from './agent.spend'
import { appendEchoMessage, buildPendingEchoDetail, EMPTY_COMMAND_SUGGESTIONS, EMPTY_LOCAL_AGENT_RUNS, groupLocalAgentThreads, isLocalAgentRunActive, latestLocalAgentPlan } from './agent.ui'
import { clearStoredGlobalThread, clearStoredProjectThreadId, readStoredGlobalThread, readStoredProjectThreadId, writeStoredGlobalThread, writeStoredProjectThreadId } from './agentActiveThreadStorage'
import { useAgentRightRailTab } from './agentRailTab'
import { selectThreadBrowserTabs, useAgentBrowserStatus } from './useAgentBrowserStatus'
import { useAgentComposerAttachments } from './useAgentComposerAttachments'
import { useAgentMessageSend } from './useAgentMessageSend'
import { useAgentRequirements } from './useAgentRequirements'

export type AgentWorkspaceMode = 'project' | 'global'

type AgentWorkspacePageProps = {
  /** project = 项目内 Agent 页（项目由路由固定）；global = 跨项目 Agents 工作区。 */
  mode: AgentWorkspaceMode
  /** 仅 project 模式：路由里的项目 id。 */
  projectId?: string
}

type ActiveThread = { projectId: string; threadId: string }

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

/**
 * Agent 工作区唯一实现：项目页与全局 Agents 页共用。
 * 两处入口只传 mode（项目来源），其余状态、effect、handler 与主体 UI 全部在这里维护。
 */
export function AgentWorkspacePage({ mode, projectId }: AgentWorkspacePageProps) {
  const { t, locale } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const isGlobal = mode === 'global'
  const fixedProjectId = isGlobal ? '' : (projectId ?? '')
  const goBack = useBackToPreviousRoute(isGlobal ? '/' : fixedProjectId ? `/project/${fixedProjectId}/code` : '/')
  const [projectHeaderCollapsed, setProjectHeaderCollapsed] = useProjectHeaderCollapsed()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const openAgentSettings = useCallback(() => setSettingsOpen(true), [])

  const projects = useAppStore((s) => s.projects, shallow)
  const perProjectRuns = useAppStore((s) => (fixedProjectId ? (s.localAgentRunsByProjectId[fixedProjectId] ?? EMPTY_LOCAL_AGENT_RUNS) : EMPTY_LOCAL_AGENT_RUNS))
  const allProjectRuns = useAppStore((s) => (isGlobal ? s.localAgentRuns : EMPTY_LOCAL_AGENT_RUNS))
  const config = useAppStore((s) => s.localAgentConfig)
  const saveConfig = useAppStore((s) => s.saveLocalAgentConfig)
  const threadTurns = useAppStore((s) => s.localAgentThreadTurns, shallow)
  const threadKey = useAppStore((s) => s.localAgentThreadKey)
  const approvalRequests = useAppStore((s) => s.approvalRequests)
  const approvalsLoaded = useAppStore((s) => s.approvalsLoaded)
  const pendingOpenThread = useAppStore((s) => s.pendingAgentOpenThread)
  const consumeAgentOpenThread = useAppStore((s) => s.consumeAgentOpenThread)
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
  const addCommandRules = useAppStore((s) => s.addLocalAgentCommandRules)
  const commandRuleSuggestions = useAppStore((s) => s.localAgentCommandSuggestions, shallow)
  const dismissCommandRuleSuggestions = useAppStore((s) => s.dismissLocalAgentCommandSuggestions)
  const compressContext = useAppStore((s) => s.compressLocalAgentContext)
  const compressProgress = useAppStore((s) => s.localAgentCompressProgress)
  const undoRun = useAppStore((s) => s.undoLocalAgentRun)
  const renameThread = useAppStore((s) => s.renameLocalAgentThread)
  const archivedThreads = useAppStore((s) => s.localAgentArchivedThreads, shallow)
  const archivedLoaded = useAppStore((s) => s.localAgentArchivedLoaded)
  const loadArchivedThreads = useAppStore((s) => s.loadLocalAgentArchivedThreads)
  const setThreadArchived = useAppStore((s) => s.setLocalAgentThreadArchived)
  const deleteThread = useAppStore((s) => s.deleteLocalAgentThread)
  const deleteRun = useAppStore((s) => s.deleteLocalAgentRun)
  const toggleProjectPin = useAppStore((s) => s.togglePin)
  const clearThread = useAppStore((s) => s.clearLocalAgentThread)
  const shellPoolSlots = useAppStore((s) => s.shellPoolSlots)
  // 演示会话放在 store：切换路由/页面卸载时继续跑，审批和系统通知照常触发。
  const demoDetail = useAppStore((s) => s.agentDemoDetail)
  const startAgentDemo = useAppStore((s) => s.startAgentDemo)
  const exitAgentDemo = useAppStore((s) => s.exitAgentDemo)

  const [query, setQuery] = useState('')
  const [cardOpen, setCardOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(() => (isGlobal ? readStoredProjectId() : null))
  const [activeThread, setActiveThread] = useState<ActiveThread | null>(null)
  // 「上次打开的会话」记忆：列表拉完再恢复一次；hydrated 之后才落盘，避免初始 null 把记录清掉。
  const [runsLoaded, setRunsLoaded] = useState(false)
  const [threadMemoryHydrated, setThreadMemoryHydrated] = useState(false)
  // 进页时是否有可恢复的会话：有才先给加载占位，避免先闪一下新建态再跳进对话；无则直接新建态。
  const hasStoredThreadOnEntry = useMemo(() => {
    if (isGlobal) return readStoredGlobalThread() !== null
    return fixedProjectId ? readStoredProjectThreadId(fixedProjectId) !== null : false
  }, [isGlobal, fixedProjectId])
  const [frozenSettingsChanged, setFrozenSettingsChanged] = useState(false)
  useEffect(() => {
    if (!activeThread) {
      setFrozenSettingsChanged(false)
      return
    }
    let cancelled = false
    void window.electronAPI
      .getLocalAgentThreadPromptStatus(activeThread.projectId, activeThread.threadId)
      .then((status) => {
        if (!cancelled) setFrozenSettingsChanged(status.changed)
      })
      .catch(() => {
        if (!cancelled) setFrozenSettingsChanged(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeThread, config.browser.enabled, config.maxSubagentDepth])
  const [modelId, setModelId] = useState('')
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false)
  const [journalOpen, setJournalOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)
  const [undoOpen, setUndoOpen] = useState(false)
  const [railTab, setRailTab] = useAgentRightRailTab()
  const [undoBusy, setUndoBusy] = useState(false)
  const [compressingContext, setCompressingContext] = useState(false)
  // 项目右键卡片：对话区域取当前会话所属项目，独立工作区侧栏取被右键的那一行。
  const [projectMenu, setProjectMenu] = useState<{ project: SessionProjectContextTarget; position: { x: number; y: number } } | null>(null)
  // 右键卡片里再右键「启动/停止项目」打开的任务管理弹窗：卡片右键后立刻关闭卸载，弹窗按项目 id 留在页面层。
  const [runTasksProjectId, setRunTasksProjectId] = useState<string | null>(null)
  const closeRunTasksDialog = useCallback(() => setRunTasksProjectId(null), [])
  // 会话行右键菜单：归档/恢复 + 删除，卡片跟着被右键的会话走。
  const [threadMenu, setThreadMenu] = useState<{ thread: LocalAgentThreadSummary; position: { x: number; y: number } } | null>(null)
  // 删除确认：会话删除与单轮删除共用一张弹窗，确认后才真正落盘。
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'thread'; thread: LocalAgentThreadSummary } | { kind: 'run'; summary: LocalAgentRunSummary } | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  // 输入框附件点击 → 右 rail 聚焦（文件预览 / 文件夹树内高亮），折叠时同时展开 rail。
  const [filesFocusRequest, setFilesFocusRequest] = useState<AgentWorkspaceFilesFocusRequest | null>(null)
  const [railExpandToken, setRailExpandToken] = useState(0)
  const [railCollapseToken, setRailCollapseToken] = useState(0)
  const [railCollapsed, setRailCollapsed] = useState(false)
  // 左栏折叠后折叠轨仍占 72px 列：只用它让对话区的标题行伸进轨上，正文布局保持原样。
  const [leftRailCollapsed, setLeftRailCollapsed] = useState(() => readProjectSidebarCollapsed(isGlobal ? 'agents' : 'agent'))
  const headerExtendLeftStyle = leftRailCollapsed ? { marginLeft: -PROJECT_SIDEBAR_RAIL_WIDTH } : undefined
  const [composerFocusToken, setComposerFocusToken] = useState(0)
  // 输入框顶部右侧的复制入口：复制当前会话的落盘目录，供排查时直接定位。
  const [storagePath, setStoragePath] = useState<string | null>(null)
  const filesFocusSeqRef = useRef(0)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const focusSearchFrameRef = useRef<number | null>(null)
  const handledFocusThreadRef = useRef<string | null>(null)

  // 工具卡超时提示「查看 Shell」：切到右栏 Shell 并确保 rail 展开。
  useEffect(() => {
    const openShellRail = () => {
      setRailTab('shell')
      setRailExpandToken((token) => token + 1)
    }
    window.addEventListener('app:open-agent-shell-rail', openShellRail)
    return () => window.removeEventListener('app:open-agent-shell-rail', openShellRail)
  }, [setRailTab])

  const chatProjectId = activeThread?.projectId ?? (isGlobal ? currentProjectId : fixedProjectId) ?? ''
  const setRailDockAvailable = useAppStore((s) => s.setBrowserPanelRailDockAvailable)

  // 声明右栏可作为 Ctrl+B 面板的固定落点：槽位在 AgentBrowserRail 挂载时才存在，
  // 这里提前让面板头部按钮可用，点击后由页面切到浏览器 tab 再把槽位带出来。
  useEffect(() => {
    setRailDockAvailable(Boolean(chatProjectId))
    return () => setRailDockAvailable(false)
  }, [chatProjectId, setRailDockAvailable])

  // 进入 Agent 页时浏览器原本是打开状态：直接落到右栏浏览器 tab（本页没有悬浮形态）。
  const browserPanelVisible = useAppStore((s) => s.browserPanelVisible)
  useEffect(() => {
    if (!browserPanelVisible) return
    setRailTab('browser')
    setRailExpandToken((token) => token + 1)
  }, [browserPanelVisible, setRailTab])

  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects])
  const projectShellSlots = useMemo(() => Object.values(shellPoolSlots).filter((slot) => slot.projectId === chatProjectId && slot.status !== 'dead'), [chatProjectId, shellPoolSlots])
  const chatProject = chatProjectId ? (projectById.get(chatProjectId) ?? null) : null
  const composerDraftKey = agentComposerDraftKey(chatProjectId, activeThread?.threadId)
  const [prompt, setPrompt] = useAgentComposerDraft(composerDraftKey)
  const { attachments, setAttachments, fileAttachments, setFileAttachments, composerAttachmentProps } = useAgentComposerAttachments({
    draftKey: composerDraftKey,
    projectPath: chatProject?.path ?? null,
  })
  /**
   * 浏览器上下文（网页标注 / 拖进输入框的标签页）：只随当前草稿活，不进 localStorage。
   * 发送后由 useAgentMessageSend 清空；切换会话时 resetComposerState 一并清。
   */
  const [contextNotes, setContextNotes] = useState<LocalAgentContextNote[]>([])
  // 对话是否吸附在底部（null = 当前没有对话，不显示吸底锁）：由 AgentConversation 滚动时上报。
  const [conversationPinnedToBottom, setConversationPinnedToBottom] = useState<boolean | null>(null)
  // 吸底锁的反向控制：点锁后交给对话自己解除或重新贴底，状态再通过上报回流到 header。
  const conversationFollowRef = useRef<AgentConversationFollowController | null>(null)
  /** 对话主区：右 rail 拖宽时用它量出「对话 + rail」的实际可用空间，保证对话保留最小宽度。 */
  const conversationPaneRef = useRef<HTMLElement | null>(null)
  const toggleConversationPinnedToBottom = () => {
    conversationFollowRef.current?.setPinnedToBottom(conversationPinnedToBottom !== true)
  }

  const runs = isGlobal ? allProjectRuns : perProjectRuns
  // 归档索引按 `projectId + threadId` 映射：会话摘要带上 archivedAt 后，页面只过滤一次就能同时作用于
  // 最近对话、项目展开列表与搜索结果。
  const archivedAtByKey = useMemo(() => new Map(archivedThreads.map((item) => [localAgentThreadArchiveKey(item.projectId, item.threadId), item.archivedAt])), [archivedThreads])
  const threads = useMemo(() => groupLocalAgentThreads(runs, archivedAtByKey), [runs, archivedAtByKey])
  const visibleThreads = useMemo(() => threads.filter((thread) => !thread.archivedAt), [threads])
  const filteredThreads = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return visibleThreads
    return visibleThreads.filter((thread) => {
      const project = projectById.get(thread.projectId)
      return `${thread.title} ${thread.modelName} ${thread.model} ${project ? projectDisplayName(project) : ''} ${thread.projectPath}`.toLowerCase().includes(keyword)
    })
  }, [visibleThreads, query, projectById])

  const activeThreadSummary = activeThread ? (threads.find((thread) => thread.id === activeThread.threadId && thread.projectId === activeThread.projectId) ?? null) : null
  const expectedKey = activeThread ? localAgentThreadKey(activeThread.projectId, activeThread.threadId) : null
  const activeTurns = expectedKey && threadKey === expectedKey ? threadTurns : []
  const latestTurn = activeTurns[activeTurns.length - 1] ?? null
  const latestRunId = latestTurn?.summary.id ?? null
  const activeProjectIdForStorage = activeThread?.projectId ?? null
  const activeThreadIdForStorage = activeThread?.threadId ?? null
  useEffect(() => {
    if (!activeProjectIdForStorage || !latestRunId) {
      setStoragePath(null)
      return
    }
    let cancelled = false
    void window.electronAPI
      .getLocalAgentStoragePaths(activeProjectIdForStorage, activeThreadIdForStorage)
      .then((paths) => {
        if (!cancelled) setStoragePath(paths.threadDir ?? paths.runDir)
      })
      .catch(() => {
        if (!cancelled) setStoragePath(null)
      })
    return () => {
      cancelled = true
    }
  }, [activeProjectIdForStorage, activeThreadIdForStorage, latestRunId])
  const pendingKey = activeThread ? localAgentPendingKey(activeThread.projectId, activeThread.threadId) : null
  const queuedMessages = pendingKey ? (pendingMessages[pendingKey] ?? EMPTY_QUEUED_MESSAGES) : EMPTY_QUEUED_MESSAGES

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
  // 线程内最后一次发布过的计划一直可见，直到某个 run 发布了新计划；归属 run 决定是否还在转圈。
  const planSource = useMemo(() => {
    for (let index = activeTurns.length - 1; index >= 0; index -= 1) {
      const plan = latestLocalAgentPlan(activeTurns[index].messages)
      if (plan) return { plan, status: activeTurns[index].summary.status }
    }
    return null
  }, [activeTurns])
  // 对话右缘时间线：每轮一条，带用户诉求、助手摘要与该轮改动文件。
  const timelineTurns = useMemo<AgentTurnTimelineItem[]>(
    () =>
      activeTurns.map((turn) => {
        const userMessage = turn.messages.find((message) => message.role === 'user')
        const assistantMessage = [...turn.messages].reverse().find((message) => message.role === 'assistant' && message.content.trim())
        return {
          id: turn.summary.id,
          anchorMessageId: userMessage?.id ?? turn.messages[0]?.id ?? turn.summary.id,
          title: (userMessage?.content ?? '').trim() || turn.summary.title,
          excerpt: (assistantMessage?.content ?? '').trim(),
          changes: turn.changes.map((change) => ({
            path: change.path,
            added: change.added,
            removed: change.removed,
            kind: change.kind,
            ...(change.scope === 'absolute' ? { scope: 'absolute' as const } : {}),
          })),
          status: turn.summary.status,
          durationMs: turn.summary.endedAt ? Math.max(0, turn.summary.endedAt - turn.summary.startedAt) : null,
          modelCalls: turn.summary.usage?.calls ?? turn.messages.filter((message) => message.role === 'assistant').length,
          ...(turn.summary.status === 'failed'
            ? {
                failure: {
                  status: turn.summary.status,
                  error: turn.summary.error,
                  ...(turn.summary.errorCode ? { errorCode: turn.summary.errorCode } : {}),
                  ...(typeof turn.summary.retryAttempts === 'number' ? { retryAttempts: turn.summary.retryAttempts } : {}),
                  step: turn.summary.step,
                  changeCount: turn.summary.changeCount,
                  notDelivered: !turn.messages.some((message) => message.role === 'assistant' || message.role === 'tool'),
                },
              }
            : {}),
        }
      }),
    [activeTurns],
  )
  const onRunStarted = useCallback(
    (started: ActiveThread) => {
      setActiveThread({ projectId: started.projectId, threadId: started.threadId })
      void loadRuns(isGlobal ? undefined : started.projectId)
    },
    [isGlobal, loadRuns],
  )
  const { starting, echoMessage, handleSend, clearEcho } = useAgentMessageSend({
    projectId: chatProjectId,
    threadId: activeThread?.threadId ?? null,
    turns: activeTurns,
    modelId,
    prompt,
    setPrompt,
    attachments,
    setAttachments,
    files: fileAttachments,
    setFiles: setFileAttachments,
    contextNotes,
    setContextNotes,
    active,
    latestTurn,
    queuedMessages,
    composerDraftKey,
    onStarted: onRunStarted,
  })
  const displayDetail = appendEchoMessage(mergedDetail, echoMessage)
  // 会话结束的免问建议不再占据对话流：落成左下角一条常驻 toast，点「查看」才在弹窗里逐条处理。
  const displayRuleSuggestions = displayDetail ? (commandRuleSuggestions[displayDetail.summary.id] ?? EMPTY_COMMAND_SUGGESTIONS) : EMPTY_COMMAND_SUGGESTIONS
  const [rulesDialogRunId, setRulesDialogRunId] = useState<string | null>(null)
  // 已提示过的 runId：同一轮候选不会每次渲染都再弹一条 toast。
  const rulesToastRunIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!displayDetail || !isTerminalLocalAgentStatus(displayDetail.summary.status)) return
    const runId = displayDetail.summary.id
    if (displayRuleSuggestions.length === 0 || rulesToastRunIdRef.current === runId) return
    rulesToastRunIdRef.current = runId
    toast.info(t('localAgent.commandRules.toastTitle', { count: displayRuleSuggestions.length }), {
      durationMs: 0,
      closable: false,
      actions: [
        { label: t('localAgent.commandRules.toastOpen'), variant: 'primary', onAction: () => setRulesDialogRunId(runId) },
        { label: t('localAgent.commandRules.suggestionSkip'), onAction: () => dismissCommandRuleSuggestions(runId) },
      ],
    })
  }, [displayDetail, displayRuleSuggestions, dismissCommandRuleSuggestions, t])
  const echoModel = config.models.find((item) => item.id === modelId)
  const pendingDetail = buildPendingEchoDetail(echoMessage, { projectId: chatProjectId, projectPath: chatProject?.path ?? '', modelId, modelName: echoModel?.name ?? '', model: echoModel?.model ?? '' })
  const approval = latestTurn ? (approvalRequests.find((request) => request.context?.runId === latestTurn.summary.id) ?? (approvalsLoaded ? null : (latestTurn.summary.pendingApproval ?? null))) : null
  const requirementSummaries = useAppStore((s) => (chatProjectId ? (s.requirementSummariesByProjectId[chatProjectId] ?? EMPTY_REQUIREMENT_SUMMARIES) : EMPTY_REQUIREMENT_SUMMARIES))
  const openRequirementItems = useMemo(() => requirementSummaries.filter((item) => isOpenRequirementStatus(item.status)), [requirementSummaries])
  const hasLocalAgentModel = config.models.some((model) => model.enabled !== false)
  const requirementsDispatchBlockedHint = !config.enabled ? t('localAgent.requirements.disabled') : !hasLocalAgentModel ? t('localAgent.requirements.noModel') : active ? t('localAgent.requirements.runningHint') : starting ? t('localAgent.requirements.startingHint') : null
  const contextBudget = resolveLocalAgentContextBudget(config.models.find((model) => model.id === modelId)?.contextWindow)
  // 本会话花费：每一轮的用量按该轮模型的单价与当时时段折算；模型没填单价就不显示金额。
  const pricingResolver = useMemo(() => createLocalAgentPricingResolver(config), [config])
  const spendCurrency = localAgentPricingCurrencyForLocale(locale)
  const sessionSpendLabel = useMemo(() => formatSpendEstimate(computeThreadSpend(activeTurns, pricingResolver, spendCurrency)), [activeTurns, pricingResolver, spendCurrency])
  const freshContextTokens = activeThreadSummary?.contextTokens ?? latestTurn?.summary.contextTokens ?? null
  // 本轮刚起跑、还没回报用量时，沿用最近一次真回报过的轮次：计量条不消失，只是标明是旧值。
  const lastReportedContextTurn = useMemo(() => {
    if (freshContextTokens !== null) return null
    for (let index = activeTurns.length - 1; index >= 0; index -= 1) {
      const tokens = activeTurns[index].summary.contextTokens
      if (typeof tokens === 'number' && tokens > 0) return activeTurns[index]
    }
    return null
  }, [activeTurns, freshContextTokens])
  const contextTokens = freshContextTokens ?? lastReportedContextTurn?.summary.contextTokens ?? null
  // 分区明细与实际送出条数跟同一份数据同源，避免旧百分比配新明细。
  const contextReportTurn = freshContextTokens !== null ? latestTurn : lastReportedContextTurn
  const contextBreakdown = contextReportTurn?.summary.contextBreakdown ?? null
  // 只有运行中才提示「正在计算中」：已结束的轮次即便没回报用量，也不假装还在算。
  const contextCalculating = active && freshContextTokens === null
  // 运行摘要放到输入框项目名同一行右侧（模型名不再显示）。
  const runMeta = latestTurn ? `${t('localAgent.stepProgress', { current: String(latestTurn.summary.step) })} · ${t('localAgent.changeCount', { count: String(latestTurn.summary.changeCount) })}` : null
  const modelOptions = useMemo<SelectOption[]>(() => config.models.filter((model) => model.enabled !== false).map((model) => ({ value: model.id, label: model.name || model.model || model.id })), [config.models])
  const activeProject = activeThread ? (projectById.get(activeThread.projectId) ?? null) : chatProject
  const composerProjectName = activeProject ? projectDisplayName(activeProject) : (activeThreadSummary?.projectPath ?? (isGlobal ? '' : t('common.workspace')))
  const emptyProjectName = chatProject ? projectDisplayName(chatProject) : isGlobal ? null : t('common.workspace')

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  // 归档索引与列表同批拉：恢复上次打开的会话前先知道哪些已被归档，避免已归档会话被复活一下。
  useEffect(() => {
    void loadArchivedThreads().catch(() => undefined)
  }, [loadArchivedThreads])

  // 项目页：项目由路由固定，切项目即重置会话并重拉列表；全局页：进页加载全部会话。
  // runsLoaded 标记本轮列表拉取结束，决定何时尝试恢复上次打开的会话。
  useEffect(() => {
    setRunsLoaded(false)
    setThreadMemoryHydrated(false)
    if (isGlobal) {
      let cancelled = false
      void loadRuns().finally(() => {
        if (!cancelled) setRunsLoaded(true)
      })
      return () => {
        cancelled = true
      }
    }
    setActiveThread(null)
    setPrompt('')
    clearEcho()
    if (!fixedProjectId) return
    let cancelled = false
    void loadRuns(fixedProjectId).finally(() => {
      if (!cancelled) setRunsLoaded(true)
    })
    return () => {
      cancelled = true
    }
  }, [isGlobal, fixedProjectId, loadRuns, clearEcho, setPrompt])

  // 全局页：校验并记住上次选中的项目。
  useEffect(() => {
    if (!isGlobal) return
    setCurrentProjectId((current) => {
      if (current && projects.some((project) => project.id === current)) return current
      const stored = readStoredProjectId()
      if (stored && projects.some((project) => project.id === stored)) return stored
      return projects[0]?.id ?? null
    })
  }, [isGlobal, projects])

  useEffect(() => {
    if (!isGlobal) return
    if (currentProjectId && projects.some((project) => project.id === currentProjectId)) storeProjectId(currentProjectId)
  }, [isGlobal, currentProjectId, projects])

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

  // 恢复上次打开的会话：列表拉完只尝试一次；会话已不存在就清掉记录，留在新建态。
  // 放在审批自动打开之前声明，保证审批目标优先（同一提交里后执行的 setActiveThread 胜出）。
  useEffect(() => {
    if (threadMemoryHydrated || !runsLoaded || !archivedLoaded) return
    // 演示会话不进记忆，等退出演示后再恢复。
    if (isGlobal && demoDetail) return
    setThreadMemoryHydrated(true)
    if (activeThread) return
    if (isGlobal) {
      const stored = readStoredGlobalThread()
      if (!stored) return
      const exists = visibleThreads.some((thread) => thread.projectId === stored.projectId && thread.id === stored.threadId)
      if (!exists) {
        clearStoredGlobalThread()
        return
      }
      setCurrentProjectId(stored.projectId)
      setActiveThread(stored)
      return
    }
    if (!fixedProjectId) return
    const storedThreadId = readStoredProjectThreadId(fixedProjectId)
    if (!storedThreadId) return
    if (!visibleThreads.some((thread) => thread.id === storedThreadId)) {
      clearStoredProjectThreadId(fixedProjectId)
      return
    }
    setActiveThread({ projectId: fixedProjectId, threadId: storedThreadId })
  }, [threadMemoryHydrated, runsLoaded, archivedLoaded, isGlobal, fixedProjectId, activeThread, visibleThreads, demoDetail])

  // 会话选择落盘：下次进入原样恢复；新建对话（无选中会话）时清掉记录。
  useEffect(() => {
    if (!threadMemoryHydrated) return
    const persistable = activeThread && activeThread.threadId !== DEMO_THREAD_ID ? activeThread : null
    if (isGlobal) {
      if (persistable) writeStoredGlobalThread(persistable)
      else clearStoredGlobalThread()
      return
    }
    if (!fixedProjectId) return
    // 切项目时本 effect 还会看到上一个项目的选中项，别写进新项目的键。
    if (persistable && persistable.projectId === fixedProjectId) writeStoredProjectThreadId(fixedProjectId, persistable.threadId)
    else if (!persistable) clearStoredProjectThreadId(fixedProjectId)
  }, [threadMemoryHydrated, activeThread, isGlobal, fixedProjectId])

  // 项目页：进页若该项目有挂起审批，直接打开对应聊天，避免 toast 跳转后看不到审批卡。
  useEffect(() => {
    if (isGlobal || activeThread || !fixedProjectId) return
    const pendingThreadId = approvalRequests.find((request) => request.context?.projectId === fixedProjectId && request.context?.threadId && visibleThreads.some((thread) => thread.id === request.context?.threadId))?.context?.threadId
    if (pendingThreadId) setActiveThread({ projectId: fixedProjectId, threadId: pendingThreadId })
  }, [isGlobal, approvalRequests, activeThread, fixedProjectId, visibleThreads])

  // 需求 rail 与需求页同源：按当前项目拉列表，文件被外部写入后刷新。
  useAgentRequirements(chatProjectId || null)

  const handleSelectPane = useCallback(
    (pane: ProjectPaneTab) => {
      if (pane === 'agent' || !fixedProjectId) return
      navigate(`/project/${fixedProjectId}/${pane}`)
    },
    [fixedProjectId, navigate],
  )

  const resetComposerState = useCallback(() => {
    setPrompt('')
    setContextNotes([])
    clearEcho()
  }, [setPrompt, clearEcho])

  /** 新增一条浏览器上下文备注（拖入的标签页 / 右栏「发给 Agent」）：带上该标签已有的标注，聚焦输入框。 */
  const handleAttachContextNote = useCallback((incoming: LocalAgentContextNote) => {
    const tabId = browserTabIdFromContextNote(incoming)
    // 同一张标签可能先后标了几次：用最新标注列表重建备注，同 id 直接替换而不是留着旧副本。
    const annotations = tabId ? (useAppStore.getState().browserPanelAnnotations[tabId] ?? []) : []
    const note = appendAnnotationsToContextNote(incoming, annotations)
    setContextNotes((previous) => [...previous.filter((item) => item.id !== note.id), note].slice(-MAX_AGENT_CONTEXT_NOTES))
    setComposerFocusToken((previous) => previous + 1)
  }, [])

  /** 点浏览器标签 chip：把它对应的页面切回右栏浏览器；标签已关则按备注里的地址重开。 */
  const handleOpenContextNote = useCallback(
    (note: LocalAgentContextNote) => {
      const store = useAppStore.getState()
      const tabId = browserTabIdFromContextNote(note)
      if (tabId && store.browserPanelTabs.some((tab) => tab.id === tabId)) {
        store.revealBrowserPanelTab(tabId)
        setRailTab('browser')
        setRailExpandToken((previous) => previous + 1)
        return
      }
      const url = browserUrlFromContextNote(note)
      if (!url) {
        toast.warning(t('localAgent.openContextNoteMissing'))
        return
      }
      store.openBrowserUrlInPanel(url, { allowFile: true })
      setRailTab('browser')
      setRailExpandToken((previous) => previous + 1)
    },
    [setRailTab, t],
  )

  // 右栏浏览器把标注交给输入框：与拖拽标签同一条管道，只多一层事件。
  // 代码页悬浮面板发出的备注会先排队，进入 Agent 页时在这里补进输入框。
  useEffect(() => {
    const deliver = (notes: LocalAgentContextNote[]) => {
      if (notes.length === 0) return
      setContextNotes((previous) => {
        const seen = new Set(previous.map((item) => item.id))
        const merged = [...previous]
        for (const note of notes) {
          if (seen.has(note.id)) continue
          seen.add(note.id)
          merged.push(note)
        }
        return merged.slice(-MAX_AGENT_CONTEXT_NOTES)
      })
      setComposerFocusToken((previous) => previous + 1)
    }
    const listener = (event: Event) => deliver(readBrowserContextNotes(event))
    window.addEventListener(BROWSER_CONTEXT_NOTES_EVENT, listener)
    deliver(consumePendingContextNotes())
    return () => window.removeEventListener(BROWSER_CONTEXT_NOTES_EVENT, listener)
  }, [])

  /** 编辑历史用户消息：内容填回输入框并聚焦末尾（不自动发送）。 */
  const handleEditUserMessage = useCallback(
    (content: string) => {
      setPrompt(content)
      setComposerFocusToken((previous) => previous + 1)
    },
    [setPrompt],
  )

  const handleNewChat = useCallback(() => {
    setSettingsOpen(false)
    if (isGlobal) exitAgentDemo()
    setActiveThread(null)
    // 显式新建：记忆判定已完成（否则列表回填后会把上次会话又拉回来）。
    setThreadMemoryHydrated(true)
    resetComposerState()
  }, [isGlobal, exitAgentDemo, resetComposerState])

  const handleSelectThread = useCallback(
    (thread: LocalAgentThreadSummary) => {
      setSettingsOpen(false)
      if (isGlobal) {
        exitAgentDemo()
        setCurrentProjectId(thread.projectId)
      }
      setActiveThread({ projectId: thread.projectId, threadId: thread.id })
      resetComposerState()
      const enabled = config.models.filter((model) => model.enabled !== false)
      if (enabled.some((model) => model.id === thread.modelId)) setModelId(thread.modelId)
    },
    [isGlobal, exitAgentDemo, resetComposerState, config.models],
  )

  const handleNewChatInProject = useCallback(
    (nextProjectId: string) => {
      setSettingsOpen(false)
      exitAgentDemo()
      setCurrentProjectId(nextProjectId)
      setActiveThread(null)
      setThreadMemoryHydrated(true)
      resetComposerState()
    },
    [exitAgentDemo, resetComposerState],
  )

  /** 打开已有会话（需求绑定 / 派发 / 队列跳转）：先确认 thread 还在，避免卡在加载态。 */
  const openThreadById = useCallback(
    async (threadId: string, targetProjectId?: string) => {
      if (isGlobal) {
        const target = targetProjectId || chatProjectId
        if (!target) return
        const latestRuns = await loadRuns()
        if (!latestRuns.some((run) => run.projectId === target && (run.threadId ?? run.id) === threadId)) {
          toast.warning(t('localAgent.requirements.sessionMissing'))
          return
        }
        setSettingsOpen(false)
        exitAgentDemo()
        setCurrentProjectId(target)
        setActiveThread({ projectId: target, threadId })
        resetComposerState()
        return
      }
      if (targetProjectId && targetProjectId !== fixedProjectId) {
        navigate(`/project/${targetProjectId}/agent`, { state: { focusThreadId: threadId } })
        return
      }
      if (!fixedProjectId) return
      const latestRuns = await loadRuns(fixedProjectId)
      if (!latestRuns.some((run) => (run.threadId ?? run.id) === threadId)) {
        toast.warning(t('localAgent.requirements.sessionMissing'))
        return
      }
      setSettingsOpen(false)
      setActiveThread({ projectId: fixedProjectId, threadId })
      resetComposerState()
    },
    [isGlobal, chatProjectId, loadRuns, exitAgentDemo, resetComposerState, fixedProjectId, navigate, t],
  )

  // 需求详情 / 派发结果带 threadId 跳转（项目页路由 state）：只消费一次。
  const focusThreadId = isGlobal ? null : ((location.state as { focusThreadId?: string } | null)?.focusThreadId ?? null)
  useEffect(() => {
    if (!focusThreadId || !fixedProjectId) return
    const key = `${fixedProjectId}:${focusThreadId}`
    if (handledFocusThreadRef.current === key) return
    handledFocusThreadRef.current = key
    void openThreadById(focusThreadId).finally(() => {
      navigate(location.pathname, { replace: true, state: null })
    })
  }, [focusThreadId, fixedProjectId, openThreadById, navigate, location.pathname])

  // 审批/提问 toast 被主进程路由到独立 Agents 窗口：消费待处理目标，切到对应项目的会话。
  useEffect(() => {
    if (!isGlobal || !pendingOpenThread) return
    const target = consumeAgentOpenThread()
    if (!target?.threadId) return
    void openThreadById(target.threadId, target.projectId)
  }, [isGlobal, pendingOpenThread, consumeAgentOpenThread, openThreadById])

  const handleOpenRequirementsPage = useCallback(
    (requirementId?: string) => {
      if (!chatProjectId) return
      if (isGlobal) {
        const query = requirementId ? `?requirement=${encodeURIComponent(requirementId)}` : ''
        void window.electronAPI.navigateMainWindow(`/project/${chatProjectId}/requirements${query}`)
        return
      }
      navigate(`/project/${chatProjectId}/requirements`, { state: requirementId ? { focusRequirementId: requirementId } : undefined })
    },
    [chatProjectId, isGlobal, navigate],
  )

  const handleApprovalPolicyChange = useCallback(
    (policy: AgentApprovalPreset) => {
      if (policy === config.commandPolicy) return
      void saveConfig({ ...config, commandPolicy: policy })
    },
    [config, saveConfig],
  )

  const handleStop = useCallback(async () => {
    if (!chatProjectId || !latestRunId) return
    await cancelRun(chatProjectId, latestRunId)
  }, [chatProjectId, latestRunId, cancelRun])

  /** 队列项「立即发送」：注入当前 run 的下一步；受理后留在队列里等落地确认。 */
  const handleQueuedSendNow = useCallback(
    async (id: string) => {
      if (!chatProjectId || !pendingKey || !latestTurn || !active) return
      const item = queuedMessages.find((message) => message.id === id)
      if (!item || item.sending) return
      const sendingAt = Date.now()
      updateQueuedMessage(pendingKey, id, { sending: true, sendingAt, error: undefined })
      const result = await steerRun(chatProjectId, latestTurn.summary.id, { text: item.prompt, attachments: item.attachments, files: item.files, ...(item.contextNotes?.length ? { contextNotes: item.contextNotes } : {}) })
      if (result.accepted) {
        if (result.messageId) updateQueuedMessage(pendingKey, id, { steerMessageId: result.messageId })
        return
      }
      // 超时只是没等到回执：worker 可能稍后真的把这条写进了对话，先维持「等待落地」，
      // 由下面的确认逻辑按内容对销；不能当场放回队列，否则同一条消息会再发一次。
      if (result.reason === 'timeout') return
      updateQueuedMessage(pendingKey, id, { sending: false, sendingAt: undefined, steerMessageId: undefined, error: t('localAgent.sendQueue.injectFailed') })
    },
    [chatProjectId, pendingKey, latestTurn, active, queuedMessages, steerRun, updateQueuedMessage, t],
  )

  // 「立即发送」的落地确认：等 worker 真的把这条写进本轮对话后再移出队列。
  // accepted 只代表 worker 收下了，消费要等下一个安全边界（长工具调用期间可能隔十几秒），
  // 所以本轮结束时若仍未见到这条消息，不能静默放回自动派发（那等于再发一次），
  // 而是标成「未确认」：不入派发，由用户决定重试还是移出；万一消息稍后才冒出来，仍会在这里被对销。
  useEffect(() => {
    if (!pendingKey) return
    const watching = queuedMessages.filter(isAgentQueueItemPendingDelivery)
    if (watching.length === 0) return
    const messages = activeTurns.flatMap((turn) => turn.messages)
    for (const item of watching) {
      const resolution = resolveAgentQueueSteerState({ item, runActive: active, messages })
      if (resolution === 'remove') removeQueuedMessage(pendingKey, item.id)
      else if (resolution === 'flag-unconfirmed') updateQueuedMessage(pendingKey, item.id, { sending: false, error: AGENT_QUEUE_INJECT_UNCONFIRMED })
    }
  }, [activeTurns, queuedMessages, active, pendingKey, removeQueuedMessage, updateQueuedMessage])

  const handleApprovalDecision = useCallback(
    async (approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => {
      if (!approval) return
      // 危险命令勾「本项目以后不再询问」：勾选的是项目规则（不只本轮记忆），
      // 所以先落规则再回应审批；写盘失败不影响本轮执行。
      // 多段命令不落规则（记整串等于放行任意尾巴），suggestCommandRulePattern 会直接返回空串。
      if (approved && remember && approval.danger && approval.kind === 'command') {
        const projectId = approval.context?.projectId
        const pattern = suggestCommandRulePattern(approval.command)
        if (projectId && isValidCommandRulePattern(pattern)) {
          await addCommandRules(projectId, [{ pattern, level: 'dangerous', sample: approval.command.trim(), createdAt: Date.now() }]).catch(() => undefined)
        }
      }
      await respondApproval(approval.id, approved, remember, answers, supplement)
    },
    [addCommandRules, approval, respondApproval],
  )

  /** 会话结束后的建议卡：把勾选的候选写进项目规则文件，并清掉这批建议。 */
  const handleSaveCommandRules = useCallback(
    async (runId: string, rules: LocalAgentCommandRule[]) => {
      if (!chatProjectId || rules.length === 0) return
      await addCommandRules(chatProjectId, rules).catch(() => undefined)
      dismissCommandRuleSuggestions(runId)
    },
    [addCommandRules, chatProjectId, dismissCommandRuleSuggestions],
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

  const handleUndo = useCallback(async () => {
    if (!chatProjectId || !latestTurn) return
    setUndoBusy(true)
    const result = await undoRun(chatProjectId, latestTurn.summary.id)
    setUndoBusy(false)
    setUndoOpen(false)
    if (!result.ok) {
      if (result.error) toast.warning(t('localAgent.undoFailed', { error: result.error }))
      else toast.info(t('localAgent.undoNothing'))
      return
    }
    const skipped = result.skipped.length > 0 ? ` · ${t('localAgent.undoSkipped', { count: String(result.skipped.length) })}` : ''
    if (result.reverted.length === 0) toast.info(t('localAgent.undoNothing'))
    else toast.success(`${t('localAgent.undoDone', { count: String(result.reverted.length) })}${skipped}`)
  }, [chatProjectId, latestTurn, undoRun, t])

  // 对话区域右键：打开当前会话所属项目的右键卡片（输入框/侧栏不受影响）。
  const handleConversationContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!chatProject || event.defaultPrevented) return
      event.preventDefault()
      setProjectMenu({ project: chatProject, position: { x: event.clientX, y: event.clientY } })
    },
    [chatProject],
  )

  // 侧栏项目行右键：卡片归属被点的那一行，而不是当前会话所在项目。
  const handleSidebarProjectContextMenu = useCallback((project: SessionProjectContextTarget, position: { x: number; y: number }) => {
    setProjectMenu({ project, position })
  }, [])

  // 会话重命名：写主进程后由 store 刷新列表；失败给一条 toast。
  const handleRenameThread = useCallback(
    async (next: string) => {
      if (!activeThread) return { ok: false as const }
      const result = await renameThread(activeThread.projectId, activeThread.threadId, next)
      if (!result.ok) toast.error(t('localAgent.rename.failed'))
      return result
    },
    [activeThread, renameThread, t],
  )

  /** 归档/恢复会话：只动归档索引，成功后侧栏与搜索里立刻不再列出它（归档）或重新出现（恢复）。 */
  const handleSetThreadArchived = useCallback(
    async (thread: LocalAgentThreadSummary, archived: boolean) => {
      const result = await setThreadArchived(thread.projectId, thread.id, archived)
      if (!result.ok) {
        toast.error(result.error === 'thread-running' ? t('localAgent.archive.running') : t('localAgent.archive.failed'))
        return
      }
      toast.success(archived ? t('localAgent.archive.done') : t('localAgent.archive.restored'))
      // 归档的正是当前会话：对话区回到新建态，免得列表里已经没了它还留着正文。
      if (archived && activeThread?.projectId === thread.projectId && activeThread.threadId === thread.id) handleNewChat()
    },
    [activeThread, handleNewChat, setThreadArchived, t],
  )

  // 侧栏会话行右键：只给会话自身的动作（归档/恢复、删除）；项目动作仍走项目行右键卡片。
  const handleSidebarThreadContextMenu = useCallback((thread: LocalAgentThreadSummary, position: { x: number; y: number }) => {
    setThreadMenu({ thread, position })
  }, [])

  /** 删除会话/单轮：不可逆，确认后执行；成功时归档列表与运行列表由 store 重拉。 */
  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return
    setDeleteBusy(true)
    try {
      if (deleteTarget.kind === 'thread') {
        const thread = deleteTarget.thread
        const result = await deleteThread(thread.projectId, thread.id)
        if (!result.ok) {
          toast.error(result.error === 'thread-running' ? t('localAgent.delete.runningThread') : t('localAgent.delete.failed'))
          return
        }
        toast.success(t('localAgent.delete.threadDone'))
        if (activeThread?.projectId === thread.projectId && activeThread.threadId === thread.id) handleNewChat()
      } else {
        const summary = deleteTarget.summary
        const result = await deleteRun(summary.projectId, summary.id)
        if (!result.ok) {
          toast.error(result.error === 'run-running' ? t('localAgent.delete.runningRun') : t('localAgent.delete.failed'))
          return
        }
        toast.success(t('localAgent.delete.runDone'))
        if (result.threadDeleted && activeThread?.projectId === summary.projectId && activeThread.threadId === result.threadId) handleNewChat()
      }
      setDeleteTarget(null)
    } finally {
      setDeleteBusy(false)
    }
  }, [activeThread, deleteRun, deleteTarget, deleteThread, handleNewChat, t])

  /** 右 rail 聚焦：文件直接预览（带行号时定位到该行），文件夹在树里展开并定位高亮。 */
  const focusRailFile = useCallback(
    (relativePath: string, kind: 'file' | 'directory' = 'file', line: number | null = null) => {
      setRailTab('files')
      setRailExpandToken((previous) => previous + 1)
      filesFocusSeqRef.current += 1
      setFilesFocusRequest({ relativePath, kind, line: kind === 'file' ? line : null, token: filesFocusSeqRef.current })
    },
    [setRailTab],
  )

  const handleOpenAttachmentFile = useCallback(
    (file: LocalAgentFileAttachment) => {
      if (!file.relativePath) return
      focusRailFile(file.relativePath, file.kind === 'directory' ? 'directory' : 'file')
    },
    [focusRailFile],
  )

  /** 对话正文里的文件引用：文件预览，带行号时定位。保持引用稳定，避免 Markdown 组件重建重新解析。 */
  const handleOpenConversationFile = useCallback(
    (relativePath: string, line?: number | null) => {
      focusRailFile(relativePath, 'file', line ?? null)
    },
    [focusRailFile],
  )

  /** 对话末尾的改动大卡片：同一入口切换右栏「概览」——没开就展开并切到概览，已经在概览就收起。 */
  const handleOpenChangesOverview = useCallback(() => {
    if (!railCollapsed && railTab === 'overview') {
      setRailCollapseToken((token) => token + 1)
      return
    }
    setRailTab('overview')
    setRailExpandToken((previous) => previous + 1)
  }, [railCollapsed, railTab, setRailTab])

  /** 右 rail 消费完聚焦请求后清空，避免切换 tab/重挂载时重放同一次点击。 */
  const handleFilesFocusConsumed = useCallback((token: number) => {
    setFilesFocusRequest((current) => (current && current.token === token ? null : current))
  }, [])

  // 切项目时旧项目的聚焦路径已无意义（折叠态下 rail 可能还没消费）。
  useEffect(() => {
    setFilesFocusRequest(null)
  }, [chatProjectId])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      // 顺带重读工作区，主窗口新增/删除项目后本窗口（含独立窗口）无需重开。
      await Promise.all([loadRuns(), loadWorkspaceConfig()])
    } finally {
      setRefreshing(false)
    }
  }, [loadRuns, loadWorkspaceConfig])

  const focusSearch = useCallback(() => {
    setCardOpen(true)
    if (focusSearchFrameRef.current !== null) cancelAnimationFrame(focusSearchFrameRef.current)
    focusSearchFrameRef.current = requestAnimationFrame(() => {
      focusSearchFrameRef.current = requestAnimationFrame(() => searchRef.current?.focus())
    })
  }, [])

  // 演示（仅全局工作区）：走内存级通道，状态在 store。
  const demoApproval = isGlobal && demoDetail ? (approvalRequests.find((request) => isDemoApproval(request) && request.context?.runId === demoDetail.summary.id) ?? null) : null
  const demoQueuedMessages = pendingMessages[AGENT_DEMO_QUEUE_KEY] ?? EMPTY_QUEUED_MESSAGES
  const startDemo = useCallback(() => {
    if (demoDetail && isLocalAgentRunActive(demoDetail.summary.status)) return
    setSettingsOpen(false)
    if (!demoDetail) {
      setActiveThread(null)
      clearThread()
      setPrompt('')
      clearEcho()
    }
    const demoProjectId = currentProjectId ?? ''
    const demoProjectPath = currentProjectId ? (projectById.get(currentProjectId)?.path ?? '') : ''
    startAgentDemo({
      projectId: demoProjectId,
      projectPath: demoProjectPath,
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
  }, [demoDetail, currentProjectId, projectById, clearThread, clearEcho, t, startAgentDemo])
  const exitDemo = useCallback(() => {
    exitAgentDemo()
  }, [exitAgentDemo])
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
    setFileAttachments([])
    setContextNotes([])
  }, [prompt, attachments, enqueueMessage, setPrompt, setAttachments, setFileAttachments, setContextNotes])
  const handleDemoApprovalDecision = useCallback(
    async (approved: boolean, remember?: boolean, answers?: string[][]) => {
      if (!demoApproval) return
      await respondApproval(demoApproval.id, approved, remember, answers)
    },
    [demoApproval, respondApproval],
  )

  // 浏览器快照在这里订阅一次：输入框上方的面板区与浏览器条共用同一份，避免重复订阅 IPC。
  const browserStatus = useAgentBrowserStatus()
  const setActiveBrowserTab = useAppStore((s) => s.setActiveBrowserPanelTab)
  /**
   * 打开浏览器时保证有东西可看：本会话已有 Agent 标签就带它到眼前；
   * 否则落到本项目分组，分组也还没有标签就补一个默认空白页，避免打开后只是空面板。
   */
  const ensureBrowserPageOnOpen = useCallback(() => {
    const threadId = activeThread?.threadId ?? null
    const statusTabs = selectThreadBrowserTabs(browserStatus, threadId)
    const active = statusTabs.find((tab) => tab.active) ?? statusTabs[0]
    if (active) {
      setActiveBrowserTab(active.id)
      return
    }
    const store = useAppStore.getState()
    // 主进程快照可能还没回来：先以 store 里本会话的标签为准，避免重复补空白页。
    const threadTabs = threadId ? store.browserPanelTabs.filter((tab) => tab.threadId === threadId) : []
    const lastThreadTab = threadTabs[threadTabs.length - 1]
    if (lastThreadTab) {
      setActiveBrowserTab(lastThreadTab.id)
      return
    }
    if (!chatProjectId) return
    const projectTabs = store.browserPanelTabs.filter((tab) => browserPanelTabGroup(tab) === chatProjectId)
    if (projectTabs.length > 0) {
      setActiveBrowserTab(projectTabs[projectTabs.length - 1].id)
      return
    }
    store.openBrowserPanelTab('', {
      owner: 'agent',
      projectId: chatProjectId,
      ...(threadId ? { scopeId: threadId, threadId } : {}),
    })
  }, [activeThread?.threadId, browserStatus, chatProjectId, setActiveBrowserTab])

  useEffect(() => {
    const openBrowserRail = () => {
      setRailTab('browser')
      setRailExpandToken((token) => token + 1)
      ensureBrowserPageOnOpen()
    }
    window.addEventListener(AGENT_RAIL_OPEN_BROWSER_EVENT, openBrowserRail)
    return () => window.removeEventListener(AGENT_RAIL_OPEN_BROWSER_EVENT, openBrowserRail)
  }, [ensureBrowserPageOnOpen, setRailTab])

  // 内嵌浏览器：入口只负责把右栏切到浏览器 tab，其余交给上面的统一保证逻辑。
  const handleOpenBrowser = useCallback(() => {
    openBrowserInAgentRail()
  }, [])

  // 待发送队列已从输入框里挪到面板区右栏：和左侧计划/浏览器排在同一行。
  // 输入框空得只剩壳时（可发送内容一样都没有），单条队列的「编辑」直接把这草稿收回输入框。
  const composerEmpty = !prompt.trim() && attachments.length === 0 && fileAttachments.length === 0 && contextNotes.length === 0
  const recallQueuedToComposer = useCallback(
    (key: string, item: LocalAgentQueuedMessage) => {
      setPrompt(item.prompt)
      setAttachments(item.attachments ?? [])
      setFileAttachments(item.files ?? [])
      if (item.contextNotes?.length) setContextNotes(item.contextNotes)
      removeQueuedMessage(key, item.id)
      setComposerFocusToken((previous) => previous + 1)
    },
    [setPrompt, setAttachments, setFileAttachments, removeQueuedMessage],
  )
  const pendingQueueNode =
    queuedMessages.length > 0 ? (
      <AgentSendQueue
        items={queuedMessages}
        projectPath={chatProject?.path ?? null}
        active={active}
        composerEmpty={composerEmpty}
        onSendNow={(id) => {
          void handleQueuedSendNow(id)
        }}
        onRemove={(id) => {
          if (pendingKey) removeQueuedMessage(pendingKey, id)
        }}
        onRetry={(id) => {
          // 重试等于用户确认要再发一次：连注入回执一起清掉，别让上一条次的等待状态拦住派发。
          if (pendingKey) updateQueuedMessage(pendingKey, id, { error: undefined, sending: false, sendingAt: undefined, steerMessageId: undefined })
        }}
        onEdit={(id, patch) => {
          if (pendingKey) updateQueuedMessage(pendingKey, id, patch)
        }}
        onEditToComposer={(id) => {
          const item = queuedMessages.find((message) => message.id === id)
          if (pendingKey && item) recallQueuedToComposer(pendingKey, item)
        }}
        onMove={(fromId, toId) => {
          if (pendingKey) moveQueuedMessage(pendingKey, fromId, toId)
        }}
      />
    ) : null

  // 吸底锁跟着对话区的滚动状态走：没有对话（新对话页）时传 undefined，header 不挂锁。
  const renderComposer = (pinnedToBottom?: boolean) => (
    <>
      {!config.enabled ? (
        <div className="mx-auto mb-1 flex w-full max-w-[840px] items-center gap-1.5 px-2 text-[10px] leading-4 text-[color:var(--color-warning)]">
          <Info className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="min-w-0">{t('localAgent.disabledHint')}</span>
          <button type="button" className="shrink-0 underline-offset-2 hover:underline" onClick={openAgentSettings}>
            {t('localAgent.disabledGoSettings')}
          </button>
        </div>
      ) : null}
      {frozenSettingsChanged ? (
        <div className="mx-auto mb-1 flex w-full max-w-[840px] items-center gap-1.5 px-2 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">
          <Info className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>{t('localAgent.frozenSettingsChanged')}</span>
        </div>
      ) : null}
      <AgentComposer
        projectName={composerProjectName}
        storagePath={storagePath}
        value={prompt}
        onChange={setPrompt}
        {...composerAttachmentProps}
        contextNotes={contextNotes}
        onAttachContextNote={handleAttachContextNote}
        onOpenContextNote={handleOpenContextNote}
        onRemoveContextNote={(id) => setContextNotes((previous) => previous.filter((note) => note.id !== id))}
        runMeta={runMeta}
        spendLabel={sessionSpendLabel || null}
        pinnedToBottom={pinnedToBottom}
        onTogglePinnedToBottom={toggleConversationPinnedToBottom}
        focusRequestToken={composerFocusToken}
        onOpenAttachmentFile={handleOpenAttachmentFile}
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
        onManageModels={openAgentSettings}
        onOpenCapabilities={() => setCapabilitiesOpen(true)}
        browserEnabled={config.browser.enabled}
        browserOpening={false}
        onOpenBrowser={handleOpenBrowser}
        active={active}
        disabled={!config.enabled}
        sendWhileRunning={config.sendWhileRunning}
        busy={starting}
        contextTokens={contextTokens}
        contextBreakdown={contextBreakdown}
        contextCalculating={contextCalculating}
        onCompressContext={handleCompressContext}
        compressingContext={compressingContext}
        canCompressContext={Boolean(latestTurn && !active)}
        contextBudget={contextBudget.usableTokens}
        contextWindow={contextBudget.window}
        contextCompressThresholdPercent={config.compression.enabled ? config.compression.thresholdPercent : undefined}
        sentMessages={contextReportTurn?.summary.sentMessages}
        totalMessages={contextReportTurn?.summary.totalMessages}
        autoFocus={!activeThread}
      />
    </>
  )

  // 恢复记忆/加载对话时的占位：给过程动效，避免先闪一下新建态。
  const threadLoadingNode = (
    <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
      {t('common.loading')}
    </div>
  )

  const leftSidebarCollapsedItems = () =>
    isGlobal ? (
      <>
        <SidebarRailItem label={t('localAgent.newChat')} onClick={handleNewChat}>
          <SquarePen className="h-4 w-4" strokeWidth={1.8} />
        </SidebarRailItem>
        <SidebarRailItem label={t('localAgent.search')} onClick={focusSearch}>
          <Search className="h-4 w-4" strokeWidth={1.8} />
        </SidebarRailItem>
        {AGENT_DEMO_ENTRY_VISIBLE ? (
          <SidebarRailItem label={demoDetail ? t('localAgent.demo.append') : t('localAgent.demo.entry')} onClick={startDemo}>
            <Sparkles className="h-4 w-4" strokeWidth={1.8} />
          </SidebarRailItem>
        ) : null}
        <SidebarRailItem label={t('localAgent.settingsLabel')} onClick={openAgentSettings}>
          <Settings className="h-4 w-4" strokeWidth={1.8} />
        </SidebarRailItem>
      </>
    ) : (
      <>
        <SidebarRailItem label={t('localAgent.newChat')} onClick={handleNewChat}>
          <SquarePen className="h-4 w-4" strokeWidth={1.8} />
        </SidebarRailItem>
        <SidebarRailItem label={t('localAgent.settingsLabel')} onClick={openAgentSettings}>
          <Settings className="h-4 w-4" strokeWidth={1.8} />
        </SidebarRailItem>
      </>
    )

  const workspace = (
    <div className="relative flex min-h-0 flex-1">
      <AgentWorkspaceSidebarFrame pane={isGlobal ? 'agents' : 'agent'} side="left" defaultWidth={300} minWidth={230} maxWidth={420} collapsedItems={leftSidebarCollapsedItems} onCollapsedChange={setLeftRailCollapsed} cardTitle={t('localAgent.recent')}>
        {isGlobal ? (
          <AgentsWorkspaceSidebar
            mode="global"
            projects={projects}
            threads={filteredThreads}
            currentProjectId={currentProjectId}
            selectedThreadId={activeThread?.threadId ?? null}
            compactRecent={leftRailCollapsed}
            onNewChatInProject={handleNewChatInProject}
            onProjectContextMenu={handleSidebarProjectContextMenu}
            onToggleProjectPin={toggleProjectPin}
            onThreadContextMenu={handleSidebarThreadContextMenu}
            onNewChat={handleNewChat}
            onOpenThread={handleSelectThread}
            onOpenDemo={startDemo}
            demoActive={Boolean(demoDetail)}
            demoRunning={demoDetail ? isLocalAgentRunActive(demoDetail.summary.status) : false}
            onOpenSettings={openAgentSettings}
            onSearch={focusSearch}
          />
        ) : (
          <AgentsWorkspaceSidebar mode="project" threads={visibleThreads} selectedThreadId={activeThread?.threadId ?? null} onNewChat={handleNewChat} onOpenThread={handleSelectThread} onOpenSettings={openAgentSettings} onThreadContextMenu={handleSidebarThreadContextMenu} />
        )}
      </AgentWorkspaceSidebarFrame>

      <main ref={conversationPaneRef} className="flex min-w-0 flex-1 flex-col">
        {settingsOpen ? (
          <AgentSettingsPane onBack={() => setSettingsOpen(false)} projectId={chatProjectId || null} />
        ) : isGlobal && demoDetail ? (
          <>
            <div style={headerExtendLeftStyle} className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
              <Sparkles className="h-4 w-4 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.8} />
              <h2 className="shrink-0 text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.demo.title')}</h2>
              <AgentStatusPill status={demoDetail.summary.status} />
              <span className="min-w-0 truncate text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.demo.hint')}</span>
              <button type="button" className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]" onClick={exitDemo}>
                <X className="h-3 w-3" />
                {t('localAgent.demo.exit')}
              </button>
            </div>
            <AgentConversation detail={demoDetail} projectPath={chatProject?.path ?? ''} approvalPending={Boolean(demoApproval)} />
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
              {demoQueuedMessages.length > 0 ? (
                <div className="mx-auto w-full max-w-[720px] pb-2">
                  <AgentSendQueue
                    items={demoQueuedMessages}
                    projectPath={chatProject?.path ?? null}
                    active={false}
                    composerEmpty={!prompt.trim() && attachments.length === 0}
                    onRemove={(id) => removeQueuedMessage(AGENT_DEMO_QUEUE_KEY, id)}
                    onEdit={(id, patch) => updateQueuedMessage(AGENT_DEMO_QUEUE_KEY, id, patch)}
                    onEditToComposer={() => {
                      const item = demoQueuedMessages[0]
                      if (item) recallQueuedToComposer(AGENT_DEMO_QUEUE_KEY, item)
                    }}
                    onMove={(fromId, toId) => moveQueuedMessage(AGENT_DEMO_QUEUE_KEY, fromId, toId)}
                  />
                </div>
              ) : null}
              <AgentComposer
                demoMode
                projectName={t('localAgent.demo.title')}
                value={prompt}
                onChange={setPrompt}
                attachments={attachments}
                onAttachFiles={composerAttachmentProps.onAttachFiles}
                onRemoveAttachment={composerAttachmentProps.onRemoveAttachment}
                sendWhileRunning="queue"
                placeholderOverride={t('localAgent.demo.queuePlaceholder')}
                onSend={handleDemoSend}
                onStop={() => undefined}
                modelId="demo"
                modelOptions={[]}
                onModelChange={() => undefined}
                onManageModels={() => undefined}
                onOpenCapabilities={() => undefined}
                active={false}
                busy={false}
              />
            </div>
            <div className="border-t border-[color:var(--color-border)] px-6 py-3 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{demoDetail.summary.status === 'success' ? `${t('localAgent.demo.hint')} · ${t('localAgent.demo.appendHint')}` : t('localAgent.demo.hint')}</div>
          </>
        ) : activeThread && mergedDetail && latestTurn ? (
          <>
            <div style={headerExtendLeftStyle}>
              <AgentRunHeader
                summary={latestTurn.summary}
                title={mergedDetail.summary.title}
                status={mergedDetail.summary.status}
                titleLocked={activeThreadSummary?.titleLocked === true}
                onRename={handleRenameThread}
                onDeleteRun={() => setDeleteTarget({ kind: 'run', summary: latestTurn.summary })}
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
            </div>
            <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
              <AgentConversation
                detail={displayDetail}
                projectPath={latestTurn.summary.projectPath || (chatProject?.path ?? '')}
                approvalPending={Boolean(approval)}
                pendingReply={Boolean(echoMessage)}
                pendingMessageId={echoMessage?.id ?? null}
                timeline={timelineTurns}
                onPinnedToBottomChange={setConversationPinnedToBottom}
                followControllerRef={conversationFollowRef}
                onOpenFile={handleOpenConversationFile}
                onOpenChangesOverview={handleOpenChangesOverview}
                changesOverviewOpen={!railCollapsed && railTab === 'overview'}
                onOpenAttachmentFile={handleOpenAttachmentFile}
                railCollapsed={railCollapsed}
                onEditUserMessage={handleEditUserMessage}
                onOpenContextNote={handleOpenContextNote}
              />
            </div>
            <div className="px-6 pb-6 pt-3">
              {approval && approval.kind !== 'question' ? (
                <div className="mx-auto w-full max-w-[720px] pb-2">
                  <ApprovalCard
                    request={approval}
                    onDecision={(approved, remember) => {
                      void handleApprovalDecision(approved, remember)
                    }}
                  />
                </div>
              ) : null}
              {approval?.kind === 'question' ? <AgentQuestionPanel key={approval.id} request={approval} onDecision={handleApprovalDecision} /> : null}
              {/* 提问卡出现时只隐藏输入框，把纵向空间留给问题与对话；计划/浏览器/排队仍可见。 */}
              <AgentComposerDock
                projectId={chatProjectId}
                threadId={activeThread.threadId}
                plan={planSource?.plan ?? null}
                planActive={planSource ? isLocalAgentRunActive(planSource.status) : false}
                browserStatus={browserStatus}
                sendQueue={pendingQueueNode}
                onSelectThread={(threadId) => void openThreadById(threadId)}
                composer={approval?.kind === 'question' ? null : renderComposer(conversationPinnedToBottom ?? undefined)}
              />
            </div>
          </>
        ) : pendingDetail ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
              <AgentConversation
                detail={pendingDetail}
                projectPath={pendingDetail.summary.projectPath || (chatProject?.path ?? '')}
                approvalPending={false}
                pendingReply
                pendingMessageId={pendingDetail.messages[0]?.id ?? null}
                onPinnedToBottomChange={setConversationPinnedToBottom}
                followControllerRef={conversationFollowRef}
                onOpenAttachmentFile={handleOpenAttachmentFile}
                onOpenContextNote={handleOpenContextNote}
              />
            </div>
            <div className="px-6 pb-6 pt-3">
              <div className="mx-auto flex w-full max-w-[840px] flex-col gap-1.5 pb-2">
                <AgentBrowserPill threadId={activeThread?.threadId ?? null} status={browserStatus} />
                {pendingQueueNode}
              </div>
              {renderComposer(conversationPinnedToBottom ?? undefined)}
            </div>
          </>
        ) : activeThread ? (
          threadLoadingNode
        ) : hasStoredThreadOnEntry && !threadMemoryHydrated ? (
          threadLoadingNode
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col" onContextMenu={handleConversationContextMenu}>
              <AgentEmptyHero projectName={emptyProjectName} />
            </div>
            <div className="px-6 pb-6">{renderComposer()}</div>
          </>
        )}
      </main>

      {chatProjectId ? (
        <AgentWorkspaceSidebarFrame
          pane="agent-rail"
          side="right"
          defaultWidth={340}
          minWidth={280}
          // 右滑轨不设自身上限：可用宽度只由对话区的最小宽度（minRestWidth）决定。
          maxWidth={Number.POSITIVE_INFINITY}
          minRestWidth={560}
          restRef={conversationPaneRef}
          expandToken={railExpandToken}
          collapseToken={railCollapseToken}
          onCollapsedChange={setRailCollapsed}
          collapsedItems={(expand) => renderAgentRightRailCollapsedItems({ tab: railTab, requirementItems: openRequirementItems, turns: activeTurns, projectId: chatProjectId, shellSlots: projectShellSlots, onExpand: expand })}
          cardTitle={t('localAgent.rail.cardTitle')}
        >
          <AgentRightRail
            tab={railTab}
            onTabChange={setRailTab}
            projectId={chatProjectId}
            projectPath={chatProject?.path ?? ''}
            turns={activeTurns}
            selectedThreadId={activeThread?.threadId ?? null}
            modelId={modelId}
            dispatchBlockedHint={requirementsDispatchBlockedHint}
            onOpenThread={(threadId, targetProjectId) => {
              void openThreadById(threadId, targetProjectId)
            }}
            onOpenPage={handleOpenRequirementsPage}
            filesFocusRequest={filesFocusRequest}
            onFilesFocusConsumed={handleFilesFocusConsumed}
          />
        </AgentWorkspaceSidebarFrame>
      ) : null}
    </div>
  )

  const overlays = (
    <>
      <AgentCommandRulesDialog
        open={rulesDialogRunId !== null}
        items={rulesDialogRunId ? (commandRuleSuggestions[rulesDialogRunId] ?? EMPTY_COMMAND_SUGGESTIONS) : EMPTY_COMMAND_SUGGESTIONS}
        onSave={(rules) => {
          if (rulesDialogRunId) void handleSaveCommandRules(rulesDialogRunId, rules)
          rulesToastRunIdRef.current = rulesDialogRunId
          setRulesDialogRunId(null)
        }}
        onDismiss={() => {
          if (rulesDialogRunId) dismissCommandRuleSuggestions(rulesDialogRunId)
          rulesToastRunIdRef.current = rulesDialogRunId
          setRulesDialogRunId(null)
        }}
        onClose={() => {
          // 关弹窗但没保存：候选还在 store 里，把 toast 放回来，别让它变成拿不到的死数据。
          rulesToastRunIdRef.current = null
          setRulesDialogRunId(null)
        }}
      />
      <AgentCapabilitiesDialog open={capabilitiesOpen} onClose={() => setCapabilitiesOpen(false)} onOpenSettings={() => void window.electronAPI.navigateMainWindow('/settings/hooks')} />
      <AgentJournalDialog open={journalOpen} onClose={() => setJournalOpen(false)} entries={mergedDetail?.journal ?? []} /> <AgentContextDialog open={contextOpen} onClose={() => setContextOpen(false)} summary={mergedDetail?.summary ?? null} />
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
      {threadMenu ? (
        <AgentThreadContextMenu
          x={threadMenu.position.x}
          y={threadMenu.position.y}
          thread={threadMenu.thread}
          archived={Boolean(threadMenu.thread.archivedAt)}
          onClose={() => setThreadMenu(null)}
          onArchive={() => {
            void handleSetThreadArchived(threadMenu.thread, true)
          }}
          onRestore={() => {
            void handleSetThreadArchived(threadMenu.thread, false)
          }}
          onDelete={() => setDeleteTarget({ kind: 'thread', thread: threadMenu.thread })}
        />
      ) : null}
      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleteBusy) setDeleteTarget(null)
        }}
        onConfirm={handleConfirmDelete}
        ariaLabel={t('localAgent.delete.confirm')}
        title={deleteTarget?.kind === 'run' ? t('localAgent.delete.runTitle') : t('localAgent.delete.threadTitle')}
        description={deleteTarget?.kind === 'run' ? t('localAgent.delete.runDescription') : t('localAgent.delete.threadDescription')}
        confirmLabel={t('localAgent.delete.confirm')}
        confirmVariant="destructive"
        riskText={t('localAgent.delete.risk')}
        ackLabel={t('localAgent.delete.ack')}
        ackToken={deleteTarget ? (deleteTarget.kind === 'run' ? deleteTarget.summary.id : deleteTarget.thread.id).slice(0, 8) : undefined}
        busy={deleteBusy}
      />
      {projectMenu ? (
        <SessionProjectContextMenu
          project={projectMenu.project}
          activePane="agent"
          position={projectMenu.position}
          onClose={() => setProjectMenu(null)}
          onOpenRunTasks={() => setRunTasksProjectId(projectMenu.project.id)}
          {...(isGlobal
            ? {
                onOpenPane: (pane: string) => {
                  void window.electronAPI.navigateMainWindow(`/project/${projectMenu.project.id}/${pane}`)
                },
              }
            : {})}
        />
      ) : null}
      {runTasksProjectId ? <ProjectRunTasksDialog projectId={runTasksProjectId} onClose={closeRunTasksDialog} /> : null}
    </>
  )

  if (isGlobal) {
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
        {workspace}
        {overlays}
      </div>
    )
  }

  return (
    <ProjectPageShell
      title={chatProject ? projectDisplayName(chatProject) : t('common.workspace')}
      titleTooltip={chatProject?.path}
      onBack={goBack}
      activePane="agent"
      onPreloadPane={preloadProjectPane}
      onSelectPane={handleSelectPane}
      projectHeaderCollapsed={projectHeaderCollapsed}
      onProjectHeaderCollapsedChange={setProjectHeaderCollapsed}
      actions={fixedProjectId ? <ProjectHeaderActions projectId={fixedProjectId} /> : undefined}
      contentClassName="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden"
    >
      {workspace}
      {overlays}
    </ProjectPageShell>
  )
}
