import type { AgentCapabilityActionRequest, AgentCapabilityActionResult, AgentCapabilityCliPackageInfo, AgentCapabilityEnvOption, AgentCapabilityMatrixRequest, AgentCapabilityMatrixResult, AgentCapabilitySkillDocRequest, AgentCapabilitySkillDocResult } from './agentCapability/types'
import type {
  BrowserPanelAgentActivityEvent,
  BrowserPanelAnnotationEvent,
  BrowserPanelCardDisplayState,
  BrowserPanelCardStateEvent,
  BrowserPanelDownloadEvent,
  BrowserPanelGuestGestureMessage,
  BrowserPanelGuestRect,
  BrowserPanelGuestShortcutMessage,
  BrowserPanelHost,
  BrowserPanelTabAddedEvent,
  BrowserPanelTabMetaInput,
  BrowserPanelTabRecord,
  BrowserPanelTabRemovedEvent,
  BrowserPanelViewMode,
  BrowserPanelViewState,
  BrowserPanelWebviewCommandEvent,
} from './browserPanel/types'
import type { CalendarCheckResult, CalendarDay, DayInfo } from './calendar'
import type { BackfillCodeSnapshotResult, CaptureCodeSnapshotRequest, CaptureCodeSnapshotResult, CodeSnapshotCompareResult, CodeSnapshotContentResult, CodeSnapshotExportResult, CodeSnapshotGcResult, CodeSnapshotReadFallback, CodeSnapshotSummary, ProjectSnapshotStats } from './codeSnapshot/types'
import type { MemoryDiagnosticsOptions, MemoryDiagnosticsSnapshot } from './diagnostics'
import type { RemoteGatewayConfig, RemoteGatewayEvent, RemoteGatewayHostKeyRotationReason, RemoteGatewayLogEntry, RemoteGatewayPairingApproveInput, RemoteGatewayPairingPayloadView, RemoteGatewaySaveResult, RemoteGatewayStatus, RemoteTrustedDevice } from './remoteGateway/types'
import type { RunTask, RunTaskCandidate, RunTaskConfigFile, RunTaskConfigReadResult, RunTaskProgressEvent } from './runTasks'
import type { SceneValidateFileRequest, SceneValidateFileResult } from './sceneValidation/types'
import type {
  AgentHookEnvelope,
  AgentHookGatewayStatus,
  AgentLogDetail,
  AgentLogSource,
  AgentLogSummary,
  AiCommitAgentModelsRequest,
  AiCommitAgentModelsResult,
  AiCommitPromptResult,
  AiCommitRunOverride,
  AiCommitTaskSnapshot,
  AiCommitUndoCloseReason,
  AiCommitUndoResult,
  AiConnectionTestRequest,
  AiConnectionTestResult,
  AiGatewayBindingResult,
  AiGatewayClientCli,
  AiGatewayConfig,
  AiGatewayLogEntry,
  AiGatewaySaveConfigResult,
  AiGatewayStatus,
  AiRuntimeProfile,
  AppCacheLocationInfo,
  AppConfig,
  AppViewPath,
  BrowserAiConfig,
  BrowserAiConnectionTestResult,
  BrowserAiContextPreview,
  BrowserAiRunTaskPayload,
  BrowserAiSaveResultPayload,
  BrowserAiSaveTaskRecordPayload,
  BrowserAiSnapshot,
  BrowserAiTaskRecord,
  BrowserAiTaskRecordSummary,
  BrowserAiTaskResult,
  BrowserDataCleanupResult,
  BrowserDataMaintenanceInfo,
  BrowserScreenshotProgress,
  BrowserScreenshotRequest,
  BrowserScreenshotResult,
  BrowserScreenshotTarget,
  Capability,
  ClaudeBashrcConfig,
  CodexEnvironmentScope,
  CodexGatewayBinding,
  CodexGatewayBindingResult,
  CodexGatewayBindingSaveInput,
  CodexSettingsInput,
  CodexSettingsSaveResult,
  CodexSettingsSnapshot,
  DocLinkLibraryFile,
  DocxPreviewResult,
  DroppedPathPlan,
  FilePreviewBinaryReadResult,
  FilePreviewHistoryEntry,
  FilePreviewOpenRequest,
  FilePreviewReadResult,
  FilePreviewStreamResult,
  FilePreviewWriteResult,
  GitConflictFileRequest,
  GitConflictFileResult,
  GitFileDiffRequest,
  GitFileDiffResult,
  GitFileDiffSidesRequest,
  GitFileDiffSidesResult,
  GitHistoryCommitInfo,
  GitOperationRequest,
  GitOperationResult,
  GitProjectConfigSnapshot,
  GitProjectConfigUpdateRequest,
  GitProjectConfigUpdateResult,
  GitRepositoryListResult,
  GitRepositorySnapshot,
  GitResolveConflictRequest,
  GitResolveConflictResult,
  GitSetFileStageRequest,
  GitSetFileStageResult,
  GitSetFilesStageRequest,
  GitSetFilesStageResult,
  GitStashActionRequest,
  GitStashActionResult,
  GitStashDetailsResult,
  GitStashListResult,
  GitStashSaveRequest,
  GitStashSaveResult,
  GitStatusOptimizationRequest,
  GitStatusOptimizationResult,
  GitStatusOptimizationState,
  LearningCategory,
  LearningCreateCategoryPayload,
  LearningCreateNotePayload,
  LearningNote,
  LearningNoteSummary,
  LearningSearchResult,
  LearningUpdateCategoryPayload,
  LearningUpdateNotePayload,
  LegacyUserDataMigrationInfo,
  LegacyUserDataMigrationResult,
  ManagedProcessSnapshot,
  MarkdownDocumentImageSaveResult,
  PlaintextSecretMigrationInfo,
  PlaintextSecretMigrationResult,
  ProcessInfo,
  ProcessPortInventory,
  ProjectDocxSourceResult,
  ProjectFileArchiveEntry,
  ProjectFileAutoLoadDecision,
  ProjectFileContentSearchOptions,
  ProjectFileContentSearchResponse,
  ProjectFileExternalChangeEvent,
  ProjectFileNode,
  ProjectFileReadResult,
  ProjectFileStatResult,
  ProjectFileTreeOptions,
  ProjectFileTreeResult,
  ProjectFileWriteImageResult,
  ProjectFileWriteResult,
  ProjectFileZipResult,
  ProjectInfo,
  ProjectTreeChangedEvent,
  QuickAction,
  QuickActionCreateInput,
  QuickActionResult,
  QuickActionSpec,
  QuickActionUpdateInput,
  QuickActionView,
  Requirement,
  RequirementCreatePayload,
  RequirementDispatchPayload,
  RequirementDispatchResult,
  RequirementFilesChangedEvent,
  RequirementGenerateMetaRequest,
  RequirementGenerateMetaResult,
  RequirementScheduleMode,
  RequirementStatus,
  RequirementSummary,
  RequirementUpdatePayload,
  RuntimeDiagnostics,
  RuntimeEntry,
  RuntimeSessionInfo,
  SecretRecoveryInfo,
  SecretRecoveryResult,
  Skill,
  SkillCategory,
  SkillCreateCategoryPayload,
  SkillCreatePayload,
  SkillSummary,
  SkillUpdateCategoryPayload,
  SkillUpdatePayload,
  TerminalInventoryEvent,
  TerminalInventorySnapshot,
  TerminalProcessInventory,
  TerminalStopAllResult,
  TmuxSessionInfo,
  TranscriptCaptureInitialText,
  TranscriptExternalImportPayload,
  TranscriptFileReference,
  TranscriptFileScanSummary,
  TranscriptFilesChangedEvent,
  TranscriptGatewayImportPayload,
  TranscriptImportedEvent,
  TranscriptImportPayload,
  TranscriptSession,
  TranscriptSessionSummary,
  TranscriptShareListResult,
  TranscriptShareStartPayload,
  TranscriptShareStartResult,
  TranscriptUpdatePayload,
  UpsertSharedDocLinkInput,
} from './types'
import type {
  AgentHistoryDispatchMatchResult,
  AgentHistoryListArgs,
  AgentHistoryListResult,
  AgentHistoryMessagesArgs,
  AgentHistoryMessagesResult,
  AgentHistoryResolveSessionPathArgs,
  AgentHistoryResolveSessionPathResult,
  AgentHistoryResumeResult,
  AgentHistorySearchArgs,
  AgentHistorySearchResult,
} from './types/agentHistory'
import type { AgentHistoryHandoffCreateArgs, AgentHistoryHandoffPackageResult, AgentHistoryHandoffRecord } from './types/agentHistoryHandoff'

