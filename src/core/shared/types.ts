export type { ConfigRecoveryInfo, ConfigRecoveryReason } from './configSchema'

import type { AiProviderPreset } from './aiProviderPresets'
import type { LocalAgentConfig } from './localAgent/types'
import type { RemoteGatewayConfig } from './remoteGateway/types'
import type { SystemToolId } from './systemTools'
import type { AiGatewayConfig, AiGatewayLogLevel, AiGatewayLogRoute, AiGatewayProtocolConversionKind, AiGatewayProviderCapabilities, AiGatewayStatus } from './types/gateway'
import type { ProjectAccentKey, ProjectType } from './types/project'
import type { RequirementGenerationSource } from './types/requirement'
import type { RuntimeSessionInfo, TmuxSessionInfo } from './types/runtime'
import type { TranscriptSession, TranscriptSourceType, TranscriptViewerMode } from './types/transcript'

export type { DroppedPathPlan, FilePreviewBinaryReadResult, FilePreviewHistoryEntry, FilePreviewKind, FilePreviewOpenRequest, FilePreviewReadResult, FilePreviewStreamResult, FilePreviewWriteResult } from './types/filePreview'
export type {
  AiGatewayClientBinding,
  AiGatewayClientBindingBackup,
  AiGatewayClientCli,
  AiGatewayConfig,
  AiGatewayLogLevel,
  AiGatewayLogRoute,
  AiGatewayModelRoute,
  AiGatewayProtocolConversionKind,
  AiGatewayProviderCapabilities,
  AiGatewayProviderConfig,
  AiGatewayStatus,
  AiGatewayUpstreamProtocol,
} from './types/gateway'
export type {
  LearningCategory,
  LearningCreateCategoryPayload,
  LearningCreateNotePayload,
  LearningNote,
  LearningNoteStatus,
  LearningNoteSummary,
  LearningSearchMatchKind,
  LearningSearchResult,
  LearningUpdateCategoryPayload,
  LearningUpdateNotePayload,
} from './types/learning'
export type {
  MarkdownDocumentDisplayMode,
  MarkdownDocumentHistoryEntry,
  MarkdownDocumentImageSaveResult,
  MarkdownDocumentReadResult,
  MarkdownDocumentWriteResult,
} from './types/markdownDocument'
export type { ProjectAccentKey, ProjectType } from './types/project'
export type {
  Requirement,
  RequirementCreatePayload,
  RequirementDispatch,
  RequirementDispatchMechanism,
  RequirementDispatchPayload,
  RequirementDispatchResult,
  RequirementFilesChangedEvent,
  RequirementGenerateMetaRequest,
  RequirementGenerateMetaResult,
  RequirementGenerationSource,
  RequirementLink,
  RequirementPriority,
  RequirementScheduleMode,
  RequirementSchedulePayload,
  RequirementSource,
  RequirementStatus,
  RequirementSummary,
  RequirementUpdatePayload,
} from './types/requirement'
export type {
  Capability,
  RecoveredSession,
  RuntimeDiagnostics,
  RuntimeEntry,
  RuntimeRegistry,
  RuntimeSessionInfo,
  RuntimeStatus,
  SessionRuntime,
  TmuxSessionInfo,
} from './types/runtime'
export type {
  TranscriptCaptureInitialText,
  TranscriptCaptureInitialTextSource,
  TranscriptFileReference,
  TranscriptMessageRange,
  TranscriptReference,
  TranscriptSession,
  TranscriptSourceType,
  TranscriptViewerMode,
} from './types/transcript'

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun'

export type BackendMode = 'tmux' | 'wsl-pty' | 'direct-pty' | 'spawn'
export type AppLocale = 'system' | 'en-US' | 'zh-CN'
export type CloseWindowBehavior = 'tray' | 'quit'
export type LaunchOnLoginDisplayMode = 'tray' | 'window'
export type AppCacheLocationMode = 'default' | 'install' | 'custom'

export type ProcessStatus = 'running' | 'stopping' | 'stopped' | 'error'
export type RunStartupMode = 'silent' | 'terminal'

export type CliTool = 'claude' | 'codex' | 'codebuddy'
export type AiRuntimeProfileKind = 'native' | 'custom'
export type AiExecutionMode = 'windows-wsl' | 'windows-native' | 'linux-native' | 'macos-native' | 'custom-script' | 'disabled'
export type AiRuntimeProfileMode = AiExecutionMode | 'inherit'
export type AiShell = 'bash' | 'zsh' | 'pwsh' | 'powershell' | 'cmd' | 'sh'
export type CodexApprovalPolicy = 'untrusted' | 'on-request' | 'on-failure' | 'never'
export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type AiCommitProfileSource = 'manual' | 'claude' | 'codex'
export type RuntimeEntrypointTarget = 'native' | 'wsl'
export type RuntimeEntrypointWslPrefix = '~/' | '$HOME/' | '${HOME}/' | '/'

export interface RuntimeEntrypointConfig {
  /** Explicit execution target for custom-script runtime entrypoint. */
  target: RuntimeEntrypointTarget
  /** Effective path passed to the launcher, kept for simple provider consumption. */
  path: string
  /** WSL path prefix selected in the UI when target is "wsl". */
  wslPrefix?: RuntimeEntrypointWslPrefix
  /** User-entered WSL path suffix after wslPrefix. */
  wslRelativePath?: string
}

export type StartupDefaultFilter = { type: 'all' } | { type: 'pinned' } | { type: 'running' } | { type: 'uncategorized' } | { type: 'folder'; folderId: string } | { type: 'tag'; tagId: string }

/** 支持在独立窗口中打开的 renderer 页面路径。 */
export type AppViewPath = '/learning' | '/preview' | '/agents' | '/terminals'

/** AI 提交生成通道：脚本直连 API，或经终端调用本地 CLI Agent。 */
export type AiCommitChannel = 'script' | 'agent'

export interface AiCommitConfig {
  enabled?: boolean
  activeProfileId?: string
  profiles?: AiCommitProfile[]
  loadedAgentProfileKeys?: string[]
  channel?: AiCommitChannel
  /** 本地 Agent 通道使用的 CLI 名（agent 拉起模板键或命令体）。 */
  agent?: string
  /** 本地 Agent 通道指定模型；空 = 跟随 CLI 默认。 */
  agentModel?: string
  apiBaseUrl?: string
  apiKey?: string
  model?: string
  wslPwshPath?: string
  split?: boolean
  splitMaxBatches?: number
  maxBullets?: number
}

export interface AppCacheLocationConfig {
  mode: AppCacheLocationMode
  customPath?: string
}

export interface AppCacheLocationInfo {
  mode: AppCacheLocationMode
  defaultPath: string
  installPath: string
  customPath?: string
  configuredPath: string
  activePath: string
  nextActivePath: string
  restartRequired: boolean
  usedFallback: boolean
  fallbackReason?: string
}

export interface LegacyUserDataMigrationInfo {
  sourcePath: string
  targetPath: string
  sourceExists: boolean
  migrationCompleted: boolean
}

export interface LegacyUserDataMigrationResult {
  ok: boolean
  sourcePath: string
  targetPath: string
  copiedCount: number
  error?: string
}

/** 设置里「加密明文密钥」的状态：不做启动时自动迁移，由用户手动点一下。 */
export interface PlaintextSecretMigrationInfo {
  /** config.json 里还剩多少条明文密钥 */
  pendingCount: number
  /** 系统安全存储（Windows DPAPI）是否可用；不可用时无法加密 */
  encryptionAvailable: boolean
}

export interface PlaintextSecretMigrationResult {
  encryptionAvailable: boolean
  /** 本次搬进加密库的条数 */
  migrated: number
  /** 迁移后仍为明文的条数（正常为 0） */
  remainingCount: number
  error?: string
}

/** 设置里「一键恢复密钥」的状态：从旧密钥库 + config.json 历史快照里把空着的密钥补回来。 */
export interface SecretRecoveryInfo {
  /** 当前为空、但能从历史快照里找回来的密钥条数 */
  recoverableCount: number
  /** 旧密钥库里存在但本应用身份解不开的条数（只能重填） */
  lockedCount: number
  /** 可用的历史快照文件名（去重、新的在前） */
  sources: string[]
}

export interface SecretRecoveryResult {
  ok: boolean
  /** 本次真正补回的条数 */
  recovered: number
  /** 仍有密文解不开、需要重填的条数 */
  lockedCount: number
  sources: string[]
  error?: string
}

export interface BrowserDataCacheRootInfo {
  rootPath: string
  browserDataPath: string
  rootExists: boolean
  browserDataExists: boolean
  browserDataDetected: boolean
  sourceEqualsTarget: boolean
}

export type BrowserDataOperationStatus = 'deleted' | 'not-found' | 'failed' | 'skipped-same-path'

export interface BrowserDataOperationItemResult {
  name: string
  rootPath?: string
  sourcePath?: string
  targetPath?: string
  status: BrowserDataOperationStatus
  error?: string
}

export interface BrowserDataMaintenanceInfo {
  currentBrowserDataPath: string
  oldCacheRootPath: string
  oldBrowserDataPath: string
  oldCacheRootPaths: string[]
  oldBrowserDataPaths: string[]
  oldCacheRoots: BrowserDataCacheRootInfo[]
  oldCacheRootExists: boolean
  oldBrowserDataExists: boolean
  oldBrowserDataDetected: boolean
  sourceEqualsTarget: boolean
  dataLossItems: string[]
  cleanupItems: string[]
}

export interface BrowserDataCleanupResult {
  info: BrowserDataMaintenanceInfo
  items: BrowserDataOperationItemResult[]
}

export interface AiCommitProfile {
  id: string
  name: string
  source?: AiCommitProfileSource
  sourceKey?: string
  apiBaseUrl?: string
  apiKey?: string
  model?: string
}

export type AiConnectionTestProtocol = 'openai_chat' | 'openai_responses' | 'anthropic_messages'

export interface AiConnectionTestRequest {
  baseUrl: string
  apiKey?: string
  apiKeyEnv?: string
  model: string
  protocol: AiConnectionTestProtocol
}

export interface AiConnectionTestResult {
  ok: boolean
  statusCode?: number
  response?: string
  error?: string
  durationMs: number
}

