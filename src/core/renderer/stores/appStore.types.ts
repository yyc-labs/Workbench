import type { AgentNativeQueueItem, AgentRuntimeAgentInfo, AgentRuntimeBroadcast, AgentRuntimeConnectionInfo, AgentRuntimeCreateSessionRequest, AgentRuntimeDebugQuery, AgentRuntimeDebugSnapshot, AgentRuntimeElicitationResponse, AgentRuntimeListQuery } from '../../shared/agentRuntime/runtimeApi'
import type { AgentAuthResult, AgentPromptInput, AgentPromptResult, AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../shared/agentRuntime/types'
import type { AiProviderPreset } from '../../shared/aiProviderPresets'
import type { ApprovalEvent, ApprovalRequest } from '../../shared/approval/types'
import type { BrowserPanelViewMode, BrowserPanelViewState } from '../../shared/browserPanel/types'
import type { BrowserPanelViewModeRules } from '../../shared/browserPanel/viewMode'
import type { CaptureCodeSnapshotRequest, CaptureCodeSnapshotResult, CodeSnapshotCompareResult, CodeSnapshotContentResult, CodeSnapshotReadFallback } from '../../shared/codeSnapshot/types'
import type { ElectronApi } from '../../shared/electronApi'
import type { LocalAgentCommandRule, LocalAgentCommandSuggestion } from '../../shared/localAgent/commandRules'
import type { LocalAgentCompressResult, LocalAgentConfig, LocalAgentErrorCode, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentImportResult, LocalAgentImportSource, LocalAgentOpenThreadRequest, LocalAgentRunDetail, LocalAgentUndoResult } from '../../shared/localAgent/types'
import type { RunTask, RunTaskCandidate, RunTaskConfigFile, RunTaskConfigReadResult, RunTaskProgressEvent } from '../../shared/runTasks'
import type { ShellPoolSlotSnapshot, ShellPoolTranscriptEntry } from '../../shared/shellPool'
import type { SystemToolId } from '../../shared/systemTools'
import type {
  AgentHookEnvelope,
  AgentHookGatewayStatus,
  AgentLogDetail,
  AgentLogSource,
  AgentLogSummary,
  AgentRuntimeAcpAgentConfig,
  AiCommitTaskSnapshot,
  AiCommitUndoCloseReason,
  AiCommitUndoResult,
  AiGatewayBindingResult,
  AiGatewayClientCli,
  AiGatewayConfig,
  AiGatewayLogEntry,
  AiGatewaySaveConfigResult,
  AiGatewayStatus,
  AiRuntimeProfile,
  AppCacheLocationConfig,
  AppCacheLocationInfo,
  AppConfig,
  BrowserAiConfig,
  BrowserAiConnectionTestResult,
  BrowserAiContextPreview,
  BrowserAiRunTaskPayload,
  BrowserAiSaveResultPayload,
  BrowserAiSaveTaskRecordPayload,
  BrowserAiSnapshot,
  BrowserAiTaskProgressEvent,
  BrowserAiTaskRecord,
  BrowserAiTaskRecordSummary,
  BrowserAiTaskResult,
  BrowserAiTaskStep,
  BrowserDataCleanupResult,
  BrowserDataMaintenanceInfo,
  Capability,
  ClaudeBashrcConfig,
  ClaudeRuntimeProfile,
  CodexEnvironmentScope,
  CodexGatewayBinding,
  CodexGatewayBindingResult,
  CodexGatewayBindingSaveInput,
  CodexSettingsInput,
  CodexSettingsSaveResult,
  CodexSettingsSnapshot,
  DocLinkLibraryFile,
  FilePreviewHistoryEntry,
  FloatingTerminalDock,
  FloatingTerminalPanelState,
  GitConflictFileRequest,
  GitConflictFileResult,
  GitFileDiffRequest,
  GitFileDiffResult,
  GitOperationRequest,
  GitOperationResult,
  GitRepositoryListResult,
  GitRepositorySnapshot,
  GitResolveConflictRequest,
  GitResolveConflictResult,
  GitSetFileStageRequest,
  GitSetFileStageResult,
  LearningCategory,
  LearningCreateCategoryPayload,
  LearningCreateNotePayload,
  LearningNote,
  LearningNoteSummary,
  LearningUpdateCategoryPayload,
  LearningUpdateNotePayload,
  ManagedProcessSnapshot,
  ProcessInfo,
  ProjectAccentKey,
  ProjectCodeExclusionsConfig,
  ProjectCodeFileDrawerState,
  ProjectCodeSession,
  ProjectDocLink,
  ProjectDocTagOption,
  ProjectFileAutoLoadDecision,
  ProjectFileContentSearchOptions,
  ProjectFileContentSearchResponse,
  ProjectFileExclusionsConfig,
  ProjectFileNode,
  ProjectFileReadResult,
  ProjectFileStatResult,
  ProjectFileTreeOptions,
  ProjectFileTreeResult,
  ProjectFileWriteImageResult,
  ProjectFileWriteResult,
  ProjectFolder,
  ProjectInfo,
  ProjectQuickFolder,
  ProjectTag,
  QuickAction,
  QuickActionCreateInput,
  QuickActionResult,
  QuickActionUpdateInput,
  QuickActionView,
  RuntimeDiagnostics,
  RuntimeEntry,
  RuntimeSessionInfo,
  SessionRuntime,
  SharedDocLink,
  SharedDocLinkGroup,
  Skill,
  SkillCategory,
  SkillCreateCategoryPayload,
  SkillCreatePayload,
  SkillSummary,
  SkillUpdateCategoryPayload,
  SkillUpdatePayload,
  StartupDefaultFilter,
  TerminalInventoryEvent,
  TerminalInventorySnapshot,
  TerminalStopAllResult,
  TmuxSessionInfo,
  TranscriptCaptureInitialText,
  TranscriptExternalImportPayload,
  TranscriptGatewayImportPayload,
  TranscriptImportedEvent,
  TranscriptImportPayload,
  TranscriptSession,
  TranscriptSessionSummary,
  TranscriptShareListResult,
  TranscriptShareStartPayload,
  TranscriptShareStartResult,
  TranscriptUpdatePayload,
  TranscriptViewerMode,
  TranscriptViewerRequest,
  UpsertSharedDocLinkInput,
} from '../../shared/types'
import type {
  Requirement,
  RequirementCreatePayload,
  RequirementDispatchPayload,
  RequirementDispatchResult,
  RequirementGenerateMetaRequest,
  RequirementGenerateMetaResult,
  RequirementGenerationSource,
  RequirementScheduleMode,
  RequirementStatus,
  RequirementSummary,
  RequirementUpdatePayload,
} from '../../shared/types/requirement'
import type { StartAgentDemoInput } from '../lib/agentDemo'
import type { BrowserPanelGeometry, BrowserPanelGroup, BrowserPanelMode, BrowserPanelRect, BrowserPanelTab, BrowserTabDropSide } from '../lib/browserPanelModel'
import type { BrowserSearchEngine } from '../lib/browserPanelSearch'
import type { RouteHistoryStack, RouteNavigationKind } from '../lib/routeHistoryStack'
import type { MarkdownDocumentCompatibility, MarkdownDocumentComplexity } from '../pages/file-preview/markdownDocumentTypes'
import type { FilePreviewActive, FilePreviewDisplayMode } from './appStore.filePreviewSlice'

/** 手动压缩的流式摘要进度；只用于界面预览。 */
export type AgentRuntimeCompressProgress = { projectId: string; threadId: string; content: string }

/** 请求级自动重连的界面状态：收到 retry 信号写入，链路恢复或终态时清除。 */
export type AgentRuntimeRetryState = { attempt: number; maxRetries: number; delayMs: number; errorCode: LocalAgentErrorCode /** 下一次重试的绝对时间（delayMs=0 时为 null）。 */; until: number | null }

export type AgentRuntimeSnapshotStatus = 'loading' | 'ready' | 'error'

declare global {
  interface Window {
    electronAPI: ElectronApi
  }
}

/**
 * 演示会话的排队条目（只演不跑）。
 *
 * 真实消息的排队已经落在主进程：统一调度器的 Turn（queue.json）与 native 的排队 run
 * （queued 快照），两个入口跨窗口、跨手机都看到同一份，所以这里不再有待发送消息模型。
 */
export interface AgentDemoQueueItem {
  id: string
  projectId: string
  threadId: string
  modelId: string
  prompt: string
  attachments?: LocalAgentImageAttachment[]
  files?: LocalAgentFileAttachment[]
  /** 浏览器标签 / 网页标注等上下文备注：只进模型提示。 */
  contextNotes?: import('../../shared/localAgent/types').LocalAgentContextNote[]
  createdAt: number
}

/** 本窗口提交排队项时留下的附件快照：主进程队列广播只带计数，卡片缩略图靠它补齐。 */
export interface AgentQueuePreview {
  attachments?: LocalAgentImageAttachment[]
  files?: LocalAgentFileAttachment[]
  contextNotes?: import('../../shared/localAgent/types').LocalAgentContextNote[]
}

/** 项目元信息一次性合并更新载荷（避免逐字段各发一次全量配置持久化）。 */
export interface ProjectMetaUpdate {
  customName?: string
  customType?: string
  color?: ProjectAccentKey
  folderId?: string
  tagIds: string[]
}

export interface AppState {
  isAppReady: boolean
  /** 工作区（projects/folders/tags）是否已从配置水合；未水合时 persistWorkspace 拒绝写盘。 */
  workspaceHydrated: boolean
  projects: ProjectInfo[]
  folders: ProjectFolder[]
  tags: ProjectTag[]
  processes: Record<string, ProcessInfo>
  terminalOutputs: Record<string, string>
  processUrls: Record<string, string[]>
  config: AppConfig
  searchQuery: string
  homeClassifierFilter: StartupDefaultFilter
  homeDefaultFilterApplied: boolean
  capability: Capability | null
  tmuxSessions: TmuxSessionInfo[]
  sessions: Record<string, SessionRuntime>
  runtimeEntries: Record<string, RuntimeEntry>
  runtimeModeSwitchCooldownUntil: number
  transcriptSummariesByProjectId: Record<string, TranscriptSessionSummary[]>
  transcriptSessions: Record<string, TranscriptSession>
  activeTranscriptIdByProjectId: Record<string, string | undefined>
  transcriptModeBySessionId: Record<string, TranscriptViewerMode | undefined>
  activeTranscriptReferenceIdBySessionId: Record<string, string | undefined>
  transcriptListStatusByProjectId: Record<string, 'idle' | 'loading' | 'ready' | 'error'>
  /** 代码引用快照正文缓存（按 refKey），见 pages/transcript/TranscriptReferencePanel.tsx。 */
  snapshotContentByKey: Record<string, CodeSnapshotContentResult>
  snapshotStatusByKey: Record<string, 'loading' | 'ready' | 'error'>
  snapshotCompareByKey: Record<string, CodeSnapshotCompareResult | undefined>
  requirementSummariesByProjectId: Record<string, RequirementSummary[]>
  requirementListStatusByProjectId: Record<string, 'idle' | 'loading' | 'ready' | 'error'>
  requirementDetails: Record<string, Requirement>
  activeRequirementIdByProjectId: Record<string, string | undefined>
  requirementError: string | null
  requirementBusyId: string | null
  browserAi: BrowserAiSnapshot | null
  browserAiProgress: BrowserAiTaskProgressEvent | null
  browserAiSteps: BrowserAiTaskStep[]
  browserAiTaskRecords: BrowserAiTaskRecordSummary[]
  browserAiTaskRecord: BrowserAiTaskRecord | null
  /** 内置浏览器面板（全局一层）：显隐、共享标签、最近访问与几何（全局一份）。 */
  browserPanelVisible: boolean
  /** 顶层浏览器卡片窗是否打开：打开时应用内面板让位，关闭后按 restoreVisible/原状态恢复。 */
  browserPanelCardOpen: boolean
  /** 面板是否「全屏查看」中：承载它的窗口进了系统全屏，面板铺满窗口只留自己的头部。 */
  browserPanelFullscreen: boolean
  /** 「只看网页」：在全屏之上再隐去面板头部/工具栏，整屏只剩网页（浏览器 F11 那种纯净感）。 */
  browserPanelImmersive: boolean
  browserPanelTabs: BrowserPanelTab[]
  browserPanelActiveTabId: string | null
  browserPanelHistory: string[]
  /** 新建标签页里用户固定的常用站点（可从当前标签选或手写）。 */
  browserPanelFavorites: string[]
  /** 地址栏搜索兜底引擎（百度 / 谷歌），header 上可切换，落 localStorage。 */
  browserPanelSearchEngine: BrowserSearchEngine
  /** 按域名记住的视图引擎选择（覆盖内置 BOSS 名单），落 localStorage 并跨窗口同步。 */
  browserPanelViewModeRules: BrowserPanelViewModeRules
  /** 正在切换视图引擎的标签 id（切换中禁用再次点击，防止竞态）。 */
  browserPanelSwitchingViewModeTabId: string | null
  /** 当前几何（全局一份，落 localStorage：形态 / 停靠宽度 / 悬浮宽高与位置）。 */
  browserPanelGeometry: BrowserPanelGeometry
  /** Code 页第三列槽位的视口矩形；不在 Code 页时为 null，面板退回悬浮。 */
  browserPanelDockRect: BrowserPanelRect | null
  /** 当前页面能不能停靠（Code 页且非窄视口）；不能时面板只能悬浮。 */
  browserPanelCanDock: boolean
  /** 停靠槽位是否处于零间距布局（componentGapDistance=0）。 */
  browserPanelDockFlush: boolean
  /** Agent 页右栏可用：浏览器由右栏 tab 内嵌承载，Ctrl+B 落到该 tab、全局悬浮面板在该页禁用。 */
  browserPanelRailDockAvailable: boolean
  /** 当前分组：'user' 或项目 id（看该项目的 Agent 标签）。 */
  browserPanelGroup: BrowserPanelGroup
  /** 各标签的视图运行态（地址/标题/前进后退/加载状态），由主进程事件回填。 */
  browserPanelViewStates: Record<string, BrowserPanelViewState>
  /** 「聚焦」跟随的会话：Agent 在该会话的标签上操作时，面板自动切到对应标签；用户手动切页即取消。 */
  browserPanelFocusThreadId: string | null
  /**
   * 独立窗是为了看哪个会话干活打开的：该会话运行结束后自动关窗取回（视图回 rail/面板）。
   * null = 本次开窗与 Agent 运行无关（全局快捷键 / 浏览器自己的页面），不自动收回。
   */
  browserPanelCardAgentThreadId: string | null
  /** 网页标注：按标签分组的标注列表（会话级，不落盘）。 */
  browserPanelAnnotations: Record<string, import('../../shared/browserPanel/annotation').BrowserPanelAnnotation[]>
  /** 正在标注模式的标签：null 表示没在标注。 */
  browserPanelAnnotatingTabId: string | null
  /** 浏览器下载记录（会话级，主进程事件回填；进行中含实时进度）。 */
  browserPanelDownloads: import('../../shared/browserPanel/types').BrowserPanelDownloadEvent[]
  applyBrowserPanelDownload: (download: import('../../shared/browserPanel/types').BrowserPanelDownloadEvent) => void
  syncBrowserPanelDownloads: (downloads: import('../../shared/browserPanel/types').BrowserPanelDownloadEvent[]) => void
  clearFinishedBrowserPanelDownloads: () => void
  /** 页面里采集到一条标注（主进程事件回填）或列表操作。 */
  addBrowserPanelAnnotation: (annotation: import('../../shared/browserPanel/annotation').BrowserPanelAnnotation) => void
  removeBrowserPanelAnnotation: (tabId: string, annotationId: string) => void
  /** 主进程改了一条标注（页内气泡里改备注）：用新对象覆盖本地镜像。 */
  updateBrowserPanelAnnotation: (annotation: import('../../shared/browserPanel/annotation').BrowserPanelAnnotation) => void
  /** 只改本地列表（主进程已经删了，例如另一个窗口删的）：不再回打 IPC，避免死循环。 */
  dropBrowserPanelAnnotation: (tabId: string, annotationId: string) => void
  clearBrowserPanelAnnotations: (tabId: string) => void
  setBrowserPanelAnnotatingTabId: (tabId: string | null) => void
  /** 开启聚焦跟随（通常由浏览器条上的「聚焦」触发），tabId 给出时立即切到该标签。 */
  startBrowserPanelFocus: (threadId: string, tabId?: string | null) => void
  stopBrowserPanelFocus: () => void
  /** Agent 操作标签（主进程广播）：按当前聚焦会话决定是否跟随切换。 */
  applyBrowserPanelAgentActivity: (activity: { tabId: string; threadId?: string }) => void
  /**
   * 在独立浏览器窗按 Agent 视口 1:1 查看某标签（非置顶）。
   * 该会话正在运行时记下标记，运行结束自动取回（关窗）。
   */
  openAgentTabInBrowserCard: (tabId: string, options?: { chromeHeight?: number }) => void
  toggleBrowserPanel: () => void
  setBrowserPanelVisible: (visible: boolean) => void
  /** 意图：把承载面板的窗口切到系统全屏（真实状态由窗口事件回填）。 */
  setBrowserPanelFullscreen: (fullscreen: boolean) => void
  /** 主进程推来的窗口真实全屏状态：只镜像，不再回打 IPC；退出全屏同时清掉无头部态。 */
  syncBrowserPanelFullscreen: (fullscreen: boolean) => void
  /** 「只看网页」开关（纯渲染层状态），只在全屏时生效。 */
  setBrowserPanelImmersive: (immersive: boolean) => void
  /** 卡片窗开关（主进程广播）：打开时收应用内面板，关闭时按参数/原状态恢复。 */
  applyBrowserPanelCardState: (event: { open: boolean; restoreVisible?: boolean }) => void
  /** 另一个窗口改了标签/分组/最近访问（localStorage 共享）：重新读入本窗口 store。 */
  syncBrowserPanelStoreFromStorage: () => void
  /** 在面板里打开地址（复用当前标签；newTab=true 开新标签）。allowFile 用于「最近访问」本地文件页。 */
  openBrowserUrlInPanel: (url: string, options?: { newTab?: boolean; allowFile?: boolean }) => void
  openBrowserPanelTab: (url?: string, meta?: { owner?: 'user' | 'agent'; projectId?: string; scopeId?: string; threadId?: string }, options?: { allowFile?: boolean }) => void
  closeBrowserPanelTab: (tabId: string) => void
  /** 关闭某个胶囊（分组）下的全部标签。 */
  closeBrowserPanelGroupTabs: (group: BrowserPanelGroup) => void
  setBrowserPanelGroup: (group: BrowserPanelGroup) => void
  applyBrowserPanelViewState: (state: BrowserPanelViewState) => void
  removeBrowserPanelViewState: (tabId: string) => void
  /** 主进程建好 Agent / target=_blank 标签后回填到标签条。 */
  upsertBrowserPanelTabRecord: (tab: import('../../shared/browserPanel/types').BrowserPanelTabRecord) => void
  removeBrowserPanelTabRecord: (tabId: string) => void
  /** 面包屑/外链入口：切到标签并让它成为面板分组里的活动页。 */
  revealBrowserPanelTab: (tabId: string) => void
  setActiveBrowserPanelTab: (tabId: string) => void
  updateBrowserPanelTab: (tabId: string, patch: { url?: string; title?: string }, options?: { recordHistory?: boolean }) => void
  /** 删除单条最近访问记录。 */
  removeBrowserPanelHistoryEntry: (url: string) => void
  /** 添加常用站点，返回是否添加成功。 */
  addBrowserPanelFavorite: (url: string) => boolean
  /** 移除常用站点。 */
  removeBrowserPanelFavorite: (url: string) => void
  /** 标签条内拖拽排序。 */
  reorderBrowserPanelTab: (tabId: string, targetId: string, side: BrowserTabDropSide) => void
  /** 切换地址栏兜底搜索引擎（header 切换 + 跨窗口同步）。 */
  setBrowserPanelSearchEngine: (engine: BrowserSearchEngine) => void
  /** 切换当前标签的视图引擎（会重载页面，并按域名记住选择）。 */
  setBrowserPanelTabViewMode: (tabId: string, mode: BrowserPanelViewMode) => Promise<boolean>
  /** 单独设置某域名的视图引擎规则（跨窗口同步）。 */
  setBrowserPanelDomainViewMode: (hostname: string, mode: BrowserPanelViewMode) => void
  setBrowserPanelMode: (mode: BrowserPanelMode) => void
  setBrowserPanelDockWidth: (width: number) => void
  setBrowserPanelFloatRect: (rect: BrowserPanelRect) => void
  setBrowserPanelDockRect: (rect: BrowserPanelRect | null) => void
  setBrowserPanelCanDock: (canDock: boolean) => void
  setBrowserPanelDockFlush: (flush: boolean) => void
  setBrowserPanelRailDockAvailable: (available: boolean) => void
  localAgentConfig: LocalAgentConfig
  /** 项目命令免问规则（key = projectId）：与项目内 `.yworkbench/local-agent/command-rules.json` 对齐。 */
  localAgentCommandRules: LocalAgentCommandRule[]
  localAgentCommandRulesFile: string
  localAgentCommandRulesProjectId: string | null
  /** 演示会话的排队条目（只演不跑）：key = `${projectId}:${threadId}`。 */
  agentDemoQueue: Record<string, AgentDemoQueueItem[]>
  /**
   * 本窗口提交排队项时的附件快照：key = operationId。
   * 主进程队列广播只带正文与附件计数（图片本体留在主进程待派发），缩略图靠这份补齐；条目离开队列即清。
   */
  agentQueuePreviews: Record<string, AgentQueuePreview>
  // ── Agent Runtime（统一会话模型） ──────────────────────────
  agentRuntimeAgents: AgentRuntimeAgentInfo[]
  agentRuntimeAgentsLoading: boolean
  /** 自定义 ACP Agent（agent_servers.json 内容与路径），设置页直接编辑该文件。 */
  agentRuntimeCustomAgents: AgentRuntimeAcpAgentConfig[]
  agentRuntimeCustomAgentsPath: string
  agentRuntimeSessions: AgentSessionMeta[]
  agentRuntimeSessionsLoaded: boolean
  agentRuntimeSessionsLoading: boolean
  /** 会话目录分页游标，按 scope（global / project:<id>）隔离，避免全局与各项目翻页互相覆盖。 */
  agentRuntimeSessionsCursors: Record<string, string | null>
  /** 当前打开的会话（sessionRefKey）；页面据此选择快照。 */
  agentRuntimeActiveKey: string | null
  agentRuntimeSnapshots: Record<string, AgentThreadSnapshot>
  agentRuntimeSnapshotStatus: Record<string, AgentRuntimeSnapshotStatus>
  /** native 项目级排队项：实体在 LocalAgentService，按项目缓存。 */
  agentRuntimeNativeQueue: Record<string, AgentNativeQueueItem[]>
  /** 已应用事件的最大 seq：断线续传与事件去重的客户端水位。 */
  agentRuntimeLastSeq: Record<string, number>
  /** native 手动压缩的流式摘要进度；只用于预览，压缩结束即清空。 */
  agentRuntimeCompressProgress: AgentRuntimeCompressProgress | null
  /** native 请求级自动重连状态（key = `${projectId}:${threadId}`）；只在运行中短暂存在。 */
  agentRuntimeRetryByThread: Record<string, AgentRuntimeRetryState>
  /** 尚未确认的「以后不再询问」候选（key = runId）：run 结束后在对话末尾提示保存。 */
  agentRuntimeCommandSuggestions: Record<string, LocalAgentCommandSuggestion[]>
  agentRuntimeDebug: AgentRuntimeDebugSnapshot | null
  agentRuntimeDebugLoading: boolean
  /** 设置 → ACP 的运行中进程列表（按最近活动倒序）。 */
  agentRuntimeConnections: AgentRuntimeConnectionInfo[]
  agentRuntimeConnectionsLoading: boolean
  agentRuntimeError: string | null
  /** 未看过的完成运行：key = `${projectId}:${threadId}`，value = runId 列表（按会话收纳）。 */
  agentUnreadRunsByThread: Record<string, string[]>
  markAgentRunUnread: (threadKey: string, runId: string) => void
  clearAgentUnreadThread: (threadKey: string) => void
  /** 独立 Agents 窗口待消费的跳转目标（审批/提问 toast 由主进程路由过来）。 */
  pendingAgentOpenThread: LocalAgentOpenThreadRequest | null
  requestAgentOpenThread: (target: LocalAgentOpenThreadRequest) => void
  consumeAgentOpenThread: () => LocalAgentOpenThreadRequest | null
  approvalRequests: ApprovalRequest[]
  approvalsLoaded: boolean
  agentDemoDetail: LocalAgentRunDetail | null
  skills: SkillSummary[]
  skillCategories: SkillCategory[]
  selectedSkill: Skill | null
  skillsLoading: boolean
  filePreviewHistory: FilePreviewHistoryEntry[]
  filePreviewActive: FilePreviewActive | null
  filePreviewValue: string
  filePreviewMode: FilePreviewDisplayMode
  filePreviewDirty: boolean
  filePreviewCompatibility: MarkdownDocumentCompatibility | null
  filePreviewComplexity: MarkdownDocumentComplexity | null
  filePreviewLoading: boolean
  filePreviewSaving: boolean
  filePreviewError: string | null
  filePreviewConflict: boolean
  loadFilePreviewHistory: () => Promise<void>
  openFilePreview: (filePath: string, options?: { refreshHistory?: boolean }) => Promise<void>
  reloadFilePreview: () => Promise<void>
  setFilePreviewValue: (value: string) => void
  setFilePreviewMode: (mode: FilePreviewDisplayMode) => void
  saveFilePreview: () => Promise<void>
  removeFilePreviewHistory: (filePath: string) => Promise<void>
  clearFilePreviewHistory: () => Promise<void>
  sharedDocLinkGroups: SharedDocLinkGroup[]
  sharedDocLinks: SharedDocLink[]
  docLinkLibraryLoaded: boolean
  docLinkLibraryError: string | null
  loadDocLinkLibrary: () => Promise<void>
  createDocLinkGroup: (name: string) => Promise<void>
  renameDocLinkGroup: (groupId: string, name: string) => Promise<void>
  removeDocLinkGroup: (groupId: string) => Promise<void>
  upsertSharedDocLink: (input: UpsertSharedDocLinkInput) => Promise<DocLinkLibraryFile | null>
  removeSharedDocLink: (linkId: string) => Promise<void>
  reorderSharedDocLinks: (groupId: string, orderedLinkIds: string[]) => Promise<void>
  setSharedDocLinkSecret: (linkId: string, secret: string) => Promise<void>
  clearSharedDocLinkSecret: (linkId: string) => Promise<void>
  getSharedDocLinkSecret: (linkId: string) => Promise<string | null>
  setProjectSharedDocLinkGroups: (projectId: string, groupIds: string[]) => Promise<void>

  quickActions: QuickActionView[]
  quickActionsLoading: boolean
  loadQuickActions: () => Promise<void>
  createQuickAction: (input: QuickActionCreateInput) => Promise<QuickAction>
  updateQuickAction: (id: string, input: QuickActionUpdateInput) => Promise<QuickAction>
  deleteQuickAction: (id: string) => Promise<boolean>
  executeQuickAction: (request: { id: string } | { spec: QuickActionCreateInput['action'] }) => Promise<QuickActionResult>
  /** 组内拖拽排序：orderedIds 为该组排序后的完整 id 序列，逐条落盘变更项。 */
  reorderQuickActionGroup: (group: QuickActionView['group'], orderedIds: string[]) => Promise<void>
  createQuickActionDesktopShortcut: (id: string) => Promise<string>
  removeQuickActionDesktopShortcut: (id: string) => Promise<boolean>

  loadConfig: () => Promise<void>
  setTheme: (theme: AppConfig['theme']) => Promise<void>
  setLocale: (locale: NonNullable<AppConfig['locale']>) => Promise<void>
  setLaunchOnLogin: (enabled: boolean) => Promise<void>
  setLaunchOnLoginDisplayMode: (mode: NonNullable<AppConfig['launchOnLoginDisplayMode']>) => Promise<void>
  setCloseWindowBehavior: (behavior: NonNullable<AppConfig['closeWindowBehavior']>) => Promise<void>
  setCodeFileExclusions: (exclusions: ProjectFileExclusionsConfig) => Promise<void>
  setCodeTreeAutoLoadFileLimit: (limit: number) => Promise<void>
  setGitChangedFilesLimit: (limit: number) => Promise<void>
  setFilePreviewLimits: (limits: Partial<Pick<AppConfig, 'imagePreviewLimitMb' | 'pdfPreviewLimitMb' | 'audioPreviewLimitMb' | 'videoPreviewLimitMb' | 'docxPreviewLimitMb'>>) => Promise<void>
  setCacheLocation: (cacheLocation: AppCacheLocationConfig) => Promise<void>
  setAiEnvironmentConfig: (aiEnvironment: NonNullable<AppConfig['aiEnvironment']>) => Promise<void>
  setRuntimeLauncherScript: (scriptPath: string) => Promise<void>
  setRuntimeKeepAliveOnQuit: (enabled: boolean) => Promise<void>
  setSystemToolPath: (id: SystemToolId, path?: string) => Promise<void>
  setAiCommitConfig: (aiCommit: NonNullable<AppConfig['aiCommit']>) => Promise<void>
  setAiProviderPresets: (presets: AiProviderPreset[]) => Promise<void>
  setAiRuntimeProfiles: (profiles: AiRuntimeProfile[], activeProfileId: string) => Promise<void>
  loadCodexSettings: () => Promise<CodexSettingsSnapshot>
  saveCodexSettings: (payload: CodexSettingsInput) => Promise<CodexSettingsSnapshot>
  saveCodexGatewayBinding: (payload: CodexGatewayBindingSaveInput) => Promise<CodexGatewayBindingResult>
  setAgentLogConfig: (agentLogs: NonNullable<AppConfig['agentLogs']>) => Promise<void>
  setAgentHookConfig: (agentHooks: NonNullable<AppConfig['agentHooks']>) => Promise<void>
  setShortcutPreferences: (shortcutPreferences: NonNullable<AppConfig['shortcutPreferences']>) => Promise<void>
  setRequirementDispatchDefaultAgent: (agent: string) => Promise<void>
  setClaudeRuntimeProfiles: (profiles: ClaudeRuntimeProfile[], activeProfileId: string) => Promise<void>
  setDocLinkTags: (tags: ProjectDocTagOption[]) => Promise<void>
  initApp: () => Promise<void>
  addProject: (dirPath: string) => Promise<void>
  addProjects: (dirPaths: string[]) => Promise<void>
  removeProject: (projectId: string) => Promise<void>
  startProject: (projectId: string, commandOverride?: string, processId?: string, useWsl?: boolean, cwdOverride?: string, runStartupModeOverride?: 'silent' | 'terminal') => Promise<boolean>
  stopProject: (projectId: string) => Promise<void>
  /** 终端集合面板（Ctrl+J）：面板几何与显隐（持久化进 config.floatingPanel）。 */
  floatingPanel: FloatingTerminalPanelState
  /** 主进程进程清单快照（terminal:inventory-snapshot / terminal:inventory-changed），由全局订阅增量维护。 */
  terminalInventory: ManagedProcessSnapshot[]
  /** 清单版本号：与主进程 inventoryRevision 同步，用于丢弃旧快照/乱序事件。 */
  terminalInventoryRevision: number
  /** 乐观关闭中、等待主进程 remove 确认的 key（会话内，不持久化）；confirm 前对快照/upsert 不可见。 */
  closingTerminalKeys: string[]
  /** 集合面板当前选中的项目 tab。 */
  collectionActiveProjectId: string | null
  /** 集合面板当前激活的进程 key；null 时组件回落到该项目第一个终端。 */
  collectionActiveKey: string | null
  /** 乐观占位：已分配 key 但主进程清单尚未收录的启动中终端（会话内，不持久化）。 */
  collectionPendingTerminals: { processKey: string; projectId: string; title: string }[]
  /** 是否展示 ::toolbox 进程（会话内有效，不持久化）。 */
  collectionShowToolbox: boolean
  /** 跨页面聚焦请求：集合面板消费后清空（不持久化）。 */
  pendingTerminalFocus: { projectId: string; processKey: string } | null
  /** Ctrl+J 浮层当前实际显示的终端 key（浮层隐藏/卸载时为 null）：代码页页内终端据此让出 pty 尺寸驱动。 */
  collectionDisplayedProcessKey: string | null
  setCollectionDisplayedProcessKey: (processKey: string | null) => void
  /** Agent shell pool slots (main-process persistent shells), keyed by slot key. */
  shellPoolSlots: Record<string, ShellPoolSlotSnapshot>
  /** Read-only mirror transcript per slot (bounded, not persisted). */
  shellPoolTranscripts: Record<string, ShellPoolTranscriptEntry[]>
  applyShellPoolSnapshot: (slots: readonly ShellPoolSlotSnapshot[]) => void
  applyShellPoolEvent: (event: import('../../shared/shellPool').ShellPoolEvent) => void
  stopAgentShellSlot: (slotKey: string) => Promise<void>
  /** 写入整份清单快照；revision 缺省时无条件应用（向后兼容），否则仅接受更新版本。 */
  /** 应用整份清单快照（带版本守卫 + closing key 过滤）。 */
  applyTerminalInventorySnapshot: (snapshot: TerminalInventorySnapshot) => void
  /** 应用主进程推送的清单增量事件（upsert/remove），带版本守卫与 closing 竞态防护。 */
  applyTerminalInventoryEvent: (event: TerminalInventoryEvent) => void
  /** 乐观关闭：立即从清单/占位移除该 key 并进入 closing 组，等待主进程 remove 确认。 */
  requestTerminalClose: (processKey: string) => void
  /** closing key 放行：remove 确认或自愈超时。 */
  releaseClosingKey: (processKey: string) => void
  /**
   * 集合面板开关：可见 → 整体隐藏（会话保活，可在 设置 → 日志 查看）；隐藏 → 唤醒。
   * contextProjectId 为项目路由上下文（`/project/:projectId`）：唤醒时定位到该项目，无终端则直接新建。
   */
  toggleTerminalCollection: (contextProjectId?: string) => Promise<void>
  /** 显示面板并聚焦指定项目的指定进程（processKey 为空则只定位项目）。 */
  revealTerminal: (projectId: string, processKey?: string) => void
  setCollectionActiveProject: (projectId: string) => void
  setCollectionActiveKey: (processKey: string) => void
  setCollectionShowToolbox: (visible: boolean) => void
  /**
   * 给指定项目新建交互 shell 终端（processKey = `${projectId}::float::<n>`）。
   * 默认唤起并聚焦 Ctrl+J 集合面板；传 `{ reveal: false }` 时不改变集合面板显隐（代码页页内终端用），
   * `onProcessKeyAllocated` 在 key 分配后、pty 启动前回调，便于调用方立刻展示占位。
   * 返回创建的 processKey；启动失败返回 null。
   */
  addCollectionTerminal: (projectId: string, cwd: string, options?: { reveal?: boolean; onProcessKeyAllocated?: (processKey: string) => void }) => Promise<string | null>
  /** 重命名终端；空标题删除覆盖条目并回落默认 title。 */
  renameTerminal: (projectId: string, processKey: string, title: string) => void
  /** 提交项目内终端展示顺序（拖拽排序）；立即持久化。 */
  reorderCollectionTerminals: (projectId: string, orderedKeys: string[]) => void
  /** 按 kind 分发停止逻辑；toolbox 与解析失败忽略。 */
  stopCollectionTerminal: (projectId: string, processKey: string) => void
  /** 一键停止全部项目全部终端（当前清单内的非 toolbox 进程）。 */
  stopAllCollectionTerminals: () => void
  /** 停止指定项目的全部终端（清单内非 toolbox + 启动中占位）。 */
  stopProjectTerminals: (projectId: string) => void
  setFloatingPanelDock: (dock: FloatingTerminalDock) => void
  setFloatingPanelSizeRatio: (sizeRatio: number) => void
  /** 右侧终端列表宽度（px，clamp [160, 360]），拖动分隔线时调用。 */
  setFloatingPanelListWidth: (listWidth: number) => void
  /** 右侧终端列表折叠态（双击拖拽分隔线/点击折叠轨切换）；立即持久化。 */
  setFloatingPanelListCollapsed: (listCollapsed: boolean) => void
  requestProjectTerminalFocus: (projectId: string, processKey: string) => void
  consumePendingTerminalFocus: () => { projectId: string; processKey: string } | null
  runTaskConfigs: Record<string, RunTaskConfigFile | null>
  runTaskStates: Record<string, RunTaskProgressEvent['tasks']>
  loadRunTaskConfig: (projectId: string, projectPath: string) => Promise<RunTaskConfigReadResult>
  saveRunTaskConfig: (projectId: string, projectPath: string, tasks: RunTask[], scanDirectories?: string[]) => Promise<RunTaskConfigReadResult>
  /** Reload the cached config after the project's run-task config file changed on disk. */
  handleRunTaskConfigChanged: (projectPath: string) => Promise<void>
  detectRunTaskCandidates: (projectPath: string, scanDirectories?: string[]) => Promise<RunTaskCandidate[]>
  startRunTask: (projectId: string, projectPath: string, task: RunTask) => Promise<boolean>
  startAllRunTasks: (projectId: string, projectPath: string) => Promise<{ started: boolean; error?: string }>
  stopRunTask: (projectId: string, taskId: string) => Promise<boolean>
  stopAllRunTasks: (projectId: string) => Promise<boolean>
  updateRunTaskStates: (event: RunTaskProgressEvent) => void
  /** Adopt scheduler-side run task states; settles stale active entries (missed progress events). */
  reconcileRunTaskStates: () => Promise<void>
  /** Global "Docker is not running — start it?" prompt visibility. */
  dockerPrompt: boolean
  requestDockerLaunch: (projectPath: string, tasks: RunTask[]) => Promise<boolean>
  cancelDockerLaunch: () => void
  confirmDockerLaunch: () => Promise<void>
  loadRuntimeEntries: () => Promise<void>
  appendOutput: (projectId: string, data: string) => void
  clearOutput: (projectId: string) => void
  updateProcessStatus: (projectId: string, status: string) => void
  handleProcessExit: (projectId: string, code: number | null) => void
  sendInput: (projectId: string, data: string) => void
  setSearchQuery: (query: string) => void
  setHomeClassifierFilter: (filter: StartupDefaultFilter) => void
  /** 把首页标签切回启动默认标签（默认指向的文件夹/标签已删除时退回「全部」），同时清空搜索词。 */
  resetHomeToStartupDefault: () => void
  markHomeDefaultFilterApplied: () => void
  loadBrowserAi: () => Promise<BrowserAiSnapshot>
  saveBrowserAiConfig: (config: BrowserAiConfig) => Promise<BrowserAiSnapshot>
  startBrowserAi: () => Promise<BrowserAiSnapshot>
  stopBrowserAi: () => Promise<BrowserAiSnapshot>
  testBrowserAiConnection: () => Promise<BrowserAiConnectionTestResult>
  openBrowserAiLogin: () => Promise<BrowserAiSnapshot>
  composeBrowserAiPreview: (payload: BrowserAiRunTaskPayload) => Promise<BrowserAiContextPreview>
  runBrowserAiTask: (payload: BrowserAiRunTaskPayload) => Promise<BrowserAiTaskResult>
  cancelBrowserAiTask: () => Promise<BrowserAiSnapshot>
  saveBrowserAiResult: (payload: BrowserAiSaveResultPayload) => Promise<LearningNote>
  loadBrowserAiTaskRecords: () => Promise<BrowserAiTaskRecordSummary[]>
  loadBrowserAiTaskRecord: (recordId: string) => Promise<BrowserAiTaskRecord | null>
  saveBrowserAiTaskRecord: (payload: BrowserAiSaveTaskRecordPayload) => Promise<BrowserAiTaskRecord>
  deleteBrowserAiTaskRecord: (recordId: string) => Promise<boolean>
  loadLocalAgentConfig: () => Promise<LocalAgentConfig>
  saveLocalAgentConfig: (config: LocalAgentConfig) => Promise<LocalAgentConfig>
  importLocalAgentModels: (source: LocalAgentImportSource) => Promise<LocalAgentImportResult>
  loadAgentRuntimeAgents: (force?: boolean) => Promise<AgentRuntimeAgentInfo[]>
  /** 读取 agent_servers.json 快照（文件被手改时由主进程事件触发重载）。 */
  loadAgentRuntimeCustomAgents: () => Promise<void>
  /** merge：只把结果并入现有目录，不替换、不动分页游标（后台补拉远端会话/单项目会话时用）。 */
  /** scopeKey：分页游标归属的作用域（global / project:<id>）；显式 cursor 用于深链逐页查找，不写回 scope 游标。 */
  loadAgentRuntimeSessions: (query?: Partial<AgentRuntimeListQuery> & { append?: boolean; merge?: boolean; scopeKey?: string }) => Promise<string | null>
  loadAgentRuntimeRemoteSessions: (agentId: string, projectId: string | null) => Promise<void>
  openAgentRuntimeSession: (ref: AgentSessionRef) => Promise<void>
  refreshAgentRuntimeSession: (ref: AgentSessionRef) => Promise<void>
  closeAgentRuntimeSession: (key?: string) => void
  createAgentRuntimeSession: (input: AgentRuntimeCreateSessionRequest) => Promise<AgentThreadSnapshot>
  /** 预热 ACP 连接：只建立/复用进程，不建会话、不加载历史。 */
  warmAgentRuntimeConnection: (agentId: string, projectId: string | null) => Promise<boolean>
  loadAgentRuntimeConnections: () => Promise<AgentRuntimeConnectionInfo[]>
  stopAgentRuntimeConnection: (connectionId: string) => Promise<boolean>
  /** operationId 缺省时由 store 生成。 */
  sendAgentRuntimePrompt: (ref: AgentSessionRef, input: Omit<AgentPromptInput, 'operationId'> & { operationId?: string }) => Promise<AgentPromptResult>
  cancelAgentRuntimeTurn: (ref: AgentSessionRef) => Promise<void>
  removeAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => Promise<boolean>
  promoteAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => Promise<boolean>
  /** 拖拽排序：targetOperationId 为空即置顶。 */
  reorderAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string, targetOperationId: string | null) => Promise<boolean>
  /** 重试停在队列里的条目（派发前被拒 / 送达未知）。 */
  retryAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => Promise<boolean>
  /** 队列卡里的「插话」：把排队中的这条直接注入当前轮。 */
  injectAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => Promise<AgentPromptResult>
  loadAgentRuntimeNativeQueue: (projectId: string) => Promise<AgentNativeQueueItem[]>
  resolveAgentRuntimeUnknown: (ref: AgentSessionRef, operationId: string) => Promise<void>
  archiveAgentRuntimeSession: (ref: AgentSessionRef, archived: boolean) => Promise<{ ok: boolean; error?: string }>
  renameAgentRuntimeSession: (ref: AgentSessionRef, title: string) => Promise<{ ok: boolean; error?: string }>
  /** native 专属：撤销一轮（成功后统一快照由主进程重读并广播）。 */
  undoAgentRuntimeNativeRun: (projectId: string, threadId: string, runId: string) => Promise<LocalAgentUndoResult>
  /** native 专属：压缩会话上下文（成功后统一快照由主进程重读并广播）。 */
  compressAgentRuntimeNativeContext: (projectId: string, threadId: string) => Promise<LocalAgentCompressResult>
  setAgentRuntimeMode: (ref: AgentSessionRef, modeId: string) => Promise<void>
  setAgentRuntimeModel: (ref: AgentSessionRef, modelId: string) => Promise<void>
  setAgentRuntimeConfigOption: (ref: AgentSessionRef, optionId: string, value: unknown) => Promise<void>
  /** 新对话首连前改模式/模型：只落偏好，不建会话。 */
  setAgentRuntimePreference: (agentId: string, preference: { modeId?: string; modelId?: string }) => Promise<void>
  authenticateAgentRuntime: (agentId: string, projectId: string | null, methodId: string) => Promise<AgentAuthResult>
  respondAgentRuntimeElicitation: (input: AgentRuntimeElicitationResponse) => Promise<void>
  loadAgentRuntimeDebug: (query?: AgentRuntimeDebugQuery) => Promise<void>
  applyAgentRuntimeBroadcast: (payload: AgentRuntimeBroadcast) => void
  enqueueAgentDemoMessage: (message: AgentDemoQueueItem) => void
  /** 拖动排序：把 fromId 移到 toId 所在位置（仅演示队列）。 */
  moveAgentDemoMessage: (key: string, fromId: string, toId: string) => void
  removeAgentDemoMessage: (key: string, id: string) => void
  /** 记下本窗口排队项的附件，供队列卡显示缩略图；条目离开队列时清掉。 */
  rememberAgentQueuePreview: (operationId: string, preview: AgentQueuePreview) => void
  forgetAgentQueuePreview: (operationId: string) => void
  loadLocalAgentCommandRules: (projectId: string) => Promise<LocalAgentCommandRule[]>
  addLocalAgentCommandRules: (projectId: string, rules: LocalAgentCommandRule[]) => Promise<LocalAgentCommandRule[]>
  removeLocalAgentCommandRule: (projectId: string, pattern: string) => Promise<LocalAgentCommandRule[]>
  dismissAgentRuntimeCommandSuggestions: (runId: string) => void
  loadApprovals: () => Promise<ApprovalRequest[]>
  respondApproval: (id: string, approved: boolean, remember?: boolean, answers?: string[][], supplement?: string) => Promise<boolean>
  applyApprovalEvent: (event: ApprovalEvent) => void
  startAgentDemo: (input: StartAgentDemoInput) => void
  exitAgentDemo: () => void
  loadSkills: () => Promise<SkillSummary[]>
  loadSkillCategories: () => Promise<SkillCategory[]>
  loadSkill: (skillId: string) => Promise<Skill | null>
  createSkill: (payload: SkillCreatePayload) => Promise<Skill>
  updateSkill: (payload: SkillUpdatePayload) => Promise<Skill>
  deleteSkill: (skillId: string) => Promise<boolean>
  createSkillCategory: (payload: SkillCreateCategoryPayload) => Promise<SkillCategory[]>
  updateSkillCategory: (payload: SkillUpdateCategoryPayload) => Promise<SkillCategory[]>
  deleteSkillCategory: (categoryId: string) => Promise<SkillCategory[]>
  togglePin: (projectId: string) => void
  updateLastOpened: (projectId: string) => void
  clearProjectLastOpened: (projectId: string) => Promise<void>
  clearProcessUrl: (projectId: string) => void
  loadTmuxSessions: () => Promise<void>
  syncManagedProcesses: () => Promise<void>
  rehydrateProcessUrlsFromStorage: () => void
  refreshSessions: () => Promise<void>
  refreshRuntimeState: (mode?: 'sessions' | 'all') => Promise<void>
  importTranscript: (payload: TranscriptImportPayload) => Promise<TranscriptSession | null>
  importCurrentProcessOutputTranscript: (projectId: string, title?: string) => Promise<TranscriptSession | null>
  loadProjectTranscripts: (projectId: string) => Promise<void>
  rescanTranscriptFiles: (projectId?: string) => Promise<void>
  loadTranscriptSession: (projectId: string, transcriptId: string) => Promise<TranscriptSession | null>
  openTranscript: (request: TranscriptViewerRequest) => Promise<void>
  upsertTranscriptSession: (session: TranscriptSession, options?: { activate?: boolean; initialMode?: TranscriptViewerMode }) => void
  openTranscriptReference: (sessionId: string, referenceId: string) => void
  closeTranscriptReference: (sessionId: string) => void
  setTranscriptMode: (sessionId: string, mode: TranscriptViewerMode) => void
  removeTranscriptSession: (projectId: string, transcriptId: string) => Promise<void>
  loadSnapshotContent: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotContentResult | null>
  refreshSnapshotContent: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotContentResult | null>
  compareSnapshotWithLive: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotCompareResult | null>
  closeSnapshotCompare: (refKey: string) => void
  backfillSnapshot: (request: CaptureCodeSnapshotRequest) => Promise<CaptureCodeSnapshotResult | null>
  loadProjectRequirements: (projectId: string) => Promise<void>
  openRequirement: (projectId: string, id: string) => Promise<Requirement | null>
  closeRequirement: (projectId: string) => void
  createRequirement: (payload: RequirementCreatePayload) => Promise<Requirement | null>
  updateRequirement: (payload: RequirementUpdatePayload) => Promise<Requirement | null>
  removeRequirement: (projectId: string, id: string) => Promise<boolean>
  setRequirementStatus: (projectId: string, id: string, status: RequirementStatus) => Promise<Requirement | null>
  scheduleRequirement: (projectId: string, id: string, mode: RequirementScheduleMode) => Promise<Requirement | null>
  dispatchRequirement: (payload: RequirementDispatchPayload) => Promise<RequirementDispatchResult | null>
  applyRequirementFilesChanged: (projectId: string) => Promise<void>
  setRequirementComposerSource: (source: RequirementGenerationSource) => Promise<void>
  generateRequirementMeta: (request: RequirementGenerateMetaRequest) => Promise<RequirementGenerateMetaResult>
  setProjectCli: (projectId: string, cli: 'claude' | 'codex') => Promise<void>
  setProjectAiRuntimeProfile: (projectId: string, profileId: string) => Promise<void>
  setProjectCustomName: (projectId: string, customName?: string) => Promise<void>
  setProjectCustomType: (projectId: string, customType?: string) => Promise<void>
  setProjectColor: (projectId: string, color?: ProjectAccentKey) => Promise<void>
  updateProjectMeta: (projectId: string, meta: ProjectMetaUpdate) => Promise<void>
  setProjectCustomCommand: (projectId: string, customCommand?: string) => Promise<void>
  setProjectRunWorkingDirectory: (projectId: string, runWorkingDirectory?: string) => Promise<void>
  setProjectRunStartupMode: (projectId: string, mode: 'silent' | 'terminal') => Promise<void>
  setProjectDocLinks: (projectId: string, docLinks: ProjectDocLink[]) => Promise<void>
  setProjectLastCodeFile: (projectId: string, relativePath?: string) => Promise<void>
  setProjectCodeOpen: (projectId: string, relativePath?: string, session?: ProjectCodeSession) => Promise<void>
  setProjectCodeSession: (projectId: string, session?: ProjectCodeSession) => Promise<void>
  setProjectCodeExclusions: (projectId: string, exclusions?: ProjectCodeExclusionsConfig) => Promise<void>
  setProjectQuickFolders: (projectId: string, folders: ProjectQuickFolder[]) => Promise<void>
  setProjectCodeFileDrawerState: (projectId: string, state: ProjectCodeFileDrawerState) => Promise<void>
  clearAllProjectLastCodeFiles: () => Promise<void>
  setStartupDefaultFilter: (filter?: StartupDefaultFilter) => Promise<void>
  /** 历史轨道每格像素数（画圈进入模式后的横向步长）。 */
  setGestureHistoryStepDistance: (distance: number) => Promise<void>
  /** 组件间隔距离 px（0 = 紧靠式布局）。 */
  setComponentGapDistance: (distance: number) => Promise<void>
  /** 首页最近项目轨道展示条数（1–20，默认 10）。 */
  setHomeRecentRailCount: (count: number) => Promise<void>
  /** ACP 每连接并发会话数（1–12，默认 4）。 */
  setAgentRuntimeAcpConcurrency: (count: number) => Promise<void>
  /** ACP 总开关：关闭时释放所有 ACP 连接并禁止新建/发送，默认开启。 */
  setAgentRuntimeAcpEnabled: (enabled: boolean) => Promise<void>
  /** 用户自定义 ACP Agent 列表（内置固定，配置只追加）；保存后重新探测并刷新列表。 */
  setAgentRuntimeAcpAgents: (agents: AgentRuntimeAcpAgentConfig[]) => Promise<void>
  createFolder: (name: string, color?: string) => Promise<void>
  renameFolder: (folderId: string, name: string) => Promise<void>
  setFolderColor: (folderId: string, color?: string) => Promise<void>
  removeFolder: (folderId: string) => Promise<void>
  reorderFolders: (activeFolderId: string, overFolderId: string) => Promise<void>
  assignProjectFolder: (projectId: string, folderId?: string) => Promise<void>
  createTag: (name: string, color?: string) => Promise<void>
  renameTag: (tagId: string, name: string) => Promise<void>
  setTagColor: (tagId: string, color?: string) => Promise<void>
  removeTag: (tagId: string) => Promise<void>
  reorderTags: (activeTagId: string, overTagId: string) => Promise<void>
  setProjectTags: (projectId: string, tagIds: string[]) => Promise<void>
  startRuntime: (projectId: string, profileId?: string) => Promise<void>
  stopRuntime: (projectId: string) => Promise<void>
  openTerminal: (projectId: string, statusHint?: string) => Promise<boolean>
  /** 路由历史栈（组合手势多步跳转预览的唯一权威，见 lib/routeHistoryStack）。 */
  routeHistory: RouteHistoryStack
  /** 按路由器的 push / replace / POP 折叠一次 location 变更到历史栈。 */
  recordRoute: (pathname: string, kind: RouteNavigationKind, key: string) => void
}