export type ElectronApiSubscription<T> = (cb: (data: T) => void) => () => void
export type ElectronApiSignalSubscription = (cb: () => void) => () => void

export type ProcessOutputEvent = { projectId: string; data: string }
export type ProcessStatusEvent = { projectId: string; status: string }
export type ProcessExitEvent = { projectId: string; code: number | null }
export type RuntimeStateChangedEvent = { reason: string; projectId?: string; sessionName?: string }
export type AiCommitStatusEvent = { projectId: string; status: 'running' | 'success' | 'error' }
export type WindowStateEvent = { isMaximized: boolean }
export type WindowFullscreenStateEvent = { isFullscreen: boolean }
export type AppNavigateEvent = { path: string }
export type WindowCaptureRect = { x: number; y: number; width: number; height: number }
export type TrayPanelSize = { width: number; height: number }
export type DocLinkSecretResult = { secret: string | null }
export type TranscriptGatewayImportResult = {
  ok: boolean
  projectId: string
  sessionId: string
  title: string
  sourceType: string
  openViewer: boolean
}
export type LatestCommitSummary = {
  hash: string
  shortHash: string
  subject: string
  committedAt: string
  bullets: string[]
  filesChanged: number
}
export type OpenSshTerminalPayload = {
  host: string
  port?: number
  username: string
  password?: string | null
  route?: 'wsl' | 'windows'
}
export type OpenSshTerminalResult = {
  ok: boolean
  mode: 'wsl-expect' | 'native-ssh'
  autoLogin: boolean
  message?: string
  reason?: 'invalid-input' | 'windows-host-required' | 'wsl-not-installed' | 'wsl-distro-unavailable' | 'wsl-bash-unavailable' | 'wsl-expect-unavailable' | 'terminal-launch-failed'
}

/** 任务栏角标：数字由渲染层绘制成 PNG，主进程只负责盖 overlay 图标。 */
export type TaskbarBadgePayload = {
  count: number
  dataUrl: string | null
  description?: string
}

export interface CoreElectronApi {
  detectProjects: (path: string) => Promise<ProjectInfo | null>
  startProcess: (id: string, cmd: string, cwd: string, useWsl?: boolean, initialSize?: { cols: number; rows: number }) => Promise<boolean>
  stopProcess: (id: string) => Promise<boolean>
  sendInput: (id: string, data: string) => Promise<boolean>
  getConfig: () => Promise<AppConfig>
  setConfig: (config: Record<string, unknown>) => Promise<AppConfig>
  restartApp: () => Promise<boolean>
  getMemoryDiagnostics: (options?: MemoryDiagnosticsOptions) => Promise<MemoryDiagnosticsSnapshot>
  getCacheLocationInfo: () => Promise<AppCacheLocationInfo>
  getLegacyUserDataMigrationInfo: () => Promise<LegacyUserDataMigrationInfo>
  migrateLegacyUserData: () => Promise<LegacyUserDataMigrationResult>
  getPlaintextSecretMigrationInfo: () => Promise<PlaintextSecretMigrationInfo>
  migratePlaintextSecrets: () => Promise<PlaintextSecretMigrationResult>
  getSecretRecoveryInfo: () => Promise<SecretRecoveryInfo>
  recoverSecrets: () => Promise<SecretRecoveryResult>
  getBrowserDataMaintenanceInfo: () => Promise<BrowserDataMaintenanceInfo>
  cleanupLegacyBrowserCaches: (rootPath?: string) => Promise<BrowserDataCleanupResult>
  getCodexEnvironmentScope: () => Promise<CodexEnvironmentScope>
  getCodexSettings: () => Promise<CodexSettingsSnapshot>
  setCodexSettings: (payload: CodexSettingsInput) => Promise<CodexSettingsSaveResult>
  getClaudeBashrcConfig: () => Promise<ClaudeBashrcConfig>
  setClaudeBashrcConfig: (config: ClaudeBashrcConfig) => Promise<ClaudeBashrcConfig>
  setWindowsUserEnv: (config: ClaudeBashrcConfig) => Promise<ClaudeBashrcConfig>
  setDocLinkSecret: (projectId: string, linkId: string, secret: string) => Promise<boolean>
  getDocLinkSecret: (projectId: string, linkId: string) => Promise<DocLinkSecretResult>
  deleteDocLinkSecret: (projectId: string, linkId: string) => Promise<boolean>
  selectDirectory: (defaultPath?: string) => Promise<string | null>
  getPathForFile: (file: File) => string
  readClipboardImagePngBase64: () => string | null
  readClipboardText: () => string
  /** 系统剪贴板里复制的文件绝对路径（资源管理器复制 → 粘贴）。 */
  readClipboardFilePaths: () => string[]
  consumeTranscriptCaptureInitialText: () => Promise<TranscriptCaptureInitialText>
  captureWindowRectToPngBase64: (rect: WindowCaptureRect) => Promise<string>
  writeClipboardImagePngBase64: (pngBase64: string) => Promise<boolean>
  readLocalImageAsDataUrl: (source: string) => Promise<string>
  openExternal: (url: string) => Promise<void>
  openFolder: (folderPath: string, revealPath?: string) => Promise<void>
  openInVsCode: (folderPath: string) => Promise<void>
  minimizeWindow: () => Promise<boolean>
  toggleMaximizeWindow: () => Promise<boolean>
  closeWindow: () => Promise<boolean>
  isWindowMaximized: () => Promise<boolean>
  /** 把当前窗口（主窗口 / 顶层卡片窗）设为系统全屏；返回值只是即时快照。 */
  setWindowFullscreen: (fullscreen: boolean) => Promise<boolean>
  isWindowFullscreen: () => Promise<boolean>
  setWindowPosition: (x: number, y: number) => Promise<boolean>
  setTaskbarBadge: (payload: TaskbarBadgePayload) => Promise<boolean>
  openAppViewWindow: (viewPath: AppViewPath) => Promise<boolean>
  hasAppViewWindow: (viewPath: AppViewPath) => Promise<boolean>
  navigateMainWindow: (path: string) => Promise<boolean>
  trayPanelShowMainWindow: () => Promise<boolean>
  trayPanelHideMainWindow: () => Promise<boolean>
  trayPanelQuitApp: () => Promise<boolean>
  trayPanelDismiss: () => Promise<boolean>
  trayPanelResizeToContent: (size: TrayPanelSize) => Promise<boolean>
  runAiCommit: (projectId: string, repoRoot: string, override?: AiCommitRunOverride) => Promise<boolean>
  cancelAiCommit: (projectId: string) => Promise<boolean>
  getAiCommitAgentModels: (request: AiCommitAgentModelsRequest) => Promise<AiCommitAgentModelsResult>
  getAiCommitPrompt: (repoRoot: string, override?: AiCommitRunOverride) => Promise<AiCommitPromptResult>
  getAiCommitState: (projectId: string) => Promise<AiCommitTaskSnapshot | null>
  beginAiCommitUndoAuth: (projectId: string) => Promise<AiCommitTaskSnapshot | null>
  cancelAiCommitUndoAuth: (projectId: string) => Promise<AiCommitTaskSnapshot | null>
  undoAiCommit: (projectId: string) => Promise<AiCommitUndoResult>
  closeAiCommitUndo: (projectId: string, reason?: AiCommitUndoCloseReason) => Promise<AiCommitTaskSnapshot | null>
  getAgentHookStatus: () => Promise<AgentHookGatewayStatus>
  getAgentHookRecentEvents: () => Promise<AgentHookEnvelope[]>
}

export interface AgentLogsElectronApi {
  getAgentLogSummaries: () => Promise<AgentLogSummary[]>
  clearAgentLogs: () => Promise<boolean>
  getAgentLogDetail: (source: AgentLogSource, id: string) => Promise<AgentLogDetail | null>
}

export interface AiConnectionElectronApi {
  testAiConnection: (input: AiConnectionTestRequest) => Promise<AiConnectionTestResult>
}