export interface AiEnvironmentConfig {
  mode: AiExecutionMode
  wslDistro?: string
  shell?: AiShell
  runtimeEntrypointConfig?: RuntimeEntrypointConfig
  runtimeEntrypoint?: string
  runtimeEntrypointHistoryEntries?: RuntimeEntrypointConfig[]
  runtimeEntrypointHistory?: string[]
  runtimePassProjectPath?: boolean
  aiCommitEntrypoint?: string
}

export interface AiRuntimeProfile {
  id: string
  name: string
  /** native runs inside the selected Runtime mode; custom can also receive project path/env metadata. */
  kind: AiRuntimeProfileKind
  /** inherit keeps using the global Runtime execution mode; any concrete value overrides it for this profile. */
  mode?: AiRuntimeProfileMode
  /** Compatibility/default hint for built-in Claude/Codex profiles. */
  cli?: CliTool
  /** Command or script to execute after entering the project directory. */
  command?: string
  /** Extra arguments appended to command. */
  args?: string[]
  /** Extra environment variables available to the launched AI process. */
  env?: Record<string, string>
  /** For custom profiles, append the resolved project path as the final positional argument. */
  passProjectPath?: boolean
}

export interface ClaudeBashrcConfig {
  anthropicBaseUrl: string
  anthropicAuthToken: string
  anthropicModel: string
  anthropicDefaultOpusModel: string
  anthropicDefaultSonnetModel: string
  anthropicDefaultHaikuModel: string
  claudeCodeSubagentModel: string
}

export interface ClaudeRuntimeProfileGatewayBinding {
  enabled: boolean
  providerId: string
  /** Legacy optional fields kept for reading older saved gateway profile bindings. */
  modelAlias?: string
  upstreamModel?: string
  /** Legacy backup shape. New configs keep direct Claude settings in ClaudeRuntimeProfile.config. */
  directConfig?: ClaudeBashrcConfig
}

export interface ClaudeRuntimeProfile {
  id: string
  name: string
  config: ClaudeBashrcConfig
  gateway?: ClaudeRuntimeProfileGatewayBinding
}

export interface CodexModelProviderConfig {
  name: string
  model: string
  baseUrl: string
  wireApi: string
  requiresOpenaiAuth: boolean
  envKey: string
}

export interface CodexConfig {
  modelProvider: string
  model: string
  modelReasoningEffort: string
  preferredAuthMethod: string
  approvalPolicy: CodexApprovalPolicy
  sandboxMode: CodexSandboxMode
  approvalsReviewer: string
  modelProviders: Record<string, CodexModelProviderConfig>
}

export interface CodexEnvironmentScope {
  target: 'wsl' | 'native'
  hostPlatform: 'windows' | 'linux' | 'macos'
  runtimeMode: AiExecutionMode
  homePath: string
  configPath: string
  envStorage: 'bashrc' | 'windows-user-env'
  envStoragePath: string
}

export interface CodexSettingsSnapshot {
  scope: CodexEnvironmentScope
  providerApiKeys: Record<string, string>
  configExists: boolean
  config: CodexConfig
}

export type CodexSettingsSnapshotMap = Record<string, CodexSettingsSnapshot>

export interface CodexSettingsInput {
  providerApiKeys: Record<string, string>
  config: CodexConfig
}

export interface CodexSettingsSaveResult {
  snapshot: CodexSettingsSnapshot
  appConfig: AppConfig
}

export interface AiGatewayLogEntry {
  id: string
  timestamp: number
  level: AiGatewayLogLevel
  route: AiGatewayLogRoute
  requestMethod: string
  requestPath: string
  message: string
  providerId?: string
  providerName?: string
  upstreamUrl?: string
  profileId?: string
  model?: string
  stream?: boolean
  statusCode?: number
  contentType?: string
  authSource?: string
  authToken?: string
  errorCode?: string
  eventCount?: number
  attempt?: number
  maxAttempts?: number
  bodyPreview?: string
}

export interface AiGatewaySaveConfigResult {
  config: AiGatewayConfig
  status: AiGatewayStatus
  appConfig: AppConfig
}

export interface AiGatewayBindingResult {
  config: AiGatewayConfig
  status: AiGatewayStatus
  appConfig: AppConfig
}

export interface CodexGatewayBinding {
  enabled: boolean
  scopeKey: string
  providerId: string
  directSnapshot?: CodexSettingsSnapshot
  updatedAt?: string
}

export type CodexGatewayBindingMap = Record<string, CodexGatewayBinding>

export interface CodexGatewayBindingSaveInput {
  enabled: boolean
  providerId?: string
  providerApiKeys: Record<string, string>
  config: CodexConfig
}

export interface CodexGatewayBindingResult {
  binding: CodexGatewayBinding
  snapshot: CodexSettingsSnapshot
  config: AiGatewayConfig
  status: AiGatewayStatus
  appConfig: AppConfig
}

export type AiCommitStatus = 'idle' | 'running' | 'success' | 'error'

export interface AiCommitRunOverride {
  split?: boolean
  splitMaxBatches?: number
  maxBullets?: number
  channel?: AiCommitChannel
  agent?: string
  agentModel?: string
}

export interface AiCommitAgentModelsRequest {
  repoRoot?: string
  agent: string
}

export interface AiCommitAgentModelsResult {
  agent: string
  ok: boolean
  models: string[]
  /** help / cache / none：候选来源，none 表示该 agent 无法提前获取模型列表。 */
  source: 'help' | 'cache' | 'none'
  error?: string
}

export interface AiCommitPromptRequest {
  repoRoot: string
  override?: AiCommitRunOverride
}

export interface AiCommitPromptResult {
  ok: boolean
  channel: AiCommitChannel
  /** 本次通道真正会喂给模型/agent 的完整提示词，失败时可复制到网页版模型手动产出。 */
  prompt: string
  error?: string
}

export type AiCommitUndoStatus = 'available' | 'closed' | 'expired' | 'undone'
export type AiCommitUndoCloseReason = 'expired' | 'left-pane' | 'new-run' | 'manual' | 'undone' | 'head-changed'

export interface AiCommitUndoState {
  repoRoot: string
  runId: string
  beforeHead?: string
  afterHead: string
  commitCount: number
  status: AiCommitUndoStatus
  createdAt: number
  expiresAt: number
  authStartedAt?: number
  authExpiresAt?: number
  closedAt?: number
  closeReason?: AiCommitUndoCloseReason
}

export interface AiCommitTaskSnapshot {
  projectId: string
  repoRoot: string
  runId: string
  status: Exclude<AiCommitStatus, 'idle'>
  output: string
  startedAt: number
  updatedAt: number
  finishedAt?: number
  override?: AiCommitRunOverride
  undo?: AiCommitUndoState
  undoSuppressedAt?: number
  undoSuppressedReason?: AiCommitUndoCloseReason
}

export interface AiCommitUndoResult {
  projectId: string
  repoRoot: string
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  error?: string
  undo?: AiCommitUndoState
}

export type AgentHookProvider = 'claude-code' | 'codex-cli' | 'local-agent' | 'unknown'

export type AgentHookCanonicalEvent =
  | 'session-start'
  | 'session-end'
  | 'user-prompt-submit'
  | 'pre-tool-use'
  | 'permission-request'
  | 'post-tool-use'
  | 'post-tool-use-failure'
  | 'post-tool-batch'
  | 'stop'
  | 'stop-failure'
  | 'pre-compact'
  | 'post-compact'
  | 'subagent-start'
  | 'subagent-stop'
  | 'task-created'
  | 'task-completed'
  | 'notification'
  | 'file-changed'
  | 'cwd-changed'
  | 'config-change'
  | 'worktree-create'
  | 'worktree-remove'
  | 'teammate-idle'
  | 'question'
  | 'unknown'

/** 可作为通知触发条件的钩子事件（飞书与桌面通知共用这份枚举）。 */
export type AgentHookNotifyEvent = 'stop' | 'stop-failure' | 'session-end' | 'permission-request' | 'question'

export const AGENT_HOOK_NOTIFY_EVENTS: readonly AgentHookNotifyEvent[] = ['stop', 'stop-failure', 'session-end', 'permission-request', 'question']

/** 兼容旧命名：飞书触发事件与通用通知事件同一套枚举。 */
export type AgentHookFeishuNotifyEvent = AgentHookNotifyEvent

export interface AgentHookEnvelope {
  schemaVersion: 1
  provider: AgentHookProvider
  providerEvent: string
  canonicalEvent: AgentHookCanonicalEvent
  eventId: string
  receivedAt: number
  sessionId?: string
  turnId?: string
  cwd?: string
  toolName?: string
  agentId?: string
  agentType?: string
  permissionMode?: string
  raw: unknown
}

export interface AgentHookGatewayConfig {
  enabled?: boolean
  host?: string
  port?: number
  token?: string
  maxBodyBytes?: number
  recentEventLimit?: number
  transcriptImport?: {
    enabled?: boolean
    token?: string
    openViewerByDefault?: boolean
  }
  /** 内置 Agent 生命周期事件是否注入钩子事件流（提问/审批/完成），飞书与 Agent 日志共用。 */
  localAgent?: {
    enabled?: boolean
  }
  /** 桌面系统通知渠道：与飞书一样订阅钩子事件流，按 notifyOn 过滤。 */
  desktop?: {
    enabled?: boolean
    notifyOn?: AgentHookFeishuNotifyEvent[]
  }
  feishu?: {
    enabled?: boolean
    appId?: string
    appSecret?: string
    receiveId?: string
    receiveIdType?: 'open_id' | 'user_id' | 'union_id' | 'email' | 'chat_id'
    notifyOn?: AgentHookFeishuNotifyEvent[]
  }
}

export interface ShortcutPreferencesConfig {
  /** Open the main transcript viewer after Ctrl/Cmd+Shift+K quick capture imports content. */
  quickTranscriptCaptureOpenViewer?: boolean
  /** Global accelerator that toggles the floating terminal layer; 'disabled' turns it off. */
  floatingTerminalToggleAccelerator?: FloatingTerminalToggleAccelerator
  /** In-app accelerator that toggles the built-in browser panel on the code page; 'disabled' turns it off. */
  browserPanelToggleAccelerator?: BrowserPanelToggleAccelerator
  /** Behavior of the global Ctrl/Cmd+Alt+H shortcut: navigate home (default) or only restore the main window. */
  globalHomeShortcutBehavior?: GlobalHomeShortcutBehavior
}

export type GlobalHomeShortcutBehavior = 'home' | 'restore-window'

export const GLOBAL_HOME_SHORTCUT_BEHAVIORS: readonly GlobalHomeShortcutBehavior[] = ['home', 'restore-window']

export type FloatingTerminalToggleAccelerator = 'CommandOrControl+J' | 'CommandOrControl+Shift+J' | 'CommandOrControl+`' | 'disabled'

export const FLOATING_TERMINAL_TOGGLE_ACCELERATORS: readonly FloatingTerminalToggleAccelerator[] = ['CommandOrControl+J', 'CommandOrControl+Shift+J', 'CommandOrControl+`', 'disabled']

export type BrowserPanelToggleAccelerator = 'CommandOrControl+B' | 'CommandOrControl+Shift+B' | 'CommandOrControl+Alt+B' | 'disabled'

export const BROWSER_PANEL_TOGGLE_ACCELERATORS: readonly BrowserPanelToggleAccelerator[] = ['CommandOrControl+B', 'CommandOrControl+Shift+B', 'CommandOrControl+Alt+B', 'disabled']

/** 内置浏览器面板 webview 的持久 session partition：外站 Cookie/登录态在重启后保留。 */
export const APP_BROWSER_WEBVIEW_PARTITION = 'persist:app-browser'

/** WebContentsView 版别名：值与旧常量相同，登录态延续。 */
export const APP_BROWSER_PARTITION = APP_BROWSER_WEBVIEW_PARTITION

/** 反自动化站点（BOSS 直聘等）的独立干净分区：沿用 §4 对照实验验证过的分区名。 */
export const APP_BROWSER_CLEAN_PARTITION = 'persist:wb-webview-probe-strict'

/** 内置浏览器 webview 的标记属性值：主进程 will-attach-webview 据此放行外网 URL。 */
export const APP_BROWSER_WEBVIEW_MARKER = '1'

/** 浮动终端停靠方位。 */
export type FloatingTerminalDock = 'top' | 'bottom' | 'left' | 'right'

/** 终端集合面板（Ctrl+J）几何与显隐（进程运行态不入 config，重启只恢复面板几何）。 */
export interface FloatingTerminalPanelState {
  dock: FloatingTerminalDock
  /** 停靠时占宽/高比例，clamp [0.2, 0.8]。 */
  sizeRatio: number
  /** 右侧终端列表宽度（px），clamp [160, 360]；缺省按默认 208。 */
  listWidth?: number
  /** 右侧终端列表是否折叠（双击拖拽分隔线切换）；折叠后列表不占宽度。 */
  listCollapsed?: boolean
  /** 面板隐藏时不渲染，但会话在主进程继续保活，可在 设置 → 日志 查看。 */
  hidden: boolean
}

export interface AgentHookGatewayStatus {
  enabled: boolean
  running: boolean
  host: string
  port: number
  url: string
  tokenConfigured: boolean
  recentEventCount: number
  transcriptImportEnabled: boolean
  transcriptImportUrl: string
  transcriptProjectsUrl: string
  transcriptProjectIdUrl: string
  transcriptSkillUrl: string
  transcriptImportTokenConfigured: boolean
  error?: string
}

export type AgentLogSource = 'ai-gateway' | 'agent-hooks'
export type AgentLogLevel = 'info' | 'warn' | 'error'

export interface AgentLogsConfig {
  enabled?: boolean
}

export interface AgentLogSummary {
  id: string
  source: AgentLogSource
  title: string
  timestamp: number
  level: AgentLogLevel
  route?: AiGatewayLogRoute
  requestMethod?: string
  requestPath?: string
  providerEvent?: string
  canonicalEvent?: AgentHookCanonicalEvent
  provider?: AgentHookProvider
  providerId?: string
  providerName?: string
  model?: string
  profileId?: string
  statusCode?: number
  durationMs?: number
  stream?: boolean
  eventCount?: number
  streamRetryAttempt?: number
  maxStreamRetryAttempts?: number
  timeoutRetryAttempt?: number
  maxTimeoutRetryAttempts?: number
  truncated?: boolean
  cwd?: string
  toolName?: string
}

export interface StructuredJsonSnapshot {
  contentType?: string
  sizeBytes?: number
  truncated?: boolean
  parseError?: string
  rawText?: string
  parsed?: unknown
}

export interface StructuredHttpRequestSnapshot {
  method: string
  path: string
  url?: string
  query?: Record<string, string | string[]>
  headers: Record<string, string | string[]>
  body?: StructuredJsonSnapshot
}

export interface StructuredHttpResponseSnapshot {
  statusCode: number
  headers?: Record<string, string | string[]>
  body?: StructuredJsonSnapshot
}

export interface AiGatewayToolValidationEntry {
  index: number
  id?: string
  name?: string
  rawArguments?: string
  parsedArguments?: unknown
  schemaValid: boolean
  validationErrors: string[]
  diagnosticWarnings?: string[]
  forwarded: boolean
}

export interface AiGatewayProtocolDiagnostics {
  conversion?: AiGatewayProtocolConversionKind
  providerCapabilities?: AiGatewayProviderCapabilities
  lossyWarnings?: string[]
  toolValidation?: AiGatewayToolValidationEntry[]
  unsupportedFeature?: {
    kind: string
    remediation?: string
  }
}

export interface AiGatewayLogDetail {
  source: 'ai-gateway'
  summary: AgentLogSummary
  meta: {
    requestId: string
    route: AiGatewayLogRoute
    providerId?: string
    providerName?: string
    profileId?: string
    model?: string
    durationMs?: number
    authSource?: string
    authToken?: string
    streamRetryAttempt?: number
    maxStreamRetryAttempts?: number
    timeoutRetryAttempt?: number
    maxTimeoutRetryAttempts?: number
  }
  ingressRequest?: StructuredHttpRequestSnapshot
  normalizedRequest?: StructuredJsonSnapshot
  protocolDiagnostics?: AiGatewayProtocolDiagnostics
  upstreamRequest?: StructuredHttpRequestSnapshot
  upstreamResponse?: StructuredHttpResponseSnapshot
  clientResponse?: StructuredHttpResponseSnapshot
  stream?: {
    requested?: boolean
    enabled: boolean
    upstreamEventCount?: number
    previewEvents?: unknown[]
    merged?: {
      upstreamText?: StructuredJsonSnapshot
      upstreamPayload?: StructuredJsonSnapshot
      clientText?: StructuredJsonSnapshot
      clientPayload?: StructuredJsonSnapshot
      finishReason?: string | null
      usage?: unknown
    }
  }
  error?: {
    code?: string
    message: string
  }
}

export interface AgentHookLogDetail {
  source: 'agent-hooks'
  summary: AgentLogSummary
  meta: {
    requestId: string
    provider: AgentHookProvider
    providerEvent: string
    canonicalEvent: AgentHookCanonicalEvent
    durationMs?: number
  }
  ingressRequest?: StructuredHttpRequestSnapshot
  normalizedEnvelope?: unknown
  payload?: StructuredJsonSnapshot
  error?: {
    code?: string
    message: string
  }
}

export type AgentLogDetail = AiGatewayLogDetail | AgentHookLogDetail

export interface SkillCategory {
  id: string
  name: string
  parentId?: string
  sort: number
  createdAt: number
  updatedAt: number
}

export interface SkillSummary {
  id: string
  title: string
  categoryId?: string
  tags: string[]
  enabled: boolean
  createdAt: number
  updatedAt: number
  excerpt: string
}

export interface Skill extends SkillSummary {
  contentMd: string
}

export interface SkillCreatePayload {
  title?: string
  categoryId?: string
  tags?: string[]
  enabled?: boolean
  contentMd?: string
}

export interface SkillUpdatePayload {
  skillId: string
  title: string
  categoryId?: string
  tags: string[]
  enabled: boolean
  contentMd: string
}

export interface SkillCreateCategoryPayload {
  name: string
  parentId?: string
}

export interface SkillUpdateCategoryPayload {
  categoryId: string
  name: string
}

export interface BrowserAiPreferences {
  defaultSkillIds: string[]
  defaultNoteIds: string[]
  includeCurrentNoteByDefault: boolean
  savePromptByDefault: boolean
}

export type BrowserAiMode = 'managed-edge' | 'external-cdp'

/** The adapter used to interact with the configured web AI site. */
export type BrowserAiSite = 'generic-web' | 'chatgpt-web'

export type BrowserAiTaskStatus = 'idle' | 'starting' | 'connecting' | 'needs-login' | 'opening-page' | 'sending' | 'waiting-response' | 'completed' | 'failed' | 'cancelled'

export type BrowserAiTaskRecordStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export type BrowserAiTaskStepId = 'prepare-task' | 'connect-edge' | 'open-conversation' | 'check-login' | 'find-composer' | 'fill-prompt' | 'submit-prompt' | 'wait-response' | 'read-answer' | 'completed' | 'failed' | 'cancelled'

export type BrowserAiTaskStepStatus = 'pending' | 'active' | 'completed' | 'failed' | 'cancelled'

export interface BrowserAiTaskStep {
  id: BrowserAiTaskStepId
  status: BrowserAiTaskStepStatus
  startedAt?: number
  updatedAt: number
  completedAt?: number
  elapsedMs?: number
  message?: string
  detail?: string
}

export type BrowserAiConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'needs-login' | 'error'

export type BrowserAiErrorCode =
  | 'BROWSER_NOT_FOUND'
  | 'CDP_UNAVAILABLE'
  | 'LOGIN_REQUIRED'
  | 'SITE_NOT_RECOGNIZED'
  | 'COMPOSER_NOT_FOUND'
  | 'SUBMIT_FAILED'
  | 'RESPONSE_TIMEOUT'
  | 'RESPONSE_EMPTY'
  | 'BROWSER_DISCONNECTED'
  | 'SITE_LIMIT_OR_ERROR'
  | 'CONTEXT_INVALID'
  | 'CONTEXT_TOO_LARGE'
  | 'TASK_ALREADY_RUNNING'
  | 'TASK_CANCELLED'
  | 'LEARNING_NOTE_NOT_FOUND'
  | 'SAVE_RESULT_FAILED'
  | 'TASK_RECORD_NOT_FOUND'
  | 'TASK_RECORD_SAVE_FAILED'
  | 'UNKNOWN'