export interface BrowserPanelElectronApi {
  ensureBrowserPanelTab: (input: { tabId: string; url?: string; meta?: BrowserPanelTabMetaInput; viewMode?: BrowserPanelViewMode }) => Promise<BrowserPanelTabRecord | null>
  /** 切换用户标签的视图引擎：销毁旧宿主，由 renderer 重建对应 <webview> 或 WebContentsView。 */
  setBrowserPanelViewMode: (tabId: string, viewMode: BrowserPanelViewMode) => Promise<BrowserPanelTabRecord | null>
  /** renderer 挂载 <webview> 前预登记归属；will-attach-webview 按窗口+地址消费登记。 */
  prepareBrowserPanelWebview: (tabId: string, url: string) => Promise<boolean>
  /** renderer 的 <webview> 就绪上报，主进程按 tabId + webContentsId 双校验归属。 */
  reportBrowserPanelWebviewGuest: (tabId: string, webContentsId: number) => Promise<boolean>
  navigateBrowserPanel: (tabId: string, url: string, viewMode?: BrowserPanelViewMode) => Promise<boolean>
  reloadBrowserPanel: (tabId: string) => Promise<boolean>
  backBrowserPanel: (tabId: string) => Promise<boolean>
  forwardBrowserPanel: (tabId: string) => Promise<boolean>
  setActiveBrowserPanelTabView: (tabId: string) => Promise<boolean>
  setBrowserPanelViewBounds: (input: { tabId: string; rect: BrowserPanelGuestRect; visible: boolean; host: BrowserPanelHost }) => Promise<boolean>
  beginBrowserPanelGuestDrag: (input: { tabId: string; drag: import('./browserPanel/guestDrag').BrowserPanelGuestDragState; viewport: import('./browserPanel/geometry').BrowserPanelViewport; host: BrowserPanelHost }) => void
  endBrowserPanelGuestDrag: (tabId: string) => void
  closeBrowserPanelView: (tabId: string) => Promise<boolean>
  /** HTML 预览 webview 复用内置浏览器按站点缩放：无 direction 时查询，带 direction 时步进并落盘。 */
  browserPanelZoom: (url: string, direction?: import('./browserPanel/types').BrowserZoomDirection) => Promise<number>
  /**
   * 打开独立浏览器窗（与应用内面板共用同一批浏览器视图）。
   * 传 tabId + chromeHeight 时按该标签运行视口 1:1 定窗口大小（头部占 chromeHeight）。
   */
  openBrowserPanelCard: (options?: { pinned?: boolean; tabId?: string; chromeHeight?: number }) => Promise<boolean>
  /** 收起顶层浏览器卡片窗（与应用内面板共用同一批浏览器视图）。 */
  closeBrowserPanelCard: (options?: { restoreVisible?: boolean }) => Promise<boolean>
  /** 卡片窗当前状态（渲染窗口重载后对齐状态）。 */
  getBrowserPanelCardState: () => Promise<BrowserPanelCardStateEvent>
  /** 卡片窗切置顶档/普通窗口档。 */
  setBrowserCardPinned: (pinned: boolean) => Promise<boolean>
  /** 渲染窗口把 localStorage 里的卡片窗置顶档回灌给主进程。 */
  setBrowserCardStoredPinned: (pinned: boolean) => Promise<boolean>
  /** 渲染窗口把 localStorage 里的卡片窗矩形回灌给主进程。 */
  setBrowserCardStoredBounds: (bounds: BrowserPanelGuestRect | null) => Promise<boolean>
  /** 渲染窗口把 localStorage 里的卡片窗显示状态（最大化 / 全屏 / 只看网页）回灌给主进程。 */
  setBrowserCardStoredDisplayState: (state: BrowserPanelCardDisplayState) => Promise<boolean>
  /** 卡片窗复位到鼠标所在显示器的默认居中位置（保留窗口大小）。 */
  resetBrowserCardPosition: () => Promise<boolean>
  /** 上报卡片窗「只看网页」档切换（主进程会话内记忆，下次唤起恢复）。 */
  setBrowserCardImmersive: (immersive: boolean) => Promise<boolean>
  /** 卡片窗最大化/还原：全屏时只切「退出全屏后是否最大化」，不离开全屏。 */
  toggleBrowserCardMaximize: () => Promise<boolean>
  /** 卡片窗逻辑最大化状态（全屏下反映退出全屏后的目标状态）。 */
  isBrowserCardMaximized: () => Promise<boolean>
  listBrowserPanelTabs: () => Promise<BrowserPanelTabRecord[]>
  /** 按站点 URL 获取 favicon data URL（主进程缓存；拿不到返回 null）。 */
  getBrowserPanelFavicon: (url: string) => Promise<string | null>
  /** 主进程侧最近下载记录（窗口后挂载 / 渲染层重载后对齐进度）。 */
  listBrowserPanelDownloads: () => Promise<BrowserPanelDownloadEvent[]>
  /** 在系统文件管理器中定位已完成的下载文件（按下载 id 校验，不接受任意路径）。 */
  revealBrowserPanelDownload: (id: string) => Promise<boolean>
  pauseBrowserPanelDownload: (id: string) => Promise<boolean>
  resumeBrowserPanelDownload: (id: string) => Promise<boolean>
  cancelBrowserPanelDownload: (id: string) => Promise<boolean>
  /** 进入网页标注模式：主进程把标注浮层注入到该标签的页面里。 */
  startBrowserAnnotation: (tabId: string, labels: import('./browserPanel/annotation').BrowserPanelAnnotationLabels) => Promise<boolean>
  /** 退出标注模式（页内浮层与标记一并移除）。 */
  stopBrowserAnnotation: (tabId: string) => Promise<boolean>
  /** 页面内定位一条已有标注：滚到元素并脉冲高亮（不要求标注模式还开着）。 */
  focusBrowserAnnotation: (tabId: string, target: { annotationId: string; selector: string; tag: string; text: string; rect: import('./browserPanel/types').BrowserPanelGuestRect }) => Promise<boolean>
  /** 删除一条标注：页内标记同步移除。 */
  removeBrowserAnnotation: (tabId: string, annotationId: string) => Promise<boolean>
}

export interface BrowserAgentElectronApi {
  getBrowserAgentStatus: () => Promise<import('./browserAgent/types').LocalAgentBrowserStatus>
  focusBrowserAgent: () => Promise<boolean>
}