export interface BrowserAiConfig {
  enabled: boolean
  mode: BrowserAiMode
  edgeExecutablePath?: string
  cdpHost: '127.0.0.1'
  cdpPort?: number
  site: BrowserAiSite
  siteUrl: string
  sites: BrowserAiSiteProfile[]
  activeSiteId: string
  keepBrowserRunning: boolean
  headless: boolean
  learningHeadless: boolean
  responseTimeoutMs: number
}

export interface BrowserAiSiteProfile {
  id: string
  name: string
  url: string
  site: BrowserAiSite
}

export interface BrowserAiTaskResult {
  taskId: string
  status: 'completed' | 'failed' | 'cancelled'
  answer?: string
  sourceLabels: string[]
  startedAt: number
  completedAt: number
  recordId?: string
  steps: BrowserAiTaskStep[]
  errorCode?: BrowserAiErrorCode
  errorMessage?: string
}

export interface BrowserAiSnapshot {
  config: BrowserAiConfig
  connection: BrowserAiConnectionStatus
  browserRunning: boolean
  profilePath: string
  taskStatus: BrowserAiTaskStatus
  activeTaskId?: string
  lastResult?: BrowserAiTaskResult
  errorCode?: BrowserAiErrorCode
  errorMessage?: string
}

export interface BrowserAiContextSource {
  kind: 'skill' | 'learning-note' | 'personal-context' | 'browser-history' | 'task'
  label: string
  content: string
  included: boolean
  referenceId?: string
}

export interface BrowserAiContextSourceSummary {
  kind: BrowserAiContextSource['kind']
  label: string
  referenceId?: string
  included: boolean
  sensitive: boolean
  characterCount: number
}

export interface BrowserAiRunTaskPayload {
  site: BrowserAiSite
  task?: string
  sources: BrowserAiContextSource[]
  responseFormat?: string
  /** Explicit opt-in to retain the complete source content for later reuse. */
  savePrompt?: boolean
}

export interface BrowserAiContextPreview {
  prompt: string
  characterCount: number
  sourceLabels: string[]
  sources: BrowserAiContextSourceSummary[]
  site: BrowserAiSite
}

export interface BrowserAiConnectionTestResult {
  status: BrowserAiConnectionStatus
  site: BrowserAiSite
  loggedIn: boolean
  message?: string
  errorCode?: BrowserAiErrorCode
}

export type BrowserScreenshotStage = 'analyzing' | 'preparing' | 'capturing' | 'composing' | 'saving' | 'completed' | 'failed' | 'cancelled'

export type BrowserScreenshotErrorCode = 'BROWSER_NOT_CONNECTED' | 'TARGET_NOT_FOUND' | 'PAGE_NOT_SUPPORTED' | 'CAPTURE_TIMEOUT' | 'IMAGE_TOO_LARGE' | 'CAPTURE_CANCELLED' | 'COMPOSE_FAILED' | 'RESTORE_WARNING' | 'TASK_ALREADY_RUNNING' | 'UNKNOWN'

export type BrowserScreenshotFixedElementPolicy = 'keep' | 'hide' | 'keep-once'

export type BrowserScreenshotMarkedElementPolicy = 'hide' | 'keep-once' | 'keep-first'

export interface BrowserScreenshotMarkedElement {
  framePath: number[]
  selector: string
  policy: BrowserScreenshotMarkedElementPolicy
}

export type BrowserScreenshotCaptureMode = 'standard' | 'precise'

export interface BrowserScreenshotTarget {
  id: string
  title: string
  url: string
  isClosed: boolean
  isActiveCandidate: boolean
}

export type BrowserScreenshotTargetsChanged = BrowserScreenshotTarget[]

export interface BrowserScreenshotViewerPayload {
  pngBase64: string
  title: string
  width?: number
  height?: number
}

export interface BrowserScreenshotRequest {
  targetId?: string
  url?: string
  captureMode?: BrowserScreenshotCaptureMode
  fixedElementPolicy?: BrowserScreenshotFixedElementPolicy
  markedElements?: BrowserScreenshotMarkedElement[]
  forceSegmented?: boolean
  maxHeight?: number
  maxDurationMs?: number
}

export interface BrowserScreenshotProgress {
  taskId: string
  stage: BrowserScreenshotStage
  message?: string
  currentSegment?: number
  totalSegments?: number
  percent?: number
  warning?: string
  errorCode?: BrowserScreenshotErrorCode
}

export interface BrowserScreenshotResult {
  taskId: string
  status: 'completed' | 'failed' | 'cancelled'
  pngBase64?: string
  title?: string
  url?: string
  width?: number
  height?: number
  startedAt: number
  completedAt: number
  warnings: string[]
  errorCode?: BrowserScreenshotErrorCode
  errorMessage?: string
}

/** 对预览 webview（guest WebContents）发起的本地整页截图请求。 */
export interface PreviewPageCaptureRequest {
  webContentsId: number
  maxHeight?: number
  maxDurationMs?: number
}

export interface PreviewPageCaptureResult {
  taskId: string
  status: 'completed' | 'failed' | 'cancelled'
  pngBase64?: string
  width?: number
  height?: number
  errorCode?: BrowserScreenshotErrorCode
  errorMessage?: string
}

export interface BrowserAiTaskProgressEvent {
  taskId: string
  status: BrowserAiTaskStatus
  sourceLabels: string[]
  characterCount?: number
  message?: string
  errorCode?: BrowserAiErrorCode
  step?: BrowserAiTaskStep
  steps?: BrowserAiTaskStep[]
}

export interface BrowserAiTaskRecordSite {
  site: BrowserAiSite
  name: string
  url: string
}

export interface BrowserAiTaskRecordSource {
  kind: BrowserAiContextSource['kind']
  label: string
  referenceId?: string
  included: boolean
  sensitive: boolean
  characterCount: number
  content?: string
}

export interface BrowserAiTaskRecordInput {
  task?: string
  responseFormat?: string
  sources: BrowserAiTaskRecordSource[]
  promptSaved: boolean
}

export interface BrowserAiTaskRecord {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  startedAt: number
  completedAt?: number
  site: BrowserAiTaskRecordSite
  sources: BrowserAiTaskRecordSource[]
  status: BrowserAiTaskRecordStatus
  answer?: string
  steps: BrowserAiTaskStep[]
  errorCode?: BrowserAiErrorCode
  errorMessage?: string
  input: BrowserAiTaskRecordInput
}

export interface BrowserAiTaskRecordSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  startedAt: number
  completedAt?: number
  status: BrowserAiTaskRecordStatus
  siteName: string
  taskExcerpt: string
  sourceLabels: string[]
  answerExcerpt: string
  errorCode?: BrowserAiErrorCode
}

export interface BrowserAiSaveTaskRecordPayload {
  recordId: string
  title: string
  savePrompt?: boolean
}

export interface BrowserAiTaskRecordIdPayload {
  recordId: string
}

export interface BrowserAiSaveResultPayload {
  mode: 'new-note' | 'append-note'
  noteId?: string
  title?: string
  answer: string
}

export interface TranscriptImportPayload {
  projectId: string
  sourceType: TranscriptSourceType
  rawText: string
  title?: string
  sourceLabel?: string
  processId?: string
  capturedAt?: number
}

export interface TranscriptUpdatePayload {
  projectId: string
  transcriptId: string
  rawText: string
  title?: string
}

export interface TranscriptGatewayImportPayload {
  projectId: string
  rawText: string
  title?: string
  sourceType?: TranscriptSourceType
  sourceLabel?: string
  processId?: string
  capturedAt?: number
  openViewer?: boolean
}

export interface TranscriptExternalImportPayload {
  projectId?: string
  projectPath?: string
  sourceType?: TranscriptSourceType
  rawText: string
  title?: string
  sourceLabel?: string
  processId?: string
  capturedAt?: number
  openViewer?: boolean
}

export interface TranscriptImportProjectTarget {
  projectId: string
  projectPath: string
  name: string
  customName?: string
  displayName: string
}

export interface TranscriptImportedEvent {
  session: TranscriptSession
  openViewer?: boolean
}

/** Result of one project's `.yworkbench/transcripts` directory scan. */
export interface TranscriptFileScanSummary {
  projectId: string
  projectPath: string
  added: number
  updated: number
  removed: number
  changed: boolean
}

/** Emitted after a watched project transcript directory changed on disk. */
export interface TranscriptFilesChangedEvent {
  projectId: string
  projectPath: string
}

export interface TranscriptViewerRequest {
  projectId: string
  transcriptId: string
  initialMode?: TranscriptViewerMode
  host?: 'main-window' | 'secondary-window'
}

export interface TranscriptSessionSummary {
  id: string
  projectId: string
  sourceType: TranscriptSourceType
  title: string
  createdAt: number
  updatedAt: number
  referenceCount: number
}

export interface TranscriptShareImage {
  /** Placeholder token embedded in the snapshot HTML, replaced with a data URI in main. */
  placeholder: string
  /** Resolved file:// URL captured from the rendered preview. */
  fileUrl: string
}

export interface TranscriptShareStartPayload {
  projectId: string
  transcriptId: string
  title: string
  /** Self-contained HTML built in the renderer (styles inlined, file images as placeholders). */
  html: string
  /** file:// images that main must read and inline as data URIs before serving. */
  images?: TranscriptShareImage[]
}

export interface TranscriptShareEntry {
  token: string
  projectId: string
  transcriptId: string
  title: string
  url: string
  createdAt: number
}

export type TranscriptShareHostKind = 'wifi' | 'ethernet' | 'vpn' | 'virtual' | 'other'

export interface TranscriptShareHost {
  host: string
  interfaceName: string
  kind: TranscriptShareHostKind
}

export type TranscriptShareBindingMode = 'lan' | 'loopback'

export interface TranscriptShareStartResult {
  entry: TranscriptShareEntry
  /** Primary host presented to the user for opening the share. */
  host: string
  port: number
  bindingMode: TranscriptShareBindingMode
  hosts: TranscriptShareHost[]
}

export interface TranscriptShareListResult {
  running: boolean
  host: string
  port: number
  bindingMode: TranscriptShareBindingMode
  hosts: TranscriptShareHost[]
  entries: TranscriptShareEntry[]
}

export type GitChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'conflicted' | 'typechanged' | 'unknown'

export type GitChangeScope = 'staged' | 'unstaged' | 'untracked' | 'conflicted'