export interface AgentRuntimeElectronApi {
  listAgentRuntimeAgents: (force?: boolean) => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeAgentInfo[]>
  /** 自定义 ACP Agent 文件快照（userData/agent_servers.json）。 */
  getAgentRuntimeCustomAgents: () => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeCustomAgentsSnapshot>
  saveAgentRuntimeCustomAgents: (agents: import('./types').AgentRuntimeAcpAgentConfig[]) => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeCustomAgentsSnapshot>
  listAgentRuntimeSessions: (query: import('./agentRuntime/runtimeApi').AgentRuntimeListQuery) => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeSessionList>
  listAgentRuntimeRemoteSessions: (agentId: string, projectId: string | null) => Promise<import('./agentRuntime/types').AgentSessionMeta[]>
  getAgentRuntimeSnapshot: (ref: import('./agentRuntime/types').AgentSessionRef) => Promise<import('./agentRuntime/types').AgentThreadSnapshot | null>
  getAgentRuntimeHistory: (ref: import('./agentRuntime/types').AgentSessionRef, afterSeq?: number) => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeHistoryResult>
  createAgentRuntimeSession: (input: import('./agentRuntime/runtimeApi').AgentRuntimeCreateSessionRequest) => Promise<import('./agentRuntime/types').AgentThreadSnapshot>
  loadAgentRuntimeSession: (ref: import('./agentRuntime/types').AgentSessionRef, options?: { title?: string }) => Promise<import('./agentRuntime/types').AgentThreadSnapshot>
  /** 预热 ACP 连接：只建立/复用进程，不建会话、不加载历史。 */
  warmAgentRuntimeConnection: (agentId: string, projectId: string | null) => Promise<boolean>
  /** 设置页：运行中的 ACP 进程列表与手动结束。 */
  listAgentRuntimeConnections: () => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeConnectionInfo[]>
  stopAgentRuntimeConnection: (connectionId: string) => Promise<boolean>
  sendAgentRuntimePrompt: (ref: import('./agentRuntime/types').AgentSessionRef, input: import('./agentRuntime/types').AgentPromptInput) => Promise<import('./agentRuntime/types').AgentPromptResult>
  cancelAgentRuntimeTurn: (ref: import('./agentRuntime/types').AgentSessionRef) => Promise<void>
  removeAgentRuntimeQueued: (ref: import('./agentRuntime/types').AgentSessionRef, operationId: string) => Promise<boolean>
  promoteAgentRuntimeQueued: (ref: import('./agentRuntime/types').AgentSessionRef, operationId: string) => Promise<boolean>
  /** 拖拽排序：targetOperationId 为空即置顶；native 排队项传 runId。 */
  reorderAgentRuntimeQueued: (ref: import('./agentRuntime/types').AgentSessionRef, operationId: string, targetOperationId: string | null) => Promise<boolean>
  retryAgentRuntimeQueued: (ref: import('./agentRuntime/types').AgentSessionRef, operationId: string) => Promise<boolean>
  /** 队列卡里的「插话」：把排队中的这条直接注入当前轮。 */
  injectAgentRuntimeQueued: (ref: import('./agentRuntime/types').AgentSessionRef, operationId: string) => Promise<import('./agentRuntime/types').AgentPromptResult>
  listAgentRuntimeNativeQueue: (projectId: string) => Promise<import('./agentRuntime/runtimeApi').AgentNativeQueueItem[]>
  listAgentRuntimeNativeRuns: (projectId?: string) => Promise<import('./localAgent/types').LocalAgentRunSummary[]>
  undoAgentRuntimeNativeRun: (projectId: string, threadId: string, runId: string) => Promise<import('./localAgent/types').LocalAgentUndoResult>
  compressAgentRuntimeNativeContext: (projectId: string, threadId: string) => Promise<import('./localAgent/types').LocalAgentCompressResult>
  getAgentRuntimeNativePromptStatus: (projectId: string, threadId: string) => Promise<import('./localAgent/types').LocalAgentThreadPromptStatus>
  getAgentRuntimeNativeRunContext: (projectId: string, runId: string) => Promise<import('./localAgent/types').LocalAgentRunContextView>
  getAgentRuntimeNativeChangeDiff: (projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number) => Promise<import('./localAgent/types').LocalAgentChangeDiffResult>
  listAgentRuntimeExternalChanges: (ref: import('./agentRuntime/types').AgentSessionRef) => Promise<import('./localAgent/types').LocalAgentRunChange[]>
  getAgentRuntimeExternalChangeDiff: (ref: import('./agentRuntime/types').AgentSessionRef, filePath: string, kind: 'create' | 'overwrite' | 'delete') => Promise<import('./localAgent/types').LocalAgentChangeDiffResult>
  previewAgentRuntimeNativeCheckpoint: (projectId: string, runId: string) => Promise<import('./localAgent/types').LocalAgentCheckpointPreview>
  restoreAgentRuntimeNativeCheckpoint: (projectId: string, runId: string, paths: string[], removeUntracked: string[]) => Promise<import('./localAgent/types').LocalAgentCheckpointRestoreResult>
  listAgentRuntimeNativeCommandRules: (projectId: string) => Promise<{ rules: import('./localAgent/commandRules').LocalAgentCommandRule[]; file: string }>
  addAgentRuntimeNativeCommandRules: (projectId: string, rules: import('./localAgent/commandRules').LocalAgentCommandRule[]) => Promise<import('./localAgent/commandRules').LocalAgentCommandRule[]>
  removeAgentRuntimeNativeCommandRule: (projectId: string, pattern: string) => Promise<import('./localAgent/commandRules').LocalAgentCommandRule[]>
  getAgentRuntimeNativeStoragePaths: (projectId: string, threadId: string | null) => Promise<import('./localAgent/types').LocalAgentStoragePaths>
  deleteAgentRuntimeNativeThread: (projectId: string, threadId: string) => Promise<import('./localAgent/types').LocalAgentDeleteThreadResult>
  deleteAgentRuntimeNativeRun: (projectId: string, runId: string) => Promise<import('./localAgent/types').LocalAgentDeleteRunResult>
  readAgentRuntimeNativeSubagentTranscript: (filePath: string) => Promise<import('./localAgent/types').LocalAgentSubagentTranscript | null>
  resolveAgentRuntimeUnknown: (ref: import('./agentRuntime/types').AgentSessionRef, operationId: string) => Promise<void>
  archiveAgentRuntimeSession: (ref: import('./agentRuntime/types').AgentSessionRef, archived: boolean) => Promise<void>
  renameAgentRuntimeSession: (ref: import('./agentRuntime/types').AgentSessionRef, title: string) => Promise<void>
  setAgentRuntimeMode: (ref: import('./agentRuntime/types').AgentSessionRef, modeId: string) => Promise<void>
  setAgentRuntimeModel: (ref: import('./agentRuntime/types').AgentSessionRef, modelId: string) => Promise<void>
  setAgentRuntimeConfigOption: (ref: import('./agentRuntime/types').AgentSessionRef, optionId: string, value: unknown) => Promise<void>
  /** 新对话首连前改模式/模型：只写偏好，不建会话。 */
  setAgentRuntimePreference: (agentId: string, preference: { modeId?: string; modelId?: string }) => Promise<void>
  authenticateAgentRuntime: (agentId: string, projectId: string | null, methodId: string) => Promise<import('./agentRuntime/types').AgentAuthResult>
  respondAgentRuntimeElicitation: (input: import('./agentRuntime/runtimeApi').AgentRuntimeElicitationResponse) => Promise<unknown>
  getAgentRuntimeDebug: (query: import('./agentRuntime/runtimeApi').AgentRuntimeDebugQuery) => Promise<import('./agentRuntime/runtimeApi').AgentRuntimeDebugSnapshot>
  /** Host 写入备份：按会话/原路径列出（G7）。 */
  listAgentRuntimeHostBackups: (query: import('./agentRuntime/runtimeApi').AgentHostBackupListQuery) => Promise<import('./agentRuntime/runtimeApi').AgentHostBackupRecord[]>
  /** 恢复一条 Host 写入备份（恢复前主进程再审批）。 */
  restoreAgentRuntimeHostBackup: (id: string) => Promise<import('./agentRuntime/runtimeApi').AgentHostBackupRestoreResult>
}

export interface LocalAgentElectronApi {
  getLocalAgentConfig: () => Promise<import('./localAgent/types').LocalAgentConfig>
  saveLocalAgentConfig: (config: import('./localAgent/types').LocalAgentConfig) => Promise<import('./localAgent/types').LocalAgentConfig>
  importLocalAgentModels: (source: import('./localAgent/types').LocalAgentImportSource) => Promise<import('./localAgent/types').LocalAgentImportResult>
  getLocalAgentStorageInfo: () => Promise<import('./localAgent/types').LocalAgentStorageInfo>
  relocateLocalAgentStorage: () => Promise<import('./localAgent/types').LocalAgentStorageRelocationResult>
  clearLocalAgentLegacyStorage: () => Promise<import('./localAgent/types').LocalAgentStorageCleanupResult>
  getLocalAgentStorageUsage: () => Promise<import('./localAgent/types').LocalAgentStorageUsage>
  compactLocalAgentStorage: () => Promise<import('./localAgent/types').LocalAgentStorageCompactResult>
}

export interface ApprovalElectronApi {
  listApprovals: () => Promise<import('./approval/types').ApprovalRequest[]>
  respondApproval: (request: import('./approval/types').ApprovalRespondRequest) => Promise<boolean>
  requestDemoApproval: (input: import('./approval/types').ApprovalDemoRequestInput) => Promise<import('./approval/types').ApprovalDecision>
  /** 审批/提问 toast 的跳转：优先独立 Agents 窗口，其次项目内 Agent 页。 */
  openApprovalTarget: (target: import('./localAgent/types').LocalAgentOpenThreadRequest) => Promise<boolean>
}

export interface AiGatewayElectronApi {
  getAiGatewayStatus: () => Promise<AiGatewayStatus>
  getAiGatewayConfig: () => Promise<AiGatewayConfig>
  getAiGatewayRecentLogs: () => Promise<AiGatewayLogEntry[]>
  saveAiGatewayConfig: (config: AiGatewayConfig) => Promise<AiGatewaySaveConfigResult>
  startAiGateway: () => Promise<AiGatewayStatus>
  stopAiGateway: () => Promise<AiGatewayStatus>
  applyAiGatewayClientBinding: (cli: AiGatewayClientCli) => Promise<AiGatewayBindingResult>
  restoreAiGatewayClientBinding: (cli: AiGatewayClientCli) => Promise<AiGatewayBindingResult>
  getCodexGatewayBinding: () => Promise<CodexGatewayBinding | null>
  saveCodexGatewayBinding: (input: CodexGatewayBindingSaveInput) => Promise<CodexGatewayBindingResult>
}

export interface RemoteGatewayElectronApi {
  getRemoteGatewayStatus: () => Promise<RemoteGatewayStatus>
  getRemoteGatewayConfig: () => Promise<RemoteGatewayConfig>
  saveRemoteGatewayConfig: (config: RemoteGatewayConfig) => Promise<RemoteGatewaySaveResult>
  startRemoteGateway: () => Promise<RemoteGatewayStatus>
  stopRemoteGateway: () => Promise<RemoteGatewayStatus>
  getRemoteGatewayPairing: (refresh?: boolean) => Promise<RemoteGatewayPairingPayloadView | null>
  approveRemoteGatewayPairing: (input: RemoteGatewayPairingApproveInput) => Promise<boolean>
  rejectRemoteGatewayPairing: (requestId: string) => Promise<boolean>
  listRemoteGatewayDevices: () => Promise<RemoteTrustedDevice[]>
  revokeRemoteGatewayDevice: (deviceId: string) => Promise<boolean>
  regenerateRemoteGatewayHostKey: (reason: RemoteGatewayHostKeyRotationReason) => Promise<RemoteGatewayStatus>
  getRemoteGatewayLogs: () => Promise<RemoteGatewayLogEntry[]>
}

export interface GitElectronApi {
  gitTraceEnabled: boolean
  getLatestCommit: (repoRoot: string) => Promise<LatestCommitSummary[]>
  getCommitHistory: (repoRoot: string, skip: number, limit?: number) => Promise<GitHistoryCommitInfo[]>
  listGitRepositories: (workspacePath: string) => Promise<GitRepositoryListResult>
  getGitRepositorySnapshot: (repoRoot: string, changedFilesLimit?: number) => Promise<GitRepositorySnapshot>
  getGitRepositorySnapshotLight: (repoRoot: string, changedFilesLimit?: number) => Promise<GitRepositorySnapshot>
  getGitStatusOptimization: (repoRoot: string) => Promise<GitStatusOptimizationState>
  setGitStatusOptimization: (request: GitStatusOptimizationRequest) => Promise<GitStatusOptimizationResult>
  getGitProjectConfig: (repoRoot: string) => Promise<GitProjectConfigSnapshot>
  setGitProjectConfig: (request: GitProjectConfigUpdateRequest) => Promise<GitProjectConfigUpdateResult>
  runGitOperation: (request: GitOperationRequest) => Promise<GitOperationResult>
  getGitStashDetails: (repoRoot: string) => Promise<GitStashDetailsResult>
  listGitStashes: (repoRoot: string) => Promise<GitStashListResult>
  runGitStashAction: (request: GitStashActionRequest) => Promise<GitStashActionResult>
  saveGitStash: (request: GitStashSaveRequest) => Promise<GitStashSaveResult>
  setGitFileStage: (request: GitSetFileStageRequest) => Promise<GitSetFileStageResult>
  setGitFilesStage: (request: GitSetFilesStageRequest) => Promise<GitSetFilesStageResult>
  getGitFileDiff: (request: GitFileDiffRequest) => Promise<GitFileDiffResult>
  getGitFileDiffSides: (request: GitFileDiffSidesRequest) => Promise<GitFileDiffSidesResult>
  getGitConflictFile: (request: GitConflictFileRequest) => Promise<GitConflictFileResult>
  resolveGitConflictFile: (request: GitResolveConflictRequest) => Promise<GitResolveConflictResult>
}

export interface ProjectFileElectronApi {
  getProjectFileAutoLoadDecision: (projectPath: string) => Promise<ProjectFileAutoLoadDecision>
  listProjectFiles: (projectPath: string, options?: ProjectFileTreeOptions) => Promise<ProjectFileTreeResult>
  listProjectDirectoryFiles: (projectPath: string, directoryRelativePath: string | null) => Promise<ProjectFileTreeResult>
  /** 挂载/释放当前项目的文件树结构监听（幂等，主进程按 projectPath 引用计数）。 */
  watchProjectTree: (projectPath: string) => Promise<void>
  unwatchProjectTree: (projectPath: string) => Promise<void>
  /**
   * 声明当前编辑器聚焦的文件：主进程在该文件被外部改动时推送
   * onProjectFileExternalChange，替代 renderer 侧 mtime 轮询。
   * 传 null 清除聚焦；传空串等同清除。
   */
  focusProjectFile: (projectPath: string, relativePath: string | null) => Promise<void>
  /**
   * 关注一批文件的内容变更：主进程在任一被关注文件被外部改动时推送
   * onProjectFileExternalChange，返回释放函数。用于一个场景引用多个模块文件的增量更新。
   */
  watchProjectFileContents: (projectPath: string, relativePaths: string[]) => () => void
  searchProjectFiles: (projectPath: string, query: string, folderRelativePath?: string) => Promise<ProjectFileNode[]>
  searchProjectDirectories: (projectPath: string, query: string, folderRelativePath?: string) => Promise<ProjectFileNode[]>
  searchProjectContent: (projectPath: string, query: string, options?: ProjectFileContentSearchOptions) => Promise<ProjectFileContentSearchResponse>
  readProjectFile: (projectPath: string, relativePath: string) => Promise<ProjectFileReadResult>
  /** 图片/音视频预览：只拿 `yyc-file://` 流式 URL（支持 Range），不整读字节。 */
  prepareProjectFileBinaryStream: (projectPath: string, relativePath: string) => Promise<FilePreviewStreamResult>
  /** PDF 预览：pdfjs 需要完整字节，走字节级传输（不经 base64）。 */
  readProjectFileBinaryBytes: (projectPath: string, relativePath: string) => Promise<{ bytes: Uint8Array; mimeType: string; size: number; mtimeMs: number }>
  statProjectFile: (projectPath: string, relativePath: string) => Promise<ProjectFileStatResult>
  writeProjectFile: (projectPath: string, relativePath: string, content: string, expectedMtimeMs?: number) => Promise<ProjectFileWriteResult>
  /** 在系统文件管理器中打开并选中该文件（只读提示等场景，让用户自行处理文件属性）。 */
  revealProjectFileInFileManager: (projectPath: string, relativePath: string) => Promise<{ ok: boolean; error?: string }>
  writeProjectImageFile: (projectPath: string, targetDirectoryRelativePath: string, extension: string, dataBase64: string) => Promise<ProjectFileWriteImageResult>
  openProjectFilePath: (projectPath: string, relativePath: string) => Promise<{ ok: boolean; error?: string }>
  zipProjectFolder: (projectPath: string, folderRelativePath: string, zipName: string) => Promise<ProjectFileZipResult>
  copyProjectFolderZipToClipboard: (projectPath: string, folderRelativePath: string, zipName: string) => Promise<{ name: string; size: number }>
  copyProjectFileToClipboard: (projectPath: string, fileRelativePath: string) => Promise<{ name: string; size: number }>
  copyProjectEntriesToClipboard: (projectPath: string, entries: ProjectFileArchiveEntry[]) => Promise<{ name: string; count: number }>
  copyProjectEntriesZipToClipboard: (projectPath: string, entries: ProjectFileArchiveEntry[], zipName?: string) => Promise<{ name: string; size: number }>
  /** DOCX 精准渲染：主进程 LibreOffice 转 PDF（快照 + 缓存 + 串行队列）。requestId 用于取消排队中任务。 */
  docxPreview: (projectPath: string, relativePath: string, requestId?: string) => Promise<DocxPreviewResult>
  cancelDocxPreview: (requestId: string) => Promise<void>
  /** 快速预览按需读取原始 DOCX（默认路径使用，受 docxPreviewLimitMb 限制）。 */
  readDocxSource: (projectPath: string, relativePath: string) => Promise<ProjectDocxSourceResult>
}

/**
 * Markdown 富文本编辑器粘贴图片另存为。
 * 文档打开与编辑链路已统一并入 FilePreviewElectronApi（全局文件预览）。
 */
export interface MarkdownDocumentElectronApi {
  saveMarkdownDocumentPastedImageAs: (dataBase64: string, extension: string, suggestedName?: string) => Promise<MarkdownDocumentImageSaveResult | null>
}

export interface FilePreviewElectronApi {
  selectFilePreview: () => Promise<string | null>
  readFilePreview: (filePath: string) => Promise<FilePreviewReadResult>
  readFilePreviewBinary: (filePath: string) => Promise<FilePreviewBinaryReadResult>
  /** 图片/音视频预览：拿 `yyc-file://` 流式 URL（支持 Range），不再整读成 base64。 */
  prepareFilePreviewStream: (filePath: string) => Promise<FilePreviewStreamResult>
  writeFilePreview: (filePath: string, content: string, expectedMtimeMs: number) => Promise<FilePreviewWriteResult>
  openFilePreviewInSystem: (filePath: string) => Promise<boolean>
  listFilePreviewHistory: () => Promise<FilePreviewHistoryEntry[]>
  removeFilePreviewHistory: (filePath: string) => Promise<FilePreviewHistoryEntry[]>
  clearFilePreviewHistory: () => Promise<void>
  consumePendingFilePreviewOpen: () => Promise<FilePreviewOpenRequest | null>
  /** 把打开请求交给主进程统一路由：存在预览独立窗口时定向送达，否则回落到主窗口。 */
  routeFilePreviewOpen: (filePath: string) => Promise<boolean>
  /** 全局拖放分流：按文件系统类型（非后缀）返回普通文件与项目目录。 */
  planDroppedPaths: (paths: string[]) => Promise<DroppedPathPlan>
  /** 全局预览的 DOCX 精准渲染（与项目内共用 LibreOffice 转换队列）。 */
  previewFilePreviewDocx: (filePath: string, requestId?: string) => Promise<DocxPreviewResult>
  /** 全局预览的 DOCX 快速预览源文件读取（受 docxPreviewLimitMb 限制）。 */
  readFilePreviewDocxSource: (filePath: string) => Promise<ProjectDocxSourceResult>
}