export interface GitChangedFile {
  path: string
  originalPath?: string
  indexStatus: string
  worktreeStatus: string
  kind: GitChangeKind
  scope: GitChangeScope
  staged: boolean
  unstaged: boolean
}

export interface GitBranchInfo {
  current: string
  upstream?: string
  upstreamGone: boolean
  oid?: string
  upstreamOid?: string
  ahead: number
  behind: number
  detached: boolean
  localBranches: string[]
  remoteBranches: string[]
}

export interface GitHistoryCommitInfo {
  hash: string
  shortHash: string
  subject: string
  authorName: string
  committedAt: string
  refs: string[]
  bullets: string[]
  filesChanged: number
  changedFiles: string[]
}

export type GitRepositoryLoadState = 'unloaded' | 'loading' | 'loaded' | 'dirty' | 'error'

export interface GitRepositorySummary {
  id: string
  name: string
  repoRoot: string
  relativePath: string
  isNested: boolean
  parentRepoId?: string
  gitDirPath?: string
  /** false 表示该条目是占位的根目录（未初始化 Git），真实 Git 仓库不设置该字段 */
  isGitRepository?: boolean
}

export interface GitRepositoryListResult {
  workspacePath: string
  repositories: GitRepositorySummary[]
  scannedAt: number
  truncated: boolean
  error?: string
}

// 快照层级：light 仅填充预检所需字段（branch 含 upstreamGone、changedFiles 及计数），
// recentCommits 恒为空数组且不取 upstreamOid；full 为完整快照。
// 禁止把 light 快照透传给历史类消费方（renderer 历史区只消费 full），防止把 recentCommits 覆盖为空。
export type GitSnapshotKind = 'light' | 'full'

export interface GitRepositorySnapshot {
  repoRoot: string
  isGitRepository: boolean
  repository?: GitRepositorySummary
  branch: GitBranchInfo
  changedFiles: GitChangedFile[]
  changedFileCount: number
  conflictedFileCount: number
  changedFilesSuppressed?: boolean
  /** refs/stash 是否存在；与 for-each-ref 合批读取，不增加 git 进程 */
  hasStash: boolean
  recentCommits: GitHistoryCommitInfo[]
  checkedAt: number
  error?: string
  snapshotKind?: GitSnapshotKind
}

export type GitOperationKind = 'fetch' | 'pull' | 'push' | 'merge' | 'switch' | 'switch-stash' | 'stash-pop' | 'stash-apply' | 'stash-drop' | 'stash-save' | 'commit' | 'undo-commit' | 'create-remote-branch' | 'create-local-branch' | 'delete-local-branch' | 'set-upstream'

export type GitOperationSkipReason = 'nothing-to-pull' | 'nothing-to-push' | 'missing-upstream' | 'upstream-gone' | 'dirty-worktree' | 'clean-worktree' | 'no-stash' | 'conflicts-present' | 'detached-head' | 'target-required' | 'target-is-current' | 'target-not-found' | 'already-on-target' | 'other'

// 大仓库 status 加速（阶段 6 / plan-detail §7）：opt-in，仅写仓库本地配置，绝不触碰全局配置。
export interface GitStatusOptimizationState {
  repoRoot: string
  /** core.untrackedCache（仓库本地配置，未设置时为 false） */
  untrackedCache: boolean
  /** core.fsmonitor（仓库本地配置，未设置时为 false） */
  fsmonitor: boolean
  error?: string
}

export interface GitStatusOptimizationRequest {
  repoRoot: string
  untrackedCache?: boolean
  fsmonitor?: boolean
}

export interface GitStatusOptimizationResult {
  repoRoot: string
  ok: boolean
  state?: GitStatusOptimizationState
  error?: string
}

// 项目级 Git 配置：仅读写仓库本地配置（git config --local），未设置时回退全局。
export type GitProjectConfigKey = 'user.name' | 'user.email' | 'remote.origin.url' | 'core.autocrlf'

export interface GitProjectConfigEntry {
  key: GitProjectConfigKey
  /** 当前生效值（local 优先，其次 global/默认） */
  value: string
  /** 仓库本地覆盖值；null 表示继承全局或未设置 */
  localValue: string | null
}

export interface GitProjectConfigSnapshot {
  repoRoot: string
  entries: GitProjectConfigEntry[]
  error?: string
}

export interface GitProjectConfigUpdateRequest {
  repoRoot: string
  key: GitProjectConfigKey
  /** 空串或 null 表示移除本地覆盖、回退全局 */
  value: string | null
}

export interface GitProjectConfigUpdateResult {
  repoRoot: string
  ok: boolean
  snapshot?: GitProjectConfigSnapshot
  error?: string
}

export interface GitOperationRequest {
  repoRoot: string
  operation: GitOperationKind
  message?: string
  targetBranch?: string
  remoteName?: string
  expectedHead?: string
}

export interface GitOperationResult {
  repoRoot: string
  operation: GitOperationKind
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  skipped?: boolean
  skipReason?: GitOperationSkipReason
  error?: string
  commitHead?: string
  targetBranch?: string
}

export interface GitSetFileStageRequest {
  repoRoot: string
  filePath: string
  stage: boolean
}

export interface GitSetFileStageResult {
  repoRoot: string
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  error?: string
}

export interface GitSetFilesStageRequest {
  repoRoot: string
  filePaths: string[]
  stage: boolean
}

export interface GitSetFilesStageResult {
  repoRoot: string
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  failedCount: number
  failedPaths: string[]
  error?: string
}

export interface GitFileDiffRequest {
  repoRoot: string
  filePath: string
  staged: boolean
}

export interface GitOutputLimitInfo {
  limitBytes: number
  totalBytes: number
  keptBytes: number
}

export interface GitFileDiffResult {
  repoRoot: string
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  staged: boolean
  error?: string
  outputLimit?: GitOutputLimitInfo
}

export interface GitStashFileEntry {
  path: string
  /** 取自 git --name-status 的首字母：M/A/D/R/C/T/U */
  status: string
}

export interface GitStashDetailsResult {
  repoRoot: string
  ok: boolean
  /** 最近一条 stash 的标题（含 "On <branch>: ..." 前缀） */
  subject?: string
  files: GitStashFileEntry[]
  truncated?: boolean
  error?: string
}

export interface GitStashEntry {
  /** stash@{index} 中的序号，0 为最新 */
  index: number
  ref: string
  subject: string
  /** committer date（ISO） */
  date?: string
}

export interface GitStashListResult {
  repoRoot: string
  ok: boolean
  entries: GitStashEntry[]
  error?: string
}

export type GitStashActionKind = 'apply' | 'pop' | 'drop'

export interface GitStashActionRequest {
  repoRoot: string
  index: number
  action: GitStashActionKind
}

export interface GitStashActionResult {
  repoRoot: string
  ok: boolean
  index: number
  action: GitStashActionKind
  output: string
  error?: string
  command?: string
  exitCode?: number | null
  checkedAt?: number
}

export interface GitStashSaveRequest {
  repoRoot: string
  /** 可选的自定义说明；为空时使用 git 默认 WIP 描述 */
  message?: string
  /** 是否一并暂存未跟踪文件（git stash push -u） */
  includeUntracked?: boolean
}

export interface GitStashSaveResult {
  repoRoot: string
  ok: boolean
  /** git 判定没有可暂存的改动时为 false（ok 仍为 true） */
  created: boolean
  output: string
  error?: string
  command?: string
  exitCode?: number | null
  checkedAt?: number
}

export interface GitFileDiffSidesRequest {
  repoRoot: string
  filePath: string
  staged: boolean
  /** 重命名文件的原路径；缺省时按 filePath 读取原侧内容 */
  originalPath?: string
}

export interface GitFileDiffSidesResult {
  repoRoot: string
  ok: boolean
  checkedAt: number
  filePath: string
  staged: boolean
  /** 原侧完整文本（staged：HEAD；unstaged：index；缺失对象返回空串） */
  original: string
  /** 新侧完整文本（staged：index；unstaged：工作区；缺失文件返回空串） */
  modified: string
  binary: boolean
  /** 任意一侧超过读取上限时为 true，内容字段为空串，调用方应回退到 patch 视图 */
  tooLarge?: boolean
  totalBytes?: number
  error?: string
}

export interface GitConflictFileRequest {
  repoRoot: string
  filePath: string
}

export interface GitConflictStageContent {
  stage: 1 | 2 | 3
  label: 'base' | 'ours' | 'theirs'
  exists: boolean
  output: string
  error?: string
  outputLimit?: GitOutputLimitInfo
}

export interface GitConflictFileResult {
  repoRoot: string
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  filePath: string
  workingTreeContent: string
  hasConflictMarkers: boolean
  stageContents: GitConflictStageContent[]
  error?: string
}

export interface GitResolveConflictRequest {
  repoRoot: string
  filePath: string
  content: string
  markResolved?: boolean
}

export interface GitResolveConflictResult {
  repoRoot: string
  ok: boolean
  checkedAt: number
  command: string
  output: string
  exitCode: number | null
  error?: string
}

export type ProjectDocLinkTag = string

export type ProjectDocLinkKind = 'url' | 'ssh'
export type ProjectDocLinkSshRoute = 'wsl' | 'windows'

export interface ProjectDocLink {
  id: string
  title: string
  url?: string
  kind?: ProjectDocLinkKind
  /** Resource type tag for this project material link. */
  tag?: ProjectDocLinkTag
  /** Optional plain-text note for this documentation link. */
  note?: string
  /** Optional account/username hint associated with this link. */
  account?: string
  /** SSH host when this doc link represents an SSH connection. */
  sshHost?: string
  /** SSH port when this doc link represents an SSH connection. */
  sshPort?: number
  /** SSH username when this doc link represents an SSH connection. */
  sshUsername?: string
  /** Preferred SSH route when opening this connection. */
  sshRoute?: ProjectDocLinkSshRoute
  /** True when a password/secret is saved in OS secure storage for this link. */
  hasSecret?: boolean
}

export interface ProjectDocTagOption {
  value: ProjectDocLinkTag
  label: string
  sortOrder: number
}

export interface SharedDocLinkGroup {
  id: string
  name: string
  sortOrder: number
}

/** 共享链接载荷 = ProjectDocLink 基础字段，仅剔除 id；保留 hasSecret（秘密本体存 domain 内 secret store，D5）。 */
export type SharedDocLinkPayload = Omit<ProjectDocLink, 'id'>