export interface DocLinkLibraryElectronApi {
  listDocLinkLibrary: () => Promise<DocLinkLibraryFile>
  createDocLinkGroup: (name: string) => Promise<DocLinkLibraryFile>
  renameDocLinkGroup: (groupId: string, name: string) => Promise<DocLinkLibraryFile>
  removeDocLinkGroup: (groupId: string) => Promise<DocLinkLibraryFile>
  upsertSharedDocLink: (input: UpsertSharedDocLinkInput) => Promise<DocLinkLibraryFile>
  removeSharedDocLink: (linkId: string) => Promise<DocLinkLibraryFile>
  reorderSharedDocLinks: (groupId: string, orderedLinkIds: string[]) => Promise<DocLinkLibraryFile>
  setSharedDocLinkSecret: (linkId: string, secret: string) => Promise<void>
  getSharedDocLinkSecret: (linkId: string) => Promise<DocLinkSecretResult>
  deleteSharedDocLinkSecret: (linkId: string) => Promise<void>
}

export interface TranscriptElectronApi {
  importTranscript: (payload: TranscriptImportPayload) => Promise<TranscriptSession>
  importExternalTranscript: (payload: TranscriptExternalImportPayload) => Promise<TranscriptImportedEvent>
  importTranscriptViaGateway: (payload: TranscriptGatewayImportPayload) => Promise<TranscriptGatewayImportResult>
  listProjectTranscripts: (projectId: string) => Promise<TranscriptSessionSummary[]>
  rescanProjectTranscriptFiles: (projectId?: string) => Promise<TranscriptFileScanSummary[]>
  listProjectTranscriptFileReferences: (projectId: string, relativePath: string) => Promise<TranscriptFileReference[]>
  listAllTranscripts: () => Promise<Array<{ projectId: string; summaries: TranscriptSessionSummary[] }>>
  getTranscript: (projectId: string, transcriptId: string) => Promise<TranscriptSession | null>
  updateTranscript: (payload: TranscriptUpdatePayload) => Promise<TranscriptSession>
  deleteTranscript: (projectId: string, transcriptId: string) => Promise<boolean>
  startTranscriptShare: (payload: TranscriptShareStartPayload) => Promise<TranscriptShareStartResult>
  stopTranscriptShare: (token: string) => Promise<TranscriptShareListResult>
  listTranscriptShares: () => Promise<TranscriptShareListResult>
}

/** 代码引用快照（存于应用 userData，不进用户仓库）：引用打开走快照，快照不可用回退实时文件。 */
export interface CodeSnapshotElectronApi {
  captureCodeSnapshot: (request: CaptureCodeSnapshotRequest) => Promise<CaptureCodeSnapshotResult>
  getCodeSnapshot: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotContentResult>
  compareCodeSnapshot: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotCompareResult>
  listSessionCodeSnapshots: (projectId: string, sessionId: string) => Promise<CodeSnapshotSummary[]>
  getCodeSnapshotStats: (projectId: string) => Promise<ProjectSnapshotStats>
  getCodeSnapshotStatsAll: () => Promise<ProjectSnapshotStats[]>
  pruneCodeSnapshots: (projectId?: string) => Promise<CodeSnapshotGcResult>
  clearCodeSnapshots: (projectId: string) => Promise<CodeSnapshotGcResult>
  exportCodeSnapshots: (projectId: string, filePath?: string) => Promise<CodeSnapshotExportResult>
  importCodeSnapshots: (projectId: string, filePath: string) => Promise<CodeSnapshotExportResult>
  backfillCodeSnapshots: (projectId: string) => Promise<BackfillCodeSnapshotResult>
}

export interface RequirementElectronApi {
  listProjectRequirements: (projectId: string) => Promise<RequirementSummary[]>
  listAllRequirements: () => Promise<Array<{ projectId: string; summaries: RequirementSummary[] }>>
  getRequirement: (projectId: string, requirementId: string) => Promise<Requirement | null>
  createRequirement: (payload: RequirementCreatePayload) => Promise<Requirement>
  updateRequirement: (payload: RequirementUpdatePayload) => Promise<Requirement>
  deleteRequirement: (projectId: string, requirementId: string) => Promise<boolean>
  setRequirementStatus: (args: { projectId: string; id: string; status: RequirementStatus }) => Promise<Requirement>
  scheduleRequirement: (args: { projectId: string; id: string; mode: RequirementScheduleMode }) => Promise<Requirement>
  previewRequirementPrompt: (projectId: string, id: string) => Promise<string>
  dispatchRequirement: (payload: RequirementDispatchPayload) => Promise<RequirementDispatchResult>
  detectRequirementProviders: (projectId: string) => Promise<Array<{ id: string; available: boolean }>>
  getRequirementsDirPath: (projectId: string) => Promise<string>
  generateRequirementMeta: (request: RequirementGenerateMetaRequest) => Promise<RequirementGenerateMetaResult>
  cancelRequirementGenerate: (requestId: string) => Promise<boolean>
}

export interface LearningElectronApi {
  listLearningCategories: () => Promise<LearningCategory[]>
  createLearningCategory: (payload: LearningCreateCategoryPayload) => Promise<LearningCategory[]>
  updateLearningCategory: (payload: LearningUpdateCategoryPayload) => Promise<LearningCategory[]>
  deleteLearningCategory: (categoryId: string) => Promise<LearningCategory[]>
  listLearningNotes: () => Promise<LearningNoteSummary[]>
  searchLearningNotes: (query: string) => Promise<LearningSearchResult[]>
  getLearningNote: (noteId: string) => Promise<LearningNote | null>
  createLearningNote: (payload?: LearningCreateNotePayload) => Promise<LearningNote>
  updateLearningNote: (payload: LearningUpdateNotePayload) => Promise<LearningNote>
  deleteLearningNote: (noteId: string) => Promise<boolean>
}

export interface SceneElectronApi {
  validateSceneFile: (request: SceneValidateFileRequest) => Promise<SceneValidateFileResult>
}

export interface AgentCapabilityElectronApi {
  agentCapability: {
    listEnvs: () => Promise<AgentCapabilityEnvOption[]>
    getMatrix: (request: AgentCapabilityMatrixRequest) => Promise<AgentCapabilityMatrixResult>
    installSkill: (request: AgentCapabilityActionRequest) => Promise<AgentCapabilityActionResult>
    readSkillDoc: (request: AgentCapabilitySkillDocRequest) => Promise<AgentCapabilitySkillDocResult>
    getCliPackage: () => Promise<AgentCapabilityCliPackageInfo>
  }
}

export interface SkillElectronApi {
  listSkillCategories: () => Promise<SkillCategory[]>
  createSkillCategory: (payload: SkillCreateCategoryPayload) => Promise<SkillCategory[]>
  updateSkillCategory: (payload: SkillUpdateCategoryPayload) => Promise<SkillCategory[]>
  deleteSkillCategory: (categoryId: string) => Promise<SkillCategory[]>
  listSkills: () => Promise<SkillSummary[]>
  getSkill: (skillId: string) => Promise<Skill | null>
  createSkill: (payload?: SkillCreatePayload) => Promise<Skill>
  updateSkill: (payload: SkillUpdatePayload) => Promise<Skill>
  deleteSkill: (skillId: string) => Promise<boolean>
}

export interface BrowserAiElectronApi {
  getBrowserAiConfig: () => Promise<BrowserAiSnapshot>
  saveBrowserAiConfig: (config: BrowserAiConfig) => Promise<BrowserAiSnapshot>
  startBrowserAi: () => Promise<BrowserAiSnapshot>
  stopBrowserAi: () => Promise<BrowserAiSnapshot>
  testBrowserAiConnection: () => Promise<BrowserAiConnectionTestResult>
  openBrowserAiLogin: () => Promise<BrowserAiSnapshot>
  composeBrowserAiPreview: (payload: BrowserAiRunTaskPayload) => Promise<BrowserAiContextPreview>
  runBrowserAiTask: (payload: BrowserAiRunTaskPayload) => Promise<BrowserAiTaskResult>
  cancelBrowserAiTask: () => Promise<BrowserAiSnapshot>
  saveBrowserAiResult: (payload: BrowserAiSaveResultPayload) => Promise<import('./types').LearningNote>
  listBrowserAiTaskRecords: () => Promise<BrowserAiTaskRecordSummary[]>
  getBrowserAiTaskRecord: (recordId: string) => Promise<BrowserAiTaskRecord | null>
  saveBrowserAiTaskRecord: (payload: BrowserAiSaveTaskRecordPayload) => Promise<BrowserAiTaskRecord>
  deleteBrowserAiTaskRecord: (recordId: string) => Promise<boolean>
}

export interface BrowserScreenshotElectronApi {
  listBrowserScreenshotTargets: () => Promise<BrowserScreenshotTarget[]>
  startBrowserScreenshot: (request: BrowserScreenshotRequest) => Promise<BrowserScreenshotResult>
  cancelBrowserScreenshot: (taskId: string) => Promise<boolean>
  saveBrowserScreenshot: (pngBase64: string, suggestedName?: string) => Promise<boolean>
  openBrowserScreenshotInDefaultApp: (pngBase64: string, suggestedName?: string) => Promise<boolean>
  openBrowserScreenshotViewer: (payload: import('./types').BrowserScreenshotViewerPayload) => Promise<boolean>
  getBrowserScreenshotViewerData: () => Promise<import('./types').BrowserScreenshotViewerPayload | null>
  toggleBrowserScreenshotWindow: () => Promise<boolean>
  markBrowserScreenshotViewerReady: () => Promise<boolean>
  startPreviewPageCapture: (request: import('./types').PreviewPageCaptureRequest) => Promise<import('./types').PreviewPageCaptureResult>
  cancelPreviewPageCapture: () => Promise<boolean>
  onBrowserScreenshotTargetsChanged: ElectronApiSubscription<import('./types').BrowserScreenshotTargetsChanged>
}

export interface RuntimeElectronApi {
  resizeTerminal: (id: string, cols: number, rows: number) => Promise<boolean>
  getCapability: () => Promise<Capability>
  listTmuxSessions: () => Promise<TmuxSessionInfo[]>
  killTmuxSession: (sessionName: string) => Promise<boolean>
  listTerminalProcesses: () => Promise<TerminalProcessInventory>
  listManagedProcesses: () => Promise<ManagedProcessSnapshot[]>
  /** 轻量清单快照（只读主进程 Map + revision），用于初始/重连基线。 */
  getTerminalInventorySnapshot: () => Promise<TerminalInventorySnapshot>
  stopAllTerminalProcesses: () => Promise<TerminalStopAllResult>
  listAgentShellSlots: () => Promise<import('./shellPool').ShellPoolSlotSnapshot[]>
  stopAgentShellSlot: (slotKey: string) => Promise<boolean>
  startRuntime: (projectId: string, projectPath: string, profile?: AiRuntimeProfile | null, cli?: 'claude' | 'codex' | 'codebuddy', resumeSessionId?: string) => Promise<boolean>
  getRuntimeDiagnostics: (profile?: AiRuntimeProfile | null) => Promise<RuntimeDiagnostics>
  listRuntimeSessions: () => Promise<RuntimeSessionInfo[]>
  listRuntimeEntries: () => Promise<RuntimeEntry[]>
  openTerminal: (sessionName: string, statusHint?: string) => Promise<boolean>
  openPathTerminal: (folderPath: string, command?: string) => Promise<boolean>
  getInteractiveShellCommand: (useWsl: boolean) => Promise<{ command: string; shellKind: string }>
  detectSystemTools: (options?: { refresh?: boolean }) => Promise<import('./systemTools').SystemToolsDetection>
  /** 自检：跑一次探测参数（GUI 工具检查文件），返回退出码 / 版本行 / 失败类型。 */
  testSystemTool: (id: import('./systemTools').SystemToolId) => Promise<import('./systemTools').SystemToolTestResult>
  openSshTerminal: (payload: OpenSshTerminalPayload) => Promise<OpenSshTerminalResult>
}

export interface ProcessPortsElectronApi {
  listProcessPorts: () => Promise<ProcessPortInventory>
}

export interface RunTaskElectronApi {
  getRunTaskConfig: (projectPath: string) => Promise<RunTaskConfigReadResult>
  saveRunTaskConfig: (projectPath: string, tasks: RunTaskConfigFile['tasks'], scanDirectories?: string[]) => Promise<RunTaskConfigReadResult>
  detectRunTaskCandidates: (projectPath: string, scanDirectories?: string[]) => Promise<RunTaskCandidate[]>
  /** initialSize：集合面板终端区域的预测视口，pty 按此启动，避免挂载后 resize 触发 conpty reflow。 */
  startRunTask: (projectId: string, projectPath: string, task: RunTask, initialSize?: { cols: number; rows: number }) => Promise<boolean>
  startAllRunTasks: (projectId: string, projectPath: string, tasks?: RunTask[], initialSize?: { cols: number; rows: number }) => Promise<{ started: boolean; error?: string }>
  stopRunTask: (projectId: string, taskId: string) => Promise<boolean>
  stopAllRunTasks: (projectId: string) => Promise<boolean>
  /** 一次性外部终端启动：不建会话、不写状态，内置终端已在跑也不受影响。 */
  openRunTaskOnceInExternalTerminal: (projectPath: string, task: RunTask) => Promise<boolean>
  getRunTaskState: (projectId: string) => Promise<RunTaskProgressEvent | null>
  checkRunTaskDocker: (projectPath: string, tasks: RunTask[]) => Promise<{ required: boolean; running: boolean }>
  startDockerDaemon: (projectPath: string, tasks: RunTask[]) => Promise<{ ready: boolean; error?: string }>
}

export interface QuickActionsElectronApi {
  listQuickActions: () => Promise<QuickActionView[]>
  createQuickAction: (input: QuickActionCreateInput) => Promise<QuickAction>
  updateQuickAction: (id: string, input: QuickActionUpdateInput) => Promise<QuickAction>
  deleteQuickAction: (id: string) => Promise<boolean>
  executeQuickAction: (request: { id: string } | { spec: QuickActionSpec }) => Promise<QuickActionResult>
  createQuickActionDesktopShortcut: (id: string) => Promise<{ shortcutPath: string }>
  removeQuickActionDesktopShortcut: (id: string) => Promise<boolean>
}

/**
 * 日历查询与手动检查更新入口。查询链路同步返回（主进程内存缓存），
 * 不依赖网络；checkCalendarUpdate 的 force 跳过冷却（§7.3）。
 */
export interface CalendarElectronApi {
  getCalendarDayInfo: (date: string) => Promise<DayInfo>
  isCalendarWorkday: (date: string) => Promise<boolean>
  isCalendarHoliday: (date: string) => Promise<boolean>
  isCalendarMakeupWorkday: (date: string) => Promise<boolean>
  getUpcomingHolidays: (from: string, days: number) => Promise<CalendarDay[]>
  checkCalendarUpdate: (options?: { year?: number; force?: boolean }) => Promise<CalendarCheckResult[]>
}

/**
 * Agent history (local AI CLI sessions) — read-only view. Only projectId /
 * sessionKey cross the bridge; disk paths are resolved in the main process.
 */
export interface AgentHistoryElectronApi {
  listAgentHistorySessions: (args: AgentHistoryListArgs) => Promise<AgentHistoryListResult>
  readAgentHistoryMessages: (args: AgentHistoryMessagesArgs) => Promise<AgentHistoryMessagesResult>
  resolveAgentHistorySessionPath: (args: AgentHistoryResolveSessionPathArgs) => Promise<AgentHistoryResolveSessionPathResult>
  watchAgentHistory: (args: AgentHistoryResolveSessionPathArgs) => Promise<{ ok: true }>
  searchAgentHistory: (args: AgentHistorySearchArgs) => Promise<AgentHistorySearchResult>
  resumeAgentHistory: (args: AgentHistoryResolveSessionPathArgs) => Promise<AgentHistoryResumeResult>
  createAgentHistoryHandoff: (args: AgentHistoryHandoffCreateArgs) => Promise<{ ok: true; record: AgentHistoryHandoffRecord } | { ok: false; reason: string }>
  listAgentHistoryHandoffs: () => Promise<AgentHistoryHandoffRecord[]>
  confirmAgentHistoryHandoff: (args: { id: string; loaded: boolean }) => Promise<AgentHistoryHandoffRecord | null>
  /** 按转交记录 id 读回上下文包正文（路径由主进程从记录里取，包被清理即 FILE_NOT_FOUND）。 */
  readAgentHistoryHandoffPackage: (args: { id: string }) => Promise<AgentHistoryHandoffPackageResult>
  /** 按需把派发记录对上扫描出的会话（不落库，认不出即 NO_MATCH）。 */
  matchAgentHistoryDispatch: (args: { projectId: string; dispatchId: string }) => Promise<AgentHistoryDispatchMatchResult>
  unwatchAgentHistory: (args: AgentHistoryResolveSessionPathArgs) => Promise<{ ok: true }>
  listAgentHistoryProviders: () => Promise<import('./types/agentHistoryProviders').AgentHistoryProviderInfo[]>
  setAgentHistoryProviderEnabled: (args: { id: string; enabled: boolean }) => Promise<import('./types/agentHistoryProviders').AgentHistoryProviderAdminResult>
  removeAgentHistoryProvider: (args: { id: string }) => Promise<import('./types/agentHistoryProviders').AgentHistoryProviderAdminResult>
  openAgentHistoryProvidersDir: () => Promise<{ ok: boolean }>
}