export interface SharedDocLink extends SharedDocLinkPayload {
  id: string
  groupId: string
  createdAt: number
}

export type ProjectDocLinkSource = 'private' | 'shared'

/** 合并后的展示模型（renderer 侧派生，不落盘） */
export interface ResolvedProjectDocLink extends ProjectDocLink {
  source: ProjectDocLinkSource
  sharedGroupId?: string
}

/** 共享链接库文件结构（主进程 userData/doc-link-library/library.json） */
export interface DocLinkLibraryFile {
  version: 1
  groups: SharedDocLinkGroup[]
  links: SharedDocLink[]
}

/** upsert 入参（renderer → preload → service） */
export type UpsertSharedDocLinkInput = SharedDocLinkPayload & {
  /** 缺省 = 新建；传入 = 编辑既有条目 */
  id?: string
  groupId: string
}

export interface ProjectFolder {
  id: string
  name: string
  color?: string
  sortOrder: number
}

export interface ProjectTag {
  id: string
  name: string
  color?: string
  sortOrder: number
}

export interface ProjectCodeFileDrawerState {
  /** User pinned file paths (project-relative) */
  favorites: string[]
  /** Recently opened file paths (project-relative, newest first) */
  recents: string[]
}

export interface ProjectCodeCursorPosition {
  lineNumber: number
  column: number
}

export interface ProjectCodeSession {
  /** Open file tabs in Code page, kept in display order */
  tabs: string[]
  /** Active tab path when session snapshot was saved */
  activePath?: string
  /** Last known cursor positions by project-relative file path */
  cursorPositions?: Record<string, ProjectCodeCursorPosition>
  /** Recent content search queries in Code page (newest first) */
  contentSearchHistory?: string[]
  /** Scope globs used by content search in Code page */
  contentSearchScope?: string
  /**
   * Remembered expanded directories in Code explorer (project-relative, parent-constrained).
   * 路径存在 = 用户曾主动展开该目录（记忆偏好）；折叠父目录只删父条目、保留后代记忆；
   * active 展开状态由「全祖先链均在集合中」派生，不持久化。
   * 语义见 docs/todo/15-工作区持久化协调器-plan.md §7（D20-D25）。
   */
  expandedDirectories?: string[]
}

/** 项目终端坞（code 工作区底部面板）的项目级状态与自定义 tab title。 */
/** 项目终端自定义 tab title 覆盖表：processKey → 用户命名；缺省/空串 = 用默认 title。 */
export interface ProjectTerminalDockState {
  titles?: Record<string, string>
  /** 终端列表展示顺序（processKey）；未列入的新终端排在已列入项之后。 */
  order?: string[]
}

/** 项目内「快捷目录」：点击后在应用文件树内定位（首/末子项或指定文件）。 */
export type ProjectQuickFolderTarget = 'first-child' | 'last-child' | 'file'

export interface ProjectQuickFolder {
  id: string
  name: string
  /** 项目根相对路径；first-child/last-child 时为目录，file 时为文件路径。 */
  relativePath: string
  target: ProjectQuickFolderTarget
}

export interface ProjectInfo {
  id: string
  path: string
  name: string
  /** Optional user-defined display title; falls back to `name` when absent. */
  customName?: string
  type: ProjectType
  /** Optional user-defined display type; falls back to detected `type` when absent. */
  customType?: string
  /** User-picked accent color for the project icon tile; auto-colored by stack when absent. */
  color?: ProjectAccentKey
  command: string
  customCommand?: string
  /** Optional cwd used by Run actions. Empty/missing means project root. */
  runWorkingDirectory?: string
  /** Run button startup behavior — defaults to 'silent' when absent. */
  runStartupMode?: RunStartupMode
  packageManager?: PackageManager
  pinned?: boolean
  lastOpened?: number
  /** AI coding CLI tool preference — defaults to 'claude' */
  cli?: CliTool
  /** AI Runtime profile used when launching AI Running. Falls back to active app profile or legacy cli. */
  aiRuntimeProfileId?: string
  /** Project-specific documentation links for quick access */
  docLinks?: ProjectDocLink[]
  /** 订阅的共享链接组 id 列表（#7 共享库） */
  sharedDocLinkGroupIds?: string[]
  /** User-defined folder classification */
  folderId?: string
  /** User-defined tags */
  tagIds?: string[]
  /** Last file opened in Code page, stored as project-relative path */
  lastCodeFile?: string
  /** Drawer state for code file quick access */
  codeFileDrawerState?: ProjectCodeFileDrawerState
  /** Per-project Code page session snapshot (recent tabs + cursor positions) */
  codeSession?: ProjectCodeSession
  /** 项目级代码排除配置：只作用于当前项目，压过全局 codeFileExclusions。 */
  codeFileExclusions?: ProjectCodeExclusionsConfig
  /** 项目终端坞（code 工作区底部面板）的项目级状态与自定义 tab title */
  terminalDock?: ProjectTerminalDockState
  /** 项目内快捷目录：一键在应用文件树内定位到目录首/末子项或指定文件。 */
  quickFolders?: ProjectQuickFolder[]
}

export interface ProcessInfo {
  pid: number | null
  status: ProcessStatus
  startTime?: number
  error?: string
  backend?: BackendMode
}

export interface ManagedProcessSnapshot {
  /** Internal process key used by renderer store (projectId, projectId::toolbox, projectId::run::<taskId>, projectId::script::<n>, or projectId::float::<n>). */
  processId: string
  /** Logical project id; run-task process keys (`${projectId}::run::<taskId>`) are normalized back to the bare projectId. */
  projectId: string
  backend: BackendMode
  pid: number | null
  startTime: number
  /** tmux session name when backend is tmux. */
  sessionName?: string
}

export interface TerminalProcessInventory {
  checkedAt: number
  managedProcesses: ManagedProcessSnapshot[]
  runtimeSessions: RuntimeSessionInfo[]
  tmuxSessions: TmuxSessionInfo[]
}

export interface TerminalStopAllResult {
  managedStopped: number
  tmuxKilled: number
  tmuxSkipped: number
}

/**
 * 终端清单快照（轻量）：只含主进程托管进程，不查 WSL/tmux 外部会话。
 * revision 与增量事件共用同一版本号：旧快照不得覆盖较新事件状态。
 */
export interface TerminalInventorySnapshot {
  revision: number
  managedProcesses: ManagedProcessSnapshot[]
}

/**
 * 终端清单增量事件：主进程进程 Map 变化时推送。
 * upsert = 进程注册/元数据变化（含 tmux sessionName 补写）；remove = 进程移除。
 * revision 单调递增，renderer 只应用比当前更新的版本。
 */
export type TerminalInventoryEvent = { type: 'upsert'; revision: number; process: ManagedProcessSnapshot } | { type: 'remove'; revision: number; processKey: string }

/** Which execution environment the process runs in. v1 only 'host'; reserved for future WSL. */
export type ProcessPortHost = 'host' | 'wsl'

/** A host process that is listening on one or more TCP ports. */
export interface ProcessPortInfo {
  pid: number
  /** Executable base name, e.g. node / node.exe / python / java. */
  name: string
  /** Full command line (may be empty when the OS hides it). */
  command: string
  /** Sorted, de-duplicated listening TCP ports. */
  ports: number[]
  host: ProcessPortHost
}

export interface ProcessPortInventory {
  checkedAt: number
  hostPlatform: 'windows' | 'linux' | 'macos'
  processes: ProcessPortInfo[]
  /** Present when collection partially or fully failed; the UI shows an error state. */
  error?: string
}

/** 需求池派发与录入偏好：默认 Agent、生成元信息所用通道都固定下来，弹窗/输入框里仍可临时改。 */
export interface RequirementDispatchConfig {
  /** 取自 AiRuntimeProfile.command / cli 的默认 Agent 名称；空值回落到首个可用 profile。 */
  defaultAgent?: string
  /** 中栏输入框生成标题等元信息时优先走的通道。 */
  composerSource?: RequirementGenerationSource
}

/**
 * 用户自定义 ACP Agent（对齐 Zed `agent_servers` 的自定义条目）。
 *
 * `id` 是会话 ref 与持久化的稳定键，创建后不要修改；`label` 只影响展示，
 * 改名不会迁移历史会话。
 */
export interface AgentRuntimeAcpAgentConfig {
  id: string
  label: string
  /** 可执行文件：支持 PATH 名、绝对路径与 `~/` / `~\` 开头的用户目录。 */
  command: string
  args?: string[]
  env?: Record<string, string>
  /** 默认 v1；只有 Agent 明确支持 v2 时才开启。 */
  enableV2?: boolean
  /** 新建会话时优先套用的模式 id（Agent 声明的 modes 里存在才生效）。 */
  defaultModeId?: string
  /** 停用后不再出现在 Agent 列表，历史会话仍按本地记录展示。 */
  disabled?: boolean
}

export interface AppConfig {
  /** Schema version used by the main-process config migration chain. */
  configVersion?: number
  /** Set only when startup recovered from a malformed config document. */
  configRecovery?: import('./configSchema').ConfigRecoveryInfo
  projects: SavedProject[]
  theme: 'system' | 'light' | 'dark'
  locale?: AppLocale
  /** Launch app automatically after Windows sign-in. */
  launchOnLogin?: boolean
  /** Control whether Windows sign-in startup shows the main window or starts in tray. */
  launchOnLoginDisplayMode?: LaunchOnLoginDisplayMode
  /** Control whether closing the main window quits the app or hides it to tray. */
  closeWindowBehavior?: CloseWindowBehavior
  /** 上次主窗口是否处于最大化：重启后按该状态打开。 */
  mainWindowMaximized?: boolean
  /** Names of directories and files omitted from the Code workspace explorer. */
  codeFileExclusions?: ProjectFileExclusionsConfig
  /** 文件树自动加载上限（文件数）；超出后目录树需手动加载，同时作为树扫描截断下限。 */
  codeTreeAutoLoadFileLimit?: number
  /** Git 变更文件列表展示上限（文件数）；超过后面板仅显示计数（changedFilesSuppressed）。应用级设置。 */
  gitChangedFilesLimit?: number
  /** Automatic file preview size limits in MB, per preview kind. */
  imagePreviewLimitMb?: number
  pdfPreviewLimitMb?: number
  audioPreviewLimitMb?: number
  videoPreviewLimitMb?: number
  /** DOCX 源文件预览大小上限（MB）；DOCX 转换预览在主进程内部执行，与 PDF 上限独立（18 号计划 D4）。 */
  docxPreviewLimitMb?: number
  /** DOCX→PDF 转换缓存容量预算（MB），超限按 mtime 淘汰；仅配置文件可改，不进设置页（D5）。 */
  docxPreviewCacheBudgetMb?: number
  /** LibreOffice soffice.exe 覆盖路径；预留字段，本期不进设置页（D2）。 */
  docxPreviewSofficePath?: string
  /** Chromium session/cache storage location. Changes apply after restart. */
  cacheLocation?: AppCacheLocationConfig
  /** Removed project metadata snapshots kept for same-path restore on re-add. */
  removedProjects?: RemovedProjectSnapshot[]
  /** User-defined project folders */
  folders?: ProjectFolder[]
  /** User-defined project tags */
  tags?: ProjectTag[]
  /** Global project material categories (tabs) shared by all projects */
  docLinkTags?: ProjectDocTagOption[]
  /** Sidebar filter selected by default when Home opens */
  startupDefaultFilter?: StartupDefaultFilter
  /** 画圈进入历史模式后，横向每格代表多少像素：越大越稳、越小越灵。与 renderer 的 GESTURE_HISTORY_STEP_DISTANCE 同值兜底。 */
  gestureHistoryStepDistance?: number
  /** 页面组件（侧栏/内容面板）之间的间隔距离 px：0 = 紧靠式（分隔线分界），默认 12。与 renderer 的 --component-gap 同链路。 */
  componentGapDistance?: number
  /** 首页右侧「最近项目」轨道展示条数，默认 10，范围 1–20。 */
  homeRecentRailCount?: number
  /** 需求池派发的全局默认偏好：常用 Agent 固定时不必每次重选。 */
  requirementDispatch?: RequirementDispatchConfig
  /** AI Runtime / AI Commit execution environment selection */
  aiEnvironment?: AiEnvironmentConfig
  /** User-defined AI Running launch profiles. */
  aiRuntimeProfiles?: AiRuntimeProfile[]
  /** Default AI Running profile used by projects that do not override it. */
  activeAiRuntimeProfileId?: string
  /** Saved Claude runtime shell profiles for quick switching */
  claudeRuntimeProfiles?: ClaudeRuntimeProfile[]
  /** Active Claude runtime profile id */
  activeClaudeRuntimeProfileId?: string
  /** Legacy runtime launcher script path kept only for old-config migration */
  runtimeLauncherScript?: string
  /** Keep runtime tmux sessions alive when app quits */
  runtimeKeepAliveOnQuit?: boolean
  /** 用户显式指定的 PowerShell 7 (pwsh.exe) 路径；留空 = 自动探测 PATH 与常见安装位置。
   *  @deprecated 已并入 systemToolPaths.pwsh，仅保留旧配置兼容与镜像写入。 */
  windowsPwshPath?: string
  /** 用户显式配置的系统工具路径；缺省 / 空值 = 自动识别（配置 → PATH → 常见安装位置）。 */
  systemToolPaths?: Partial<Record<SystemToolId, string>>
  /** AI-assisted git commit configuration */
  aiCommit?: AiCommitConfig
  /** Cached provider-bound Codex API keys grouped by Codex scope */
  codexProviderApiKeys?: Record<string, Record<string, string>>
  /** Cached Codex settings snapshots grouped by Codex scope */
  codexSettingsSnapshots?: CodexSettingsSnapshotMap
  /** Codex Gateway bindings grouped by Codex scope */
  codexGatewayBindings?: CodexGatewayBindingMap
  /** Local lifecycle hook gateway for Claude Code and Codex CLI events */
  agentHooks?: AgentHookGatewayConfig
  /** In-memory Agent Logs capture for AI Gateway traffic and Agent Hook events */
  agentLogs?: AgentLogsConfig
  /** Local model protocol gateway for Claude/Codex compatible CLIs */
  aiGateway?: AiGatewayConfig
  /** LAN remote control gateway for the paired mobile client. */
  remoteGateway?: RemoteGatewayConfig
  /** User-saved provider presets (protocol + Base URL + model names, never API keys) */
  aiProviderPresets?: AiProviderPreset[]
  /** Built-in ReAct agent: standalone model list, step budget and command policy. */
  localAgent?: LocalAgentConfig
  /** External ACP agent runtime parameters. */
  agentRuntime?: {
    /** ACP 通信日志（JSONL，便于解析）：默认关闭，开启后写 <userData>/agent-runtime/acp-trace.jsonl。 */
    acpTraceLog?: boolean
    /** 每个 ACP 连接同时运行的会话数（1–12，默认 4）。 */
    acpConcurrency?: number
    /** 是否启用外部 ACP Agent；false 时不启动任何 ACP 进程并释放现有连接。默认开启。 */
    acpEnabled?: boolean
    /** 用户自定义 ACP Agent（追加在内置 Qoder CN / CodeBuddy 之后）。 */
    /** 旧版存储位置：仅在 `userData/agent_servers.json` 缺失时一次性迁移。 */
    acpAgents?: AgentRuntimeAcpAgentConfig[]
  }
  /** Browser-based AI dispatch configuration. */
  browserAi?: BrowserAiConfig
  /** User-configurable global shortcut behavior */
  shortcutPreferences?: ShortcutPreferencesConfig
  /** Terminal collection panel (Ctrl+J) geometry and visibility. */
  floatingPanel?: FloatingTerminalPanelState
  /** sessionName → projectId mapping for tmux recovery */
  sessions?: Record<string, string>
  /** User-defined quick actions surfaced on Home and the settings panel. */
  quickActions?: QuickActionsConfig
  /**
   * 加密后的密钥槽位（逻辑键 → `v1:` 密文），由主进程独占维护。
   *
   * 密钥本体的唯一落点就是这里：config.json 里的各密钥字段写盘时一律清空，
   * 读取时用 secret-vault 解密回填。放在 config.json 内是为了 dev 与安装版
   * 共用同一份配置（独立密钥库文件会随应用身份分裂），renderer 回传的值一律忽略。
   */
  secretVault?: Record<string, string>
}

export interface SavedProject {
  path: string
  /** Optional user-defined display title; falls back to detected path basename when absent. */
  customName?: string
  /** Optional user-defined display type; falls back to detected type when absent. */
  customType?: string
  /** User-picked accent color key; auto-colored by stack when absent. */
  color?: ProjectAccentKey
  customCommand?: string
  /** Optional cwd used by Run actions. Empty/missing means project root. */
  runWorkingDirectory?: string
  /** Run button startup behavior — defaults to 'silent' when absent. */
  runStartupMode?: RunStartupMode
  pinned?: boolean
  lastOpened?: number
  /** AI coding CLI tool preference — defaults to 'claude' when absent */
  cli?: CliTool
  /** AI Runtime profile used when launching AI Running. Falls back to active app profile or legacy cli. */
  aiRuntimeProfileId?: string
  /** Project-specific documentation links for quick access */
  docLinks?: ProjectDocLink[]
  /** 订阅的共享链接组 id 列表（#7 共享库） */
  sharedDocLinkGroupIds?: string[]
  /** User-defined folder classification */
  folderId?: string
  /** User-defined tags */
  tagIds?: string[]
  /** Last file opened in Code page, stored as project-relative path */
  lastCodeFile?: string
  /** Drawer state for code file quick access */
  codeFileDrawerState?: ProjectCodeFileDrawerState
  /** Per-project Code page session snapshot (recent tabs + cursor positions) */
  codeSession?: ProjectCodeSession
  /** 项目级代码排除配置：只作用于当前项目，压过全局 codeFileExclusions。 */
  codeFileExclusions?: ProjectCodeExclusionsConfig
  /** 项目终端坞（code 工作区底部面板）的项目级状态与自定义 tab title */
  terminalDock?: ProjectTerminalDockState
  /** 项目内快捷目录：一键在应用文件树内定位到目录首/末子项或指定文件。 */
  quickFolders?: ProjectQuickFolder[]
}

export interface RemovedProjectSnapshot extends SavedProject {
  removedAt: number
}

export interface DetectionRule {
  type: ProjectType
  priority: number
  matchPatterns: string[]
  defaultCommand: string
  fallbackCommand?: string
  requiresAll?: boolean
  /** If set, package.json must contain this dependency (in dependencies or devDependencies) */
  requireDep?: string
}

export interface PtySize {
  cols: number
  rows: number
}

export type ProjectFileNodeKind = 'file' | 'directory'

export interface ProjectFileNode {
  name: string
  relativePath: string
  kind: ProjectFileNodeKind
  hasChildren?: boolean
  isLoaded?: boolean
  children?: ProjectFileNode[]
  /** 该条目被项目排除配置命中，仅作占位展示，点击进入解释视图而非打开内容。 */
  isExcluded?: boolean
  /** 排除来源：global = 全局忽略清单，project = 本项目排除清单。 */
  excludedBy?: 'global' | 'project'
  /** 目录因自身的项目级「不排除」override 而可见（全局忽略清单按名字排除它）；右键提供「恢复全局排除」撤销 override。 */
  projectIncluded?: boolean
}

export interface ProjectFileTreeResult {
  rootPath: string
  directoryRelativePath: string | null
  nodes: ProjectFileNode[]
  skipped: {
    directories: number
    files: number
  }
}

export interface ProjectFileTreeOptions {
  invalidateCache?: boolean
}

/** 主进程文件树 watcher 的防抖结构变更通知（仅 rename 类事件，内容修改不上报） */
export interface ProjectTreeChangedEvent {
  /** watch 注册时传入的 projectPath 原样回填，供 renderer 匹配当前项目 */
  projectPath: string
  /** 顶层或根目录本身发生变化，需要刷新根列表 */
  rootChanged: boolean
  /** 直接受结构变更影响的目录 posix 相对路径（含顶层目录；事件条目本身位于根时归入 rootChanged） */
  directories: string[]
}

/**
 * 关注文件的外部内容变更通知：renderer 声明「当前打开的是哪个文件」（focus）或
 * 「这批文件的内容我也要感知」（trackFiles，如 .yscene 场景引用的多个 SVG 模块）后，
 * 主进程只在被关注的文件被编辑器之外的写入改动时推送，替代 renderer 侧的 mtime 轮询。
 * 自身保存不产生事件（写入前已在主进程登记 mtime 基线）。
 */