export interface SubscriptionElectronApi {
  onProcessOutput: ElectronApiSubscription<ProcessOutputEvent>
  onRunTaskProgress: ElectronApiSubscription<RunTaskProgressEvent>
  onAgentHistoryChanged: ElectronApiSubscription<{ projectId: string; bursts: number }>
  onRunTaskConfigChanged: ElectronApiSubscription<string>
  onProcessStatus: ElectronApiSubscription<ProcessStatusEvent>
  onProcessExit: ElectronApiSubscription<ProcessExitEvent>
  onTerminalInventoryChanged: ElectronApiSubscription<TerminalInventoryEvent>
  onShellPoolEvent: ElectronApiSubscription<import('./shellPool').ShellPoolEvent>
  onRuntimeStateChanged: ElectronApiSubscription<RuntimeStateChangedEvent>
  onAiCommitOutput: ElectronApiSubscription<ProcessOutputEvent>
  onAiCommitStatus: ElectronApiSubscription<AiCommitStatusEvent>
  onAgentHookEvent: ElectronApiSubscription<AgentHookEnvelope>
  /** Agent Runtime 广播：快照 / 带 seq 的事件 / 会话元信息 / native 瞬时信号 / 认证结果。 */
  onAgentRuntimeEvent: ElectronApiSubscription<import('./agentRuntime/runtimeApi').AgentRuntimeBroadcast>
  /** agent_servers.json 被外部修改（设置页之外的手改）：重载自定义 Agent 列表。 */
  onAgentRuntimeAgentsChanged: ElectronApiSubscription<void>
  onBrowserAgentStatus: ElectronApiSubscription<import('./browserAgent/types').LocalAgentBrowserStatus>
  onBrowserPanelState: ElectronApiSubscription<BrowserPanelViewState>
  /** Agent 在某个标签上操作：renderer 的「聚焦」模式据此把面板切到该标签。 */
  onBrowserPanelAgentActivity: ElectronApiSubscription<BrowserPanelAgentActivityEvent>
  onBrowserPanelTabAdded: ElectronApiSubscription<BrowserPanelTabAddedEvent>
  onBrowserPanelTabRemoved: ElectronApiSubscription<BrowserPanelTabRemovedEvent>
  /** 浏览器下载进度/终态（进行中节流推送）。 */
  onBrowserPanelDownload: ElectronApiSubscription<BrowserPanelDownloadEvent>
  /** 页面内采集到一条网页标注 / 标注模式结束。 */
  onBrowserPanelAnnotation: ElectronApiSubscription<BrowserPanelAnnotationEvent>
  onBrowserPanelGuestGesture: ElectronApiSubscription<{ tabId: string; message: BrowserPanelGuestGestureMessage }>
  onBrowserPanelGuestShortcut: ElectronApiSubscription<{ tabId: string; message: BrowserPanelGuestShortcutMessage }>
  /** 主进程向 <webview> 模式标签下发的导航/刷新指令。 */
  onBrowserPanelWebviewCommand: ElectronApiSubscription<BrowserPanelWebviewCommandEvent>
  /** 顶层浏览器卡片窗开关状态（主窗口据此让位/恢复应用内面板）。 */
  onBrowserPanelCardState: ElectronApiSubscription<BrowserPanelCardStateEvent>
  /** 卡片窗移动/缩放后的矩形：renderer 收到后写 localStorage（主进程读不到）。 */
  onBrowserPanelCardBounds: ElectronApiSubscription<BrowserPanelGuestRect>
  /** 卡片窗显示状态（最大化 / 全屏查看 / 只看网页）变化：renderer 收到后写 localStorage。 */
  onBrowserPanelCardDisplayState: ElectronApiSubscription<BrowserPanelCardDisplayState>
  onApprovalEvent: ElectronApiSubscription<import('./approval/types').ApprovalEvent>
  onRemoteGatewayEvent: ElectronApiSubscription<RemoteGatewayEvent>
  onApprovalOpenThread: ElectronApiSubscription<import('./localAgent/types').LocalAgentOpenThreadRequest>
  onTranscriptImported: ElectronApiSubscription<TranscriptImportedEvent>
  onTranscriptFilesChanged: ElectronApiSubscription<TranscriptFilesChangedEvent>
  onRequirementFilesChanged: ElectronApiSubscription<RequirementFilesChangedEvent>
  onProjectTreeChanged: ElectronApiSubscription<ProjectTreeChangedEvent>
  /** 聚焦文件被编辑器外部改动时推送；renderer 据此触发一次重载/提示，替代 mtime 轮询。 */
  onProjectFileExternalChange: ElectronApiSubscription<ProjectFileExternalChangeEvent>
  onBrowserAiProgress: ElectronApiSubscription<import('./types').BrowserAiTaskProgressEvent>
  /** 连接/浏览器/任务状态变化后的完整快照（替代设置页轮询）。 */
  onBrowserAiSnapshot: ElectronApiSubscription<BrowserAiSnapshot>
  /** AI Gateway 启停、绑定、配置变化后的状态推送（替代设置页轮询）。 */
  onAiGatewayStatus: ElectronApiSubscription<AiGatewayStatus>
  /** Agent 日志（AI Gateway 请求记录 / Hook 事件）新增或清空。 */
  onAgentLogsChanged: ElectronApiSignalSubscription
  /** 进程端口清单变化；首次订阅即开始后台扫描，取消订阅后停止。 */
  onProcessPortsChanged: ElectronApiSubscription<ProcessPortInventory>
  onBrowserScreenshotProgress: ElectronApiSubscription<BrowserScreenshotProgress>
  onBrowserScreenshotViewerData: ElectronApiSubscription<import('./types').BrowserScreenshotViewerPayload>
  onWindowState: ElectronApiSubscription<WindowStateEvent>
  /** 当前窗口真实进入/退出系统全屏（浏览器面板「全屏查看」的权威状态来源）。 */
  onWindowFullscreenState: ElectronApiSubscription<WindowFullscreenStateEvent>
  onAppNavigate: ElectronApiSubscription<AppNavigateEvent>
  onCodeFocusSearch: ElectronApiSignalSubscription
  onCodeToggleViewMode: ElectronApiSignalSubscription
  onGlobalHomeShortcut: ElectronApiSignalSubscription
  onGlobalThemeShortcut: ElectronApiSignalSubscription
  onFilePreviewOpenRequested: ElectronApiSubscription<FilePreviewOpenRequest>
}

export type ElectronApi = CoreElectronApi &
  AgentLogsElectronApi &
  AiConnectionElectronApi &
  LocalAgentElectronApi &
  AgentRuntimeElectronApi &
  BrowserAgentElectronApi &
  BrowserPanelElectronApi &
  ApprovalElectronApi &
  AiGatewayElectronApi &
  RemoteGatewayElectronApi &
  GitElectronApi &
  ProjectFileElectronApi &
  MarkdownDocumentElectronApi &
  FilePreviewElectronApi &
  DocLinkLibraryElectronApi &
  TranscriptElectronApi &
  CodeSnapshotElectronApi &
  RequirementElectronApi &
  LearningElectronApi &
  AgentCapabilityElectronApi &
  SceneElectronApi &
  SkillElectronApi &
  BrowserAiElectronApi &
  BrowserScreenshotElectronApi &
  RuntimeElectronApi &
  ProcessPortsElectronApi &
  RunTaskElectronApi &
  QuickActionsElectronApi &
  CalendarElectronApi &
  AgentHistoryElectronApi &
  SubscriptionElectronApi