export interface ProjectFileExternalChangeEvent {
  /** focus/track 注册时传入的 projectPath 原样回填，供 renderer 匹配当前项目 */
  projectPath: string
  /** 变更文件的 posix 相对路径，与 focus/track 注册值一致 */
  relativePath: string
}

export interface ProjectFileExclusionsConfig {
  directories: string[]
  files: string[]
}

/**
 * 项目级代码排除配置：相对路径（posix）精确匹配，作用于该路径及其子树；
 * 与全局 ProjectFileExclusionsConfig 并存，项目级规则更具体时优先。
 */
export interface ProjectCodeExclusionsConfig {
  /** 项目级排除的目录相对路径 */
  excludedDirectories: string[]
  /** 项目级不排除的目录相对路径（压过全局同名排除） */
  includedDirectories: string[]
}

export interface ProjectFileAutoLoadDecision {
  shouldAutoLoad: boolean
  reason: 'ok' | 'large-project'
  fileCountSample: number
  limit: number
}

export type ProjectFilePreviewKind = 'text' | 'markdown' | 'image' | 'html' | 'pdf' | 'docx' | 'video' | 'audio' | 'csv' | 'yscene' | 'unsupported' | 'excluded'

/** unsupported 结果的具体原因：类型本身不支持，或超过自动预览大小上限。 */
export type ProjectFileUnsupportedReason = 'unsupported-kind' | 'size-limit'

export interface ProjectFileReadResult {
  relativePath: string
  content: string
  size: number
  mtimeMs: number
  language: string
  encoding: 'utf-8' | 'base64'
  kind: ProjectFilePreviewKind
  mimeType?: string
  unsupportedReason?: ProjectFileUnsupportedReason
}

export interface ProjectFileWriteResult {
  relativePath: string
  size: number
  mtimeMs: number
}

export interface ProjectFileWriteImageResult {
  relativePath: string
  size: number
  mtimeMs: number
}

export interface ProjectFileZipRequest {
  folderRelativePath: string
  zipName: string
}

export interface ProjectFileZipResult {
  relativePath: string
  size: number
  mtimeMs: number
}

/** 批量打包/复制剪贴板的多选条目（项目内相对路径 + 类型）。 */
export interface ProjectFileArchiveEntry {
  relativePath: string
  kind: 'file' | 'directory'
}

export interface ProjectFileStatResult {
  relativePath: string
  size: number
  mtimeMs: number
}

/** DOCX 精准渲染（主进程 LibreOffice 转 PDF）的错误原因。cancelled 仅在 renderer 主动取消排队任务时返回，调用方应直接丢弃。 */
export type DocxPreviewErrorReason = 'timeout' | 'conversion-failed' | 'output-missing' | 'source-changed' | 'source-too-large' | 'output-too-large' | 'queue-full' | 'cancelled'

export type DocxPreviewResult = { status: 'ok'; pdfBase64: string; fromCache: boolean } | { status: 'engine-missing' } | { status: 'error'; reason: DocxPreviewErrorReason }

/** 快速预览按需读取的原始 DOCX（默认路径使用，受 docxPreviewLimitMb 限制）。 */
export interface ProjectDocxSourceResult {
  relativePath: string
  base64: string
  size: number
  mtimeMs: number
}

export interface ProjectFileContentMatch {
  lineNumber: number
  column: number
  endColumn: number
  lineText: string
}

export interface ProjectFileContentSearchResult {
  relativePath: string
  name: string
  matchCount: number
  matches: ProjectFileContentMatch[]
}

export interface ProjectFileContentSearchResponse {
  files: ProjectFileContentSearchResult[]
  totalMatches: number
  limited: boolean
}

export interface ProjectFileContentSearchOptions {
  caseSensitive?: boolean
  includeGlobs?: string[]
}

// ── Quick Actions ──────────────────────────────────────────

/** Action kinds a quick action can trigger. */
export type QuickActionType = 'open-project' | 'run-task' | 'open-path' | 'open-url'

/** Coarse grouping used by the settings panel filters and Home ordering. */
export type QuickActionGroup = 'project' | 'task' | 'other'

/** Icon key rendered by the quick action UI (mapped to lucide icons in the renderer). */
export type QuickActionIcon = 'folder-open' | 'play' | 'terminal' | 'globe'

export type QuickActionSpec = { type: 'open-project'; projectPath: string } | { type: 'run-task'; projectPath: string; taskId?: string } | { type: 'open-path'; path: string } | { type: 'open-url'; url: string }

/** 定时启动频率：一次性 / 每天 / 每周（MVP 三档，不引 cron）。 */
export type QuickActionScheduleKind = 'once' | 'daily' | 'weekly'

/**
 * 日历模式：every-day 节假日/周末都执行；workdays-only 仅工作日
 * （法定节假日与普通周末跳过，调休补班日照常执行，判定经 CalendarService）。
 */
export type QuickActionScheduleCalendarMode = 'every-day' | 'workdays-only'

export interface QuickActionSchedule {
  kind: QuickActionScheduleKind
  /**
   * 本地时间点列表 'HH:mm'（可多）；归一化后非空、去重、升序。
   * 每个时间点按天独立评估：各自最多执行一次，重试与宽限互不影响。
   */
  times: string[]
  /** weekly：0=周日..6=周六；缺省/空数组 = 每天。 */
  weekdays?: number[]
  /** once：'YYYY-MM-DD' 本地日期。 */
  date?: string
  /** 日历模式；缺省 'every-day'。 */
  calendarMode: QuickActionScheduleCalendarMode
  enabled: boolean
  /** 仅成功执行时写（ms 时间戳）。 */
  lastRunAt?: number
  /** runSlots 所指日期；与今天不一致时 runSlots 视为空（跨天自然清零）。 */
  lastRunDate?: string
  /** lastRunDate 当天已成功执行的时间点（'HH:mm'）。 */
  runSlots?: string[]
  /** 最后一次尝试（含失败）。 */
  lastAttemptAt?: number
  /** 最后一次尝试对应的时间点；切换时间点时 attemptCount 重新计数。 */
  attemptTime?: string
  /** 该时间点当天已尝试次数；成功或跨天/换点清零。 */
  attemptCount?: number
  /** 失败退避：早于该时间不重试该时间点。 */
  nextRetryAt?: number
}

export interface QuickAction {
  id: string
  name: string
  action: QuickActionSpec
  icon: QuickActionIcon
  group: QuickActionGroup
  enabled: boolean
  /** Stable ordering inside its group; renumbered by normalize. */
  order: number
  createdAt: number
  updatedAt: number
  /**
   * Absolute path of the desktop `.lnk` shortcut. Last-known path: kept after
   * an in-app removal whose file delete failed, so startup reconcile can clean
   * the leftover up.
   */
  desktopShortcutPath?: string
  /**
   * Desired state: whether the user wants this action to own a desktop
   * shortcut. true = created in-app (rebuilt when the file is lost/drifted);
   * false = removed in-app (never rebuilt; leftover files get cleaned up).
   * Absent = derived from desktopShortcutPath (legacy configs without intent).
   */
  desktopShortcutEnabled?: boolean
  /** 定时启动配置；缺省 = 仅手动触发。 */
  schedule?: QuickActionSchedule
}

/** Desktop shortcut state computed by the main process for list views. */
export type QuickActionShortcutState = 'none' | 'valid' | 'missing'

export type QuickActionView = QuickAction & {
  shortcutState: QuickActionShortcutState
  /** 下次运行时间（ms）；主进程 list() 时计算，仅 schedule.enabled 时存在。 */
  scheduleNextRunAt?: number
}

export type QuickActionCreateInput = {
  name: string
  action: QuickActionSpec
  /** Defaults to the icon derived from action.type. */
  icon?: QuickActionIcon
  /** Defaults to the group derived from action.type. */
  group?: QuickActionGroup
  /** Defaults to true. */
  enabled?: boolean
  /** 定时启动配置；null = 清除定时（语义同 action 整组替换）。 */
  schedule?: QuickActionSchedule | null
}

export type QuickActionUpdateInput = Partial<Omit<QuickActionCreateInput, 'action'>> & {
  /** Allows replacing the whole spec (the form resets fields when the type switches). */
  action?: QuickActionSpec
  /** Reorder-only field: written by the adjacent-swap reorder flow, not by the create/edit form. */
  order?: number
  /** 定时启动配置；null = 清除定时。 */
  schedule?: QuickActionSchedule | null
}

/** Execute either a stored action (by id, with enabled check) or an unsaved spec (form test-run). */
export type QuickActionExecuteRequest = { id: string } | { spec: QuickActionSpec }

export type QuickActionErrorCode = 'not-found' | 'disabled' | 'invalid-project' | 'invalid-task' | 'invalid-spec' | 'exec-failed' | 'no-window'

/** 调度器回写 schedule 运行状态的增量戳记（undefined = 清除该字段）。 */
export type QuickActionScheduleStamp = {
  lastRunAt?: number
  lastRunDate?: string
  runSlots?: string[]
  lastAttemptAt?: number
  attemptTime?: string
  attemptCount?: number
  nextRetryAt?: number
  enabled?: boolean
}

export type QuickActionResult = { ok: true; kind: 'navigated' } | { ok: true; kind: 'task-started'; taskIds: string[] } | { ok: true; kind: 'opened' } | { ok: false; code: QuickActionErrorCode; error?: string }

export interface QuickActionsConfig {
  actions: QuickAction[]
}
export type {
  AgentHistoryAgent,
  AgentHistoryCapabilities,
  AgentHistoryExecutionEnvironment,
  AgentHistoryIssue,
  AgentHistoryIssueCode,
  AgentHistoryListArgs,
  AgentHistoryListResult,
  AgentHistoryPreviewMessage,
  AgentHistoryProjectContext,
  AgentHistoryResolveSessionPathArgs,
  AgentHistoryResolveSessionPathResult,
  AgentHistorySession,
  AgentHistorySessionSource,
  AgentHistorySessionView,
} from './types/agentHistory'
export {
  AGENT_HISTORY_AGENTS,
  AGENT_HISTORY_LIMITS,
  toSessionView,
} from './types/agentHistory'
