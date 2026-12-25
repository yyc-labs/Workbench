import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { normalizeAcpAgentEntries } from '../../shared/acpAgents'
import { DEFAULT_ACP_SESSION_CONCURRENCY, MAX_ACP_SESSION_CONCURRENCY, MIN_ACP_SESSION_CONCURRENCY } from '../../shared/agentRuntime/types'
import { normalizeAiProviderPresets } from '../../shared/aiProviderPresets'
import { defaultAiRuntimeProfileIdForCli, defaultAiRuntimeProfiles, isCliTool } from '../../shared/aiRuntimeProfiles'
import { getCodexScopeCacheKey } from '../../shared/codexScope'
import { type ConfigRecoveryInfo, CURRENT_CONFIG_SCHEMA_VERSION } from '../../shared/configSchema'
import { DEFAULT_LOCAL_AGENT_CONFIG, normalizeLocalAgentConfig } from '../../shared/localAgent/types'
import { PROJECT_DOC_LINK_DEFAULT_TAG_OPTIONS } from '../../shared/projectDocLinks'
import { normalizeProjectCodeExclusions } from '../../shared/projectExclusions'
import { normalizeProjectQuickFolders } from '../../shared/projectQuickFolders'
import { normalizeSystemToolPath, normalizeSystemToolPaths } from '../../shared/systemTools'
import type {
  AgentHookFeishuNotifyEvent,
  AgentLogsConfig,
  AgentRuntimeAcpAgentConfig,
  AiCommitConfig,
  AiCommitProfile,
  AiRuntimeProfile,
  AppCacheLocationConfig,
  AppConfig,
  BrowserPanelToggleAccelerator,
  ClaudeBashrcConfig,
  ClaudeRuntimeProfile,
  ClaudeRuntimeProfileGatewayBinding,
  CloseWindowBehavior,
  CodexApprovalPolicy,
  CodexConfig,
  CodexEnvironmentScope,
  CodexGatewayBinding,
  CodexGatewayBindingMap,
  CodexModelProviderConfig,
  CodexSandboxMode,
  CodexSettingsSnapshot,
  CodexSettingsSnapshotMap,
  FloatingTerminalPanelState,
  FloatingTerminalToggleAccelerator,
  GlobalHomeShortcutBehavior,
  LaunchOnLoginDisplayMode,
  PlaintextSecretMigrationInfo,
  PlaintextSecretMigrationResult,
  ProjectFileExclusionsConfig,
  RequirementDispatchConfig,
  SavedProject,
  SecretRecoveryInfo,
  SecretRecoveryResult,
  ShortcutPreferencesConfig,
} from '../../shared/types'
import { AGENT_HOOK_NOTIFY_EVENTS, BROWSER_PANEL_TOGGLE_ACCELERATORS, FLOATING_TERMINAL_TOGGLE_ACCELERATORS, GLOBAL_HOME_SHORTCUT_BEHAVIORS } from '../../shared/types'
import { migrateLegacyEnvironment } from './ai-environment/platform-detector'
import { defaultAiGatewayConfig, normalizeAiGatewayConfig } from './ai-gateway/gateway-config'
import { DEFAULT_BROWSER_AI_CONFIG, normalizeBrowserAiConfig } from './browser-ai/browserAiConfig'
import { capabilityManager } from './capability-manager'
import { defaultClaudeBashrcConfig, normalizeClaudeBashrcConfig } from './claude-bashrc'
import { normalizeCodeSession } from './config/config-code-session'
import { migrateConfigDocument } from './config/config-migrations'
import { atomicWriteJson, backupCorruptConfigSync } from './config/config-persistence'
import { DEFAULT_QUICK_ACTIONS, normalizeQuickActions } from './config/config-quick-actions'
import { buildSecretRecoveryPlan, listSecretRecoveryCandidates } from './config/config-secret-recovery'
import { isDestructiveEmptyWorkspaceSnapshot } from './config/config-workspace-guard'
import { createWorkspacePersistenceCoordinator, flushWithOutcome, WORKSPACE_PERSISTENCE_FLUSH_TIMEOUT_MS, type WorkspacePersistenceFlushOutcome, type WorkspacePersistenceStatus } from './config/workspace-persistence'
import { applyConfigSecrets, collectClearedSecretKeys, collectConfigSecrets, scrubConfigSecrets } from './config-secrets'
import { defaultRemoteGatewayConfig, normalizeRemoteGatewayConfig } from './remote-gateway/gateway-config'
/** 旧版 safeStorage 密钥库：只作为一次性迁移来源读，不再写入（写入路径见 secret-vault）。 */
import { readSecretMap, readSecretMapLockedKeys } from './secret-store'
import { encryptSecretValue, isSecretVaultAvailable, isSecretVaultCiphertext, tryDecryptSecretValue } from './secret-vault'
import { configureSystemToolPaths } from './system-tools/system-tool-resolver'

const CONFIG_FILE = 'project-launcher-config.json'
export const DEFAULT_IMAGE_PREVIEW_LIMIT_MB = 10
export const DEFAULT_PDF_PREVIEW_LIMIT_MB = 3
export const DEFAULT_AUDIO_PREVIEW_LIMIT_MB = 5
export const DEFAULT_VIDEO_PREVIEW_LIMIT_MB = 10
export const DEFAULT_DOCX_PREVIEW_LIMIT_MB = 3
export const DEFAULT_DOCX_PREVIEW_CACHE_BUDGET_MB = 64
const MIN_FILE_PREVIEW_LIMIT_MB = 1
const MAX_FILE_PREVIEW_LIMIT_MB = 1024
export const DEFAULT_CODE_TREE_AUTOLOAD_FILE_LIMIT = 4000
const MIN_CODE_TREE_AUTOLOAD_FILE_LIMIT = 500
const MAX_CODE_TREE_AUTOLOAD_FILE_LIMIT = 20000
export const DEFAULT_GIT_CHANGED_FILES_LIMIT = 99
const MIN_GIT_CHANGED_FILES_LIMIT = 10
const MAX_GIT_CHANGED_FILES_LIMIT = 2000
export const DEFAULT_GESTURE_HISTORY_STEP_DISTANCE = 56
const MIN_GESTURE_HISTORY_STEP_DISTANCE = 24
const MAX_GESTURE_HISTORY_STEP_DISTANCE = 160
export const DEFAULT_COMPONENT_GAP_DISTANCE = 12
const MIN_COMPONENT_GAP_DISTANCE = 0
const MAX_COMPONENT_GAP_DISTANCE = 24
export const DEFAULT_HOME_RECENT_RAIL_COUNT = 10
const MIN_HOME_RECENT_RAIL_COUNT = 1
const MAX_HOME_RECENT_RAIL_COUNT = 20
const DEFAULT_AGENT_HOOK_CONFIG: NonNullable<AppConfig['agentHooks']> = {
  enabled: true,
  host: '0.0.0.0',
  port: 17373,
  token: '',
  maxBodyBytes: 256 * 1024,
  recentEventLimit: 200,
  transcriptImport: {
    enabled: true,
    token: '',
    openViewerByDefault: false,
  },
  localAgent: {
    enabled: true,
  },
  desktop: {
    enabled: true,
    notifyOn: ['question', 'permission-request'],
  },
  feishu: {
    enabled: false,
    appId: '',
    appSecret: '',
    receiveId: '',
    receiveIdType: 'open_id',
    notifyOn: ['stop', 'stop-failure', 'permission-request', 'question'],
  },
}

const DEFAULT_AGENT_LOGS_CONFIG: AgentLogsConfig = {
  enabled: true,
}

const DEFAULT_CLAUDE_RUNTIME_PROFILE_ID = 'default'
const DEFAULT_CLAUDE_RUNTIME_PROFILE_NAME = 'DeepSeek Default'
const DEFAULT_AI_COMMIT_PROFILE_ID = 'default'
const DEFAULT_CACHE_LOCATION_CONFIG: AppCacheLocationConfig = {
  mode: 'default',
}
const DEFAULT_SHORTCUT_PREFERENCES: ShortcutPreferencesConfig = {
  quickTranscriptCaptureOpenViewer: false,
  floatingTerminalToggleAccelerator: 'CommandOrControl+J',
  browserPanelToggleAccelerator: 'CommandOrControl+B',
  globalHomeShortcutBehavior: 'home',
}
const DEFAULT_CODE_FILE_EXCLUSIONS: ProjectFileExclusionsConfig = {
  directories: ['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.turbo', '.cache', 'coverage', '.venv', 'venv', '__pycache__'],
  files: ['.DS_Store', 'Thumbs.db'],
}

function getConfigPath(): string {
  return join(app.getPath('userData'), CONFIG_FILE)
}

function defaultAiCommitProfile(): AiCommitProfile {
  return {
    id: DEFAULT_AI_COMMIT_PROFILE_ID,
    name: 'Default OpenAI',
    source: 'manual',
    apiBaseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  }
}

function defaultAiCommitConfig(): AiCommitConfig {
  const profile = defaultAiCommitProfile()
  return {
    enabled: true,
    channel: 'script',
    agent: 'claude',
    agentModel: '',
    activeProfileId: profile.id,
    profiles: [profile],
    loadedAgentProfileKeys: [],
    apiBaseUrl: profile.apiBaseUrl,
    apiKey: profile.apiKey,
    model: profile.model,
    wslPwshPath: '/snap/bin/pwsh',
    split: false,
    splitMaxBatches: 4,
    maxBullets: 8,
  }
}

const DEFAULT_CONFIG: AppConfig = {
  configVersion: CURRENT_CONFIG_SCHEMA_VERSION,
  projects: [],
  theme: 'system',
  locale: 'system',
  launchOnLogin: false,
  launchOnLoginDisplayMode: 'tray',
  closeWindowBehavior: 'quit',
  mainWindowMaximized: false,
  codeFileExclusions: DEFAULT_CODE_FILE_EXCLUSIONS,
  codeTreeAutoLoadFileLimit: DEFAULT_CODE_TREE_AUTOLOAD_FILE_LIMIT,
  gitChangedFilesLimit: DEFAULT_GIT_CHANGED_FILES_LIMIT,
  imagePreviewLimitMb: DEFAULT_IMAGE_PREVIEW_LIMIT_MB,
  pdfPreviewLimitMb: DEFAULT_PDF_PREVIEW_LIMIT_MB,
  audioPreviewLimitMb: DEFAULT_AUDIO_PREVIEW_LIMIT_MB,
  videoPreviewLimitMb: DEFAULT_VIDEO_PREVIEW_LIMIT_MB,
  docxPreviewLimitMb: DEFAULT_DOCX_PREVIEW_LIMIT_MB,
  docxPreviewCacheBudgetMb: DEFAULT_DOCX_PREVIEW_CACHE_BUDGET_MB,
  cacheLocation: DEFAULT_CACHE_LOCATION_CONFIG,
  removedProjects: [],
  folders: [],
  tags: [],
  docLinkTags: PROJECT_DOC_LINK_DEFAULT_TAG_OPTIONS.map((item) => ({ ...item })),
  startupDefaultFilter: undefined,
  gestureHistoryStepDistance: DEFAULT_GESTURE_HISTORY_STEP_DISTANCE,
  componentGapDistance: DEFAULT_COMPONENT_GAP_DISTANCE,
  homeRecentRailCount: DEFAULT_HOME_RECENT_RAIL_COUNT,
  aiEnvironment: undefined,
  aiRuntimeProfiles: defaultAiRuntimeProfiles(),
  activeAiRuntimeProfileId: defaultAiRuntimeProfileIdForCli('claude'),
  claudeRuntimeProfiles: [
    {
      id: DEFAULT_CLAUDE_RUNTIME_PROFILE_ID,
      name: DEFAULT_CLAUDE_RUNTIME_PROFILE_NAME,
      config: defaultClaudeBashrcConfig(),
    },
  ],
  activeClaudeRuntimeProfileId: DEFAULT_CLAUDE_RUNTIME_PROFILE_ID,
  runtimeLauncherScript: undefined,
  runtimeKeepAliveOnQuit: false,
  windowsPwshPath: undefined,
  systemToolPaths: {},
  aiCommit: defaultAiCommitConfig(),
  codexProviderApiKeys: {},
  codexSettingsSnapshots: {},
  codexGatewayBindings: {},
  agentHooks: DEFAULT_AGENT_HOOK_CONFIG,
  agentLogs: DEFAULT_AGENT_LOGS_CONFIG,
  aiGateway: defaultAiGatewayConfig(),
  remoteGateway: defaultRemoteGatewayConfig(),
  aiProviderPresets: [],
  localAgent: DEFAULT_LOCAL_AGENT_CONFIG,
  agentRuntime: { acpConcurrency: DEFAULT_ACP_SESSION_CONCURRENCY },
  browserAi: DEFAULT_BROWSER_AI_CONFIG,
  shortcutPreferences: DEFAULT_SHORTCUT_PREFERENCES,
  quickActions: DEFAULT_QUICK_ACTIONS,
}

let configRecovery: ConfigRecoveryInfo | undefined

function normalizeAiRuntimeProfileKind(value: unknown): AiRuntimeProfile['kind'] {
  return value === 'custom' ? 'custom' : 'native'
}

function normalizeAiRuntimeProfileMode(value: unknown): AiRuntimeProfile['mode'] {
  if (value === 'windows-wsl' || value === 'windows-native' || value === 'linux-native' || value === 'macos-native' || value === 'custom-script' || value === 'disabled' || value === 'inherit') {
    return value
  }
  return 'inherit'
}

function normalizeAiRuntimeProfileEnv(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([rawKey, rawValue]) => {
        const key = rawKey.trim()
        if (!key) return null
        return [key, typeof rawValue === 'string' ? rawValue : String(rawValue ?? '')] as const
      })
      .filter((entry): entry is readonly [string, string] => Boolean(entry)),
  )
}

function normalizeAiRuntimeProfileArgs(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim())).filter(Boolean)
}

function normalizeAiRuntimeProfiles(profiles: AppConfig['aiRuntimeProfiles'] | unknown, activeProfileId: unknown): { profiles: AiRuntimeProfile[]; activeProfileId: string } {
  const defaults = defaultAiRuntimeProfiles()
  const normalizedInput = Array.isArray(profiles)
    ? profiles
        .map((item, index): AiRuntimeProfile | null => {
          if (!item || typeof item !== 'object') return null
          const raw = item as Partial<AiRuntimeProfile>
          const id = typeof raw.id === 'string' ? raw.id.trim() : ''
          if (!id) return null
          const kind = normalizeAiRuntimeProfileKind(raw.kind)
          const cli = isCliTool(raw.cli) ? raw.cli : undefined
          const fallback = defaults[index] ?? defaults[0]!
          const command = typeof raw.command === 'string' ? raw.command.trim() : ''
          const mode = normalizeAiRuntimeProfileMode(raw.mode)
          return {
            id,
            name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallback.name,
            kind,
            mode: kind === 'native' && mode === 'custom-script' ? 'inherit' : mode,
            cli,
            command: command || cli || (kind === 'native' ? fallback.command : ''),
            args: kind === 'custom' ? normalizeAiRuntimeProfileArgs(raw.args) : [],
            env: kind === 'custom' ? normalizeAiRuntimeProfileEnv(raw.env) : {},
            passProjectPath: kind === 'custom' ? (typeof raw.passProjectPath === 'boolean' ? raw.passProjectPath : true) : false,
          }
        })
        .filter((item): item is AiRuntimeProfile => Boolean(item))
    : []

  const merged: AiRuntimeProfile[] = []
  const usedIds = new Set<string>()
  for (const profile of [...defaults, ...normalizedInput]) {
    if (usedIds.has(profile.id)) {
      const existingIndex = merged.findIndex((item) => item.id === profile.id)
      if (existingIndex >= 0) merged[existingIndex] = profile
      continue
    }
    usedIds.add(profile.id)
    merged.push(profile)
  }

  const requestedActiveProfileId = typeof activeProfileId === 'string' ? activeProfileId.trim() : ''
  const active = merged.some((profile) => profile.id === requestedActiveProfileId) ? requestedActiveProfileId : defaultAiRuntimeProfileIdForCli('claude')

  return {
    profiles: merged,
    activeProfileId: merged.some((profile) => profile.id === active) ? active : merged[0]!.id,
  }
}

function normalizeAiCommitProfileSource(value: unknown): AiCommitProfile['source'] {
  return value === 'claude' || value === 'codex' || value === 'manual' ? value : 'manual'
}

function normalizeBooleanFlag(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  return fallback
}

function normalizeCloseWindowBehavior(value: unknown): CloseWindowBehavior {
  return value === 'tray' ? 'tray' : 'quit'
}

function normalizeLaunchOnLoginDisplayMode(value: unknown): LaunchOnLoginDisplayMode {
  return value === 'window' ? 'window' : 'tray'
}

function normalizeAiCommitProfiles(profiles: unknown, legacyConfig: Partial<AiCommitConfig>): AiCommitProfile[] {
  const normalizedProfiles = Array.isArray(profiles)
    ? profiles
        .map((item, index): AiCommitProfile | null => {
          if (!item || typeof item !== 'object') return null
          const raw = item as Partial<AiCommitProfile>
          const id = typeof raw.id === 'string' ? raw.id.trim() : `profile-${index + 1}`
          const name = typeof raw.name === 'string' ? raw.name.trim() : `Profile ${index + 1}`
          if (!id) return null
          return {
            id,
            name: name || `Profile ${index + 1}`,
            source: normalizeAiCommitProfileSource(raw.source),
            sourceKey: typeof raw.sourceKey === 'string' ? raw.sourceKey.trim() : undefined,
            apiBaseUrl: typeof raw.apiBaseUrl === 'string' ? raw.apiBaseUrl.trim() : '',
            apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
            model: typeof raw.model === 'string' ? raw.model.trim() : '',
          }
        })
        .filter((item): item is AiCommitProfile => Boolean(item))
    : []

  const dedupedProfiles: AiCommitProfile[] = []
  const usedIds = new Set<string>()
  for (const profile of normalizedProfiles) {
    if (usedIds.has(profile.id)) continue
    usedIds.add(profile.id)
    dedupedProfiles.push(profile)
  }

  if (dedupedProfiles.length > 0) return dedupedProfiles

  return [
    {
      ...defaultAiCommitProfile(),
      apiBaseUrl: typeof legacyConfig.apiBaseUrl === 'string' ? legacyConfig.apiBaseUrl.trim() : defaultAiCommitProfile().apiBaseUrl,
      apiKey: typeof legacyConfig.apiKey === 'string' ? legacyConfig.apiKey.trim() : '',
      model: typeof legacyConfig.model === 'string' ? legacyConfig.model.trim() : defaultAiCommitProfile().model,
    },
  ]
}

function normalizeAiCommitConfig(input: AppConfig['aiCommit'] | unknown): AiCommitConfig {
  const defaults = defaultAiCommitConfig()
  const raw = input && typeof input === 'object' ? (input as Partial<AiCommitConfig>) : {}
  const profiles = normalizeAiCommitProfiles(raw.profiles, raw)
  const requestedActiveProfileId = typeof raw.activeProfileId === 'string' ? raw.activeProfileId.trim() : ''
  const activeProfile = profiles.find((profile) => profile.id === requestedActiveProfileId) ?? profiles[0]!
  const loadedAgentProfileKeys = Array.isArray(raw.loadedAgentProfileKeys)
    ? Array.from(
        new Set(
          raw.loadedAgentProfileKeys
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      )
    : defaults.loadedAgentProfileKeys

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    channel: raw.channel === 'agent' ? 'agent' : 'script',
    agent: typeof raw.agent === 'string' && raw.agent.trim() ? raw.agent.trim() : defaults.agent,
    agentModel: typeof raw.agentModel === 'string' ? raw.agentModel.trim() : defaults.agentModel,
    activeProfileId: activeProfile.id,
    profiles,
    loadedAgentProfileKeys,
    apiBaseUrl: activeProfile.apiBaseUrl || defaults.apiBaseUrl,
    apiKey: activeProfile.apiKey || '',
    model: activeProfile.model || defaults.model,
    wslPwshPath: typeof raw.wslPwshPath === 'string' && raw.wslPwshPath.trim() ? raw.wslPwshPath.trim() : defaults.wslPwshPath,
    split: typeof raw.split === 'boolean' ? raw.split : defaults.split,
    splitMaxBatches: Number.isFinite(raw.splitMaxBatches) ? Math.max(1, Math.min(12, Math.trunc(raw.splitMaxBatches as number))) : defaults.splitMaxBatches,
    maxBullets: Number.isFinite(raw.maxBullets) ? Math.max(1, Math.min(20, Math.trunc(raw.maxBullets as number))) : defaults.maxBullets,
  }
}

function normalizeCodexProviderApiKeys(input: AppConfig['codexProviderApiKeys'] | unknown, legacySnapshotInput?: unknown): Record<string, Record<string, string>> {
  if (!input || typeof input !== 'object') return {}

  const entries = Object.entries(input as Record<string, unknown>)
  const looksScoped = entries.some(([, value]) => value && typeof value === 'object')

  if (!looksScoped) {
    const legacyProviderApiKeys = Object.fromEntries(entries.map(([key, value]) => [key.trim(), typeof value === 'string' ? value.trim() : ''] as const).filter(([key]) => Boolean(key)))

    const legacySnapshot = normalizeSingleCodexSettingsSnapshot(legacySnapshotInput)
    if (legacySnapshot && Object.keys(legacyProviderApiKeys).length > 0) {
      return {
        [getCodexScopeCacheKey(legacySnapshot.scope)]: legacyProviderApiKeys,
      }
    }

    return Object.keys(legacyProviderApiKeys).length > 0 ? { legacy: legacyProviderApiKeys } : {}
  }

  return Object.fromEntries(
    entries
      .map(([scopeKey, value]) => {
        const normalizedScopeKey = scopeKey.trim()
        if (!normalizedScopeKey || !value || typeof value !== 'object') return null
        const scopedProviderApiKeys = Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .map(([providerKey, providerValue]) => [providerKey.trim(), typeof providerValue === 'string' ? providerValue.trim() : ''] as const)
            .filter(([providerKey]) => Boolean(providerKey)),
        )
        return [normalizedScopeKey, scopedProviderApiKeys] as const
      })
      .filter((entry): entry is readonly [string, Record<string, string>] => Boolean(entry)),
  )
}

function normalizeCodexEnvironmentScope(input: unknown): CodexEnvironmentScope | undefined {
  if (!input || typeof input !== 'object') return undefined
  const raw = input as Partial<CodexEnvironmentScope>
  const target = raw.target === 'wsl' ? 'wsl' : raw.target === 'native' ? 'native' : null
  const hostPlatform = raw.hostPlatform === 'windows' ? 'windows' : raw.hostPlatform === 'linux' ? 'linux' : raw.hostPlatform === 'macos' ? 'macos' : null
  const runtimeMode = typeof raw.runtimeMode === 'string' ? raw.runtimeMode.trim() : ''
  const homePath = typeof raw.homePath === 'string' ? raw.homePath.trim() : ''
  const configPath = typeof raw.configPath === 'string' ? raw.configPath.trim() : ''
  const envStorage = raw.envStorage === 'bashrc' ? 'bashrc' : raw.envStorage === 'windows-user-env' ? 'windows-user-env' : null
  const envStoragePath = typeof raw.envStoragePath === 'string' ? raw.envStoragePath.trim() : ''

  if (!target || !hostPlatform || !runtimeMode || !homePath || !configPath || !envStorage || !envStoragePath) {
    return undefined
  }

  return {
    target,
    hostPlatform,
    runtimeMode: runtimeMode as CodexEnvironmentScope['runtimeMode'],
    homePath,
    configPath,
    envStorage,
    envStoragePath,
  }
}

function normalizeCodexProviderKey(value: string): string {
  return value.trim().replace(/\s+/g, '-')
}

function normalizeCodexModelProviderConfig(providerKey: string, value: unknown): CodexModelProviderConfig | null {
  if (!value || typeof value !== 'object') return null

  const raw = value as Partial<CodexModelProviderConfig>
  const name = typeof raw.name === 'string' ? raw.name.trim() : providerKey
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const wireApi = typeof raw.wireApi === 'string' ? raw.wireApi.trim() : 'responses'
  const envKey = typeof raw.envKey === 'string' ? raw.envKey.trim() : 'OPENAI_API_KEY'
  const requiresOpenaiAuth = typeof raw.requiresOpenaiAuth === 'boolean' ? raw.requiresOpenaiAuth : true

  return {
    name: name || providerKey,
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    baseUrl,
    wireApi: wireApi || 'responses',
    requiresOpenaiAuth,
    envKey: envKey || 'OPENAI_API_KEY',
  }
}

function normalizeCodexConfigSnapshot(input: unknown): CodexConfig | undefined {
  if (!input || typeof input !== 'object') return undefined

  const raw = input as Partial<CodexConfig>
  const rawProviders = raw.modelProviders && typeof raw.modelProviders === 'object' ? (raw.modelProviders as Record<string, unknown>) : {}

  const modelProviders = Object.fromEntries(
    Object.entries(rawProviders)
      .map(([rawKey, rawValue]) => {
        const key = normalizeCodexProviderKey(rawKey)
        if (!key) return null
        const normalized = normalizeCodexModelProviderConfig(key, rawValue)
        if (!normalized) return null
        return [key, normalized] as const
      })
      .filter((entry): entry is readonly [string, CodexModelProviderConfig] => Boolean(entry)),
  )

  const providerKeys = Object.keys(modelProviders)
  if (providerKeys.length === 0) return undefined

  const requestedModelProvider = typeof raw.modelProvider === 'string' ? raw.modelProvider.trim() : ''
  const modelProvider = modelProviders[requestedModelProvider] ? requestedModelProvider : providerKeys[0]!

  return {
    modelProvider,
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    modelReasoningEffort: typeof raw.modelReasoningEffort === 'string' ? raw.modelReasoningEffort.trim() : '',
    preferredAuthMethod: typeof raw.preferredAuthMethod === 'string' ? raw.preferredAuthMethod.trim() : '',
    approvalPolicy: typeof raw.approvalPolicy === 'string' && raw.approvalPolicy.trim() ? (raw.approvalPolicy.trim() as CodexApprovalPolicy) : 'on-request',
    sandboxMode: typeof raw.sandboxMode === 'string' && raw.sandboxMode.trim() ? (raw.sandboxMode.trim() as CodexSandboxMode) : 'workspace-write',
    approvalsReviewer: typeof raw.approvalsReviewer === 'string' ? raw.approvalsReviewer.trim() : '',
    modelProviders,
  }
}

function normalizeSingleCodexSettingsSnapshot(input: unknown): CodexSettingsSnapshot | undefined {
  if (!input || typeof input !== 'object') return undefined

  const raw = input as Partial<CodexSettingsSnapshot>
  const scope = normalizeCodexEnvironmentScope(raw.scope)
  if (!scope) return undefined

  const config = normalizeCodexConfigSnapshot(raw.config)
  if (!config) return undefined
  const rawProviderApiKeys = raw.providerApiKeys && typeof raw.providerApiKeys === 'object' ? (raw.providerApiKeys as Record<string, unknown>) : {}
  const normalizedProviderApiKeys = Object.fromEntries(Object.keys(config.modelProviders).map((key) => [key, typeof rawProviderApiKeys[key] === 'string' ? String(rawProviderApiKeys[key]).trim() : '']))

  return {
    scope,
    providerApiKeys: normalizedProviderApiKeys,
    configExists: Boolean(raw.configExists),
    config,
  }
}

function normalizeCodexSettingsSnapshots(input: AppConfig['codexSettingsSnapshots'] | unknown, legacySnapshotInput?: unknown): CodexSettingsSnapshotMap {
  const normalizedMap: CodexSettingsSnapshotMap = {}
  let hasScopedSnapshots = false

  if (input && typeof input === 'object') {
    for (const [scopeKey, value] of Object.entries(input as Record<string, unknown>)) {
      const normalizedScopeKey = scopeKey.trim()
      if (!normalizedScopeKey) continue
      const normalizedSnapshot = normalizeSingleCodexSettingsSnapshot(value)
      if (!normalizedSnapshot) continue
      normalizedMap[normalizedScopeKey] = normalizedSnapshot
      hasScopedSnapshots = true
    }
  }

  const legacySnapshot = normalizeSingleCodexSettingsSnapshot(legacySnapshotInput)
  if (legacySnapshot && !hasScopedSnapshots) {
    normalizedMap[getCodexScopeCacheKey(legacySnapshot.scope)] = legacySnapshot
  }

  return normalizedMap
}

function normalizeSingleCodexGatewayBinding(scopeKey: string, input: unknown): CodexGatewayBinding | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const normalizedScopeKey = scopeKey.trim()
  if (!normalizedScopeKey) return undefined

  const raw = input as Partial<CodexGatewayBinding>
  const providerId = typeof raw.providerId === 'string' ? raw.providerId.trim() : ''
  const directSnapshot = normalizeSingleCodexSettingsSnapshot(raw.directSnapshot)
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt.trim() : ''

  return {
    enabled: Boolean(raw.enabled),
    scopeKey: typeof raw.scopeKey === 'string' && raw.scopeKey.trim() ? raw.scopeKey.trim() : normalizedScopeKey,
    providerId,
    directSnapshot,
    updatedAt: updatedAt || undefined,
  }
}

function normalizeCodexGatewayBindings(input: AppConfig['codexGatewayBindings'] | unknown): CodexGatewayBindingMap {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}

  return Object.fromEntries(
    Object.entries(input as Record<string, unknown>)
      .map(([scopeKey, value]) => {
        const normalized = normalizeSingleCodexGatewayBinding(scopeKey, value)
        return normalized ? ([normalized.scopeKey, normalized] as const) : null
      })
      .filter((entry): entry is readonly [string, CodexGatewayBinding] => Boolean(entry)),
  )
}

function normalizeClaudeRuntimeProfileGateway(input: unknown): ClaudeRuntimeProfileGatewayBinding | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Partial<ClaudeRuntimeProfileGatewayBinding>
  const providerId = typeof raw.providerId === 'string' ? raw.providerId.trim() : ''
  const modelAlias = typeof raw.modelAlias === 'string' ? raw.modelAlias.trim() : ''
  const upstreamModel = typeof raw.upstreamModel === 'string' ? raw.upstreamModel.trim() : ''
  const directConfig = raw.directConfig && typeof raw.directConfig === 'object' ? normalizeClaudeBashrcConfig(raw.directConfig as unknown as Record<string, unknown>) : undefined

  if (!providerId && !modelAlias && !directConfig) return undefined

  const binding: ClaudeRuntimeProfileGatewayBinding = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : false,
    providerId,
    directConfig,
  }
  if (modelAlias) binding.modelAlias = modelAlias
  if (upstreamModel) binding.upstreamModel = upstreamModel
  return binding
}

function stripLegacyClaudeGatewayDirectConfig(gateway: ClaudeRuntimeProfileGatewayBinding | undefined): ClaudeRuntimeProfileGatewayBinding | undefined {
  if (!gateway) return undefined
  if (!gateway.enabled && !gateway.providerId && !gateway.modelAlias && !gateway.upstreamModel) return undefined

  const binding: ClaudeRuntimeProfileGatewayBinding = {
    enabled: gateway.enabled,
    providerId: gateway.providerId,
  }
  if (gateway.modelAlias) binding.modelAlias = gateway.modelAlias
  if (gateway.upstreamModel) binding.upstreamModel = gateway.upstreamModel
  return binding
}

function normalizeClaudeRuntimeProfiles(profiles: AppConfig['claudeRuntimeProfiles'] | unknown, activeProfileId: unknown): { profiles: ClaudeRuntimeProfile[]; activeProfileId: string } {
  const normalizedProfiles = Array.isArray(profiles)
    ? profiles
        .map((item, index): (ClaudeRuntimeProfile & { sortOrder: number }) | null => {
          if (!item || typeof item !== 'object') return null
          const raw = item as Partial<ClaudeRuntimeProfile>
          const id = typeof raw.id === 'string' ? raw.id.trim() : ''
          const name = typeof raw.name === 'string' ? raw.name.trim() : ''
          const config = raw.config && typeof raw.config === 'object' ? normalizeClaudeBashrcConfig(raw.config as unknown as Record<string, unknown>) : defaultClaudeBashrcConfig()
          const gateway = normalizeClaudeRuntimeProfileGateway(raw.gateway)
          if (!id || !name) return null
          const profile: ClaudeRuntimeProfile & { sortOrder: number } = {
            id,
            name,
            config: gateway?.directConfig ?? config,
            sortOrder: index,
          }
          const nextGateway = stripLegacyClaudeGatewayDirectConfig(gateway)
          if (nextGateway) profile.gateway = nextGateway
          return profile
        })
        .filter((item): item is ClaudeRuntimeProfile & { sortOrder: number } => Boolean(item))
    : []

  const dedupedProfiles: ClaudeRuntimeProfile[] = []
  const usedIds = new Set<string>()
  for (const profile of normalizedProfiles) {
    if (usedIds.has(profile.id)) continue
    usedIds.add(profile.id)
    dedupedProfiles.push({
      id: profile.id,
      name: profile.name,
      config: profile.config,
      gateway: profile.gateway,
    })
  }

  if (dedupedProfiles.length === 0) {
    dedupedProfiles.push({
      id: DEFAULT_CLAUDE_RUNTIME_PROFILE_ID,
      name: DEFAULT_CLAUDE_RUNTIME_PROFILE_NAME,
      config: defaultClaudeBashrcConfig(),
    })
  }

  const normalizedActiveProfileId = typeof activeProfileId === 'string' ? activeProfileId.trim() : ''
  const active = dedupedProfiles.some((profile) => profile.id === normalizedActiveProfileId) ? normalizedActiveProfileId : dedupedProfiles[0]!.id

  return { profiles: dedupedProfiles, activeProfileId: active }
}

let cachedConfig: AppConfig | undefined

/**
 * config.json 里的密钥密文槽位归一化：只认 `v1:` 密文，其它（旧版明文 / 乱写）一律丢掉，
 * 明文由“明文密钥迁移”单独处理，不混进密文槽位。
 */
function normalizeSecretVault(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return Object.fromEntries(
    Object.entries(input as Record<string, unknown>)
      .map(([rawKey, rawValue]) => [rawKey.trim(), typeof rawValue === 'string' ? rawValue.trim() : ''] as const)
      .filter(([key, value]) => Boolean(key) && isSecretVaultCiphertext(value)),
  )
}

/**
 * 本进程是否已把 config.json 里的密钥密文全部解开过一次。
 *
 * 为什么必须有这个闸：`collectClearedSecretKeys` 把“空值”当成“用户主动清空”。
 * 如果某次启动有密文解不开（换机器 / 换用户 / 密文被改动），内存里这些密钥就是空的，
 * 但磁盘上的密文是完好的——此时若按空值去删，就会把密钥静默抹掉。
 * 只有确认全部解开过，空值才真的是“用户清空”。
 */
let secretsHydrated = false

/**
 * 本进程最近一次写出的密文槽位。
 *
 * cachedConfig 不携带 secretVault（内存里放的是明文，密文只是落盘表示），
 * 所以“明文没变就沿用旧密文”需要单独记住上一次的结果，否则每次保存都会重新加密一遍
 * （配置文件与每日快照会无谓翻新）。
 */
let persistedSecretVault: Record<string, string> = {}

/**
 * 写盘前把密钥加密回 config.json 的 secretVault，并返回去掉明文字段的副本。
 *
 * 设计要点：
 * - 密文就写在 config.json 里（不再有独立密钥库文件）：dev 与安装版共用同一份配置，
 *   也就共用同一份密钥。独立文件曾按应用可执行体分裂，那正是「跑完 dev 密钥就没了」的成因。
 * - 明文没变的槽位沿用原密文：写盘幂等，不会每次保存都刷新整片密文。
 * - 用户主动清空的槽位要把密文真正删掉，否则下次启动又被回填（表现就是「密钥删不掉」）。
 *   两个保护：本次进程确实解开过密文；且配置不是刚经历过损坏恢复。
 */
function sanitizeConfigSecrets(config: AppConfig): AppConfig {
  try {
    if (!isSecretVaultAvailable()) return config
    const plaintext = collectConfigSecrets(config)
    const cleared = secretsHydrated && !config.configRecovery ? new Set(collectClearedSecretKeys(config)) : new Set<string>()
    // 可沿用的旧密文：本进程上次写出的 + 当前配置携带的（刚读盘 / 刚提交）。
    const previousVault: Record<string, string> = { ...persistedSecretVault, ...(config.secretVault ?? {}) }
    const nextVault: Record<string, string> = {}
    for (const [key, ciphertext] of Object.entries(previousVault)) {
      // 槽位消失（provider / profile 被删）不代表用户要丢密钥：密文保留。
      if (!cleared.has(key)) nextVault[key] = ciphertext
    }
    for (const [key, value] of Object.entries(plaintext)) {
      const previous = nextVault[key]
      nextVault[key] = previous && tryDecryptSecretValue(previous) === value ? previous : encryptSecretValue(value)
    }
    persistedSecretVault = nextVault
    const scrubbed = scrubConfigSecrets(config)
    scrubbed.secretVault = nextVault
    return scrubbed
  } catch (error) {
    console.warn('[config] Failed to encrypt secrets before writing config.', error)
    return config
  }
}

/**
 * 启动时把密钥回填进内存配置，来源按优先级：
 * 1. config.json 的 secretVault（当前方案，dev / 安装版共用）；
 * 2. 旧版 safeStorage 密钥库 secrets.v1.json（同一应用身份写过的才解得开，解开的会在下次写盘时升级进 secretVault）；
 * 3. config.json 里的历史明文密钥（极老配置，下次写盘自动加密）。
 */
function hydrateConfigSecrets(config: AppConfig): void {
  const stored: Record<string, string> = {}
  let unreadable = 0
  for (const [key, ciphertext] of Object.entries(config.secretVault ?? {})) {
    const value = tryDecryptSecretValue(ciphertext)
    if (value === undefined) unreadable += 1
    else stored[key] = value
  }
  let legacy: Record<string, string> = {}
  try {
    legacy = readSecretMap()
  } catch {
    legacy = {}
  }
  for (const [key, value] of Object.entries(legacy)) {
    if (!stored[key]) stored[key] = value
  }
  for (const [key, value] of Object.entries(collectConfigSecrets(config))) {
    if (!stored[key]) stored[key] = value
  }
  applyConfigSecrets(config, stored)
  persistedSecretVault = { ...(config.secretVault ?? {}) }
  // 有密文解不开时不能把空值当作用户清空：宁可这次少删，也不要静默抹掉密钥。
  secretsHydrated = unreadable === 0
  if (unreadable > 0) {
    console.warn(`[config] ${unreadable} secret value(s) cannot be decrypted on this machine/user; they stay on disk and must be re-entered in Settings.`)
  }
}

/**
 * project-launcher-config.json 的统一写入协调者（D1/D2）。
 * 所有配置写入都经 commitConfig → markDirty 进入本协调器：内存即时更新为唯一可信来源，
 * 落盘策略（防抖 300ms、最大等待 2s、串行、latest-wins、原子替换、退出 flush）统一管理。
 * 设计见 docs/todo/15-工作区持久化协调器-plan.md。
 */
const workspacePersistence = createWorkspacePersistenceCoordinator(
  async (serialized) => {
    const snapshot = cachedConfig // 捕获对象标识
    await atomicWriteJson(getConfigPath(), serialized)
    // 保持原 saveConfig 行为：写成功后若 cachedConfig 未被新提交替换，清除运行时恢复标记。
    // configRecovery 从不进序列化（见 getSnapshot），清除是纯内存行为、不 bump revision（D27）。
    if (snapshot && cachedConfig === snapshot) {
      cachedConfig = { ...snapshot, configRecovery: undefined }
    }
  },
  () => {
    // configRecovery 是纯运行时状态：序列化时排除，磁盘内容从不包含该字段（D27）。
    const { configRecovery: _configRecovery, ...persistedConfig } = cachedConfig!
    return JSON.stringify({ ...sanitizeConfigSecrets(persistedConfig as AppConfig), configVersion: CURRENT_CONFIG_SCHEMA_VERSION }, null, 2)
  },
)

/** config 域的统一变脏入口；本期唯一调用方是 commitConfig */
function markWorkspaceConfigDirty(reason: string): void {
  workspacePersistence.markDirty(reason)
}

/**
 * 读取 config.json 里还剩多少明文密钥（设置页展示用，纯只读）。
 *
 * 只在用户主动点击时才会真正迁移（见 migratePlaintextConfigSecrets），
 * 启动时不做任何静默写盘。
 */
export function getPlaintextSecretMigrationInfo(): PlaintextSecretMigrationInfo {
  const encryptionAvailable = isSecretVaultAvailable()
  try {
    const configPath = getConfigPath()
    if (!existsSync(configPath)) return { pendingCount: 0, encryptionAvailable }
    const parsed = JSON.parse(readFileSync(configPath, 'utf-8')) as unknown
    if (!parsed || typeof parsed !== 'object') return { pendingCount: 0, encryptionAvailable }
    return { pendingCount: Object.keys(collectConfigSecrets(parsed as AppConfig)).length, encryptionAvailable }
  } catch {
    return { pendingCount: 0, encryptionAvailable }
  }
}

/**
 * 把 config.json 里仍是明文的密钥搬进 secretVault 并重写配置（设置页手动触发）。
 *
 * 不放在启动流程里：启动只做读，不静默改写用户的配置文件。
 * 幂等：没有明文时零写入；可反复点，第二次就是 0。
 */
export async function migratePlaintextConfigSecrets(): Promise<PlaintextSecretMigrationResult> {
  const encryptionAvailable = isSecretVaultAvailable()
  if (!encryptionAvailable) return { encryptionAvailable, migrated: 0, remainingCount: 0, error: 'encryption-unavailable' }

  const pendingBefore = getPlaintextSecretMigrationInfo().pendingCount
  if (pendingBefore === 0) return { encryptionAvailable, migrated: 0, remainingCount: 0 }

  try {
    // 明文已随 loadConfig 回填进内存：触发一次写盘即会加密进 secretVault 并清空明文字段。
    loadConfig()
    markWorkspaceConfigDirty('secretMigration')
    // 用户点的是“现在就做”，等真正落盘再回结果。
    await flushConfigPersistence()
  } catch (error) {
    console.warn('[config] Failed to migrate plaintext secrets.', error)
    return { encryptionAvailable, migrated: 0, remainingCount: pendingBefore, error: error instanceof Error ? error.message : String(error) }
  }

  return { encryptionAvailable, migrated: pendingBefore, remainingCount: getPlaintextSecretMigrationInfo().pendingCount }
}

/**
 * 「一键恢复密钥」的状态：当前空着的密钥里，有多少能从历史快照里找回来。
 *
 * 为什么需要：safeStorage 的密文与写出它的可执行体绑定，只要换过安装路径或用另一个构建跑过，
 * 老密文就没人解得开，用户只能一条条重填。历史快照（每日快照 / 单代 .bak）里这些密钥还是明文，
 * 是唯一还能兵不血刃救回来的来源。
 */
export function getSecretRecoveryInfo(): SecretRecoveryInfo {
  const config = loadConfig()
  const missingKeys = collectClearedSecretKeys(config)
  const candidates = listSecretRecoveryCandidates(getConfigPath())
  const plan = buildSecretRecoveryPlan(missingKeys, candidates)
  let lockedCount = 0
  try {
    lockedCount = readSecretMapLockedKeys().length
  } catch {
    lockedCount = 0
  }
  return { recoverableCount: Object.keys(plan.fills).length, lockedCount, sources: plan.sources }
}

/**
 * 一键把「当前为空」的密钥从旧密钥库 / 历史快照里补回来并写盘。
 *
 * 只填补空槽位：已有值一律不动（宁可少恢复，也不要用一周前的旧 key 覆盖你现在正在用的 key）。
 */
export async function recoverSecretsFromBackups(): Promise<SecretRecoveryResult> {
  let lockedCount = 0
  try {
    lockedCount = readSecretMapLockedKeys().length
  } catch {
    lockedCount = 0
  }

  try {
    const config = loadConfig()
    // 旧密钥库能解开的部分已在 hydrate 时进内存；这里补齐它解不开、但快照里还有明文的那部分。
    const legacyReadable = readSecretMap()
    const missingKeys = collectClearedSecretKeys(config)
    const candidates = listSecretRecoveryCandidates(getConfigPath())
    const plan = buildSecretRecoveryPlan(missingKeys, candidates)
    const fills: Record<string, string> = { ...plan.fills }
    for (const key of missingKeys) {
      if (!fills[key] && legacyReadable[key]) fills[key] = legacyReadable[key]
    }

    const recovered = Object.keys(fills).length
    if (recovered === 0) return { ok: true, recovered: 0, lockedCount, sources: plan.sources }

    // applyConfigSecrets 只填「容器还在」的槽位，不会给已删除的 provider / profile 复活密钥。
    applyConfigSecrets(config, fills)
    markWorkspaceConfigDirty('secretRecovery')
    await flushConfigPersistence()
    return { ok: true, recovered, lockedCount, sources: plan.sources }
  } catch (error) {
    console.warn('[config] Failed to recover secrets from backups.', error)
    return { ok: false, recovered: 0, lockedCount, sources: [], error: error instanceof Error ? error.message : String(error) }
  }
}

function normalizeDocLinkTags(input: AppConfig['docLinkTags'] | unknown): NonNullable<AppConfig['docLinkTags']> {
  if (!Array.isArray(input)) return []

  const deduped: NonNullable<AppConfig['docLinkTags']> = []
  const used = new Set<string>()
  for (let i = 0; i < input.length; i += 1) {
    const item = input[i] as Partial<{ value: unknown; label: unknown; sortOrder: unknown }>
    const value = typeof item?.value === 'string' ? item.value.trim() : ''
    const label = typeof item?.label === 'string' ? item.label.trim() : ''
    if (!value || !label || used.has(value)) continue
    used.add(value)
    deduped.push({
      value,
      label,
      sortOrder: Number.isFinite(item?.sortOrder as number) ? Number(item?.sortOrder) : deduped.length,
    })
  }

  return deduped
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((item, index) => ({ ...item, sortOrder: index }))
}

const TERMINAL_DOCK_MIN_HEIGHT = 160
const TERMINAL_DOCK_MAX_TITLE_ENTRIES = 200
const TERMINAL_DOCK_MAX_TITLE_LENGTH = 80
const TERMINAL_DOCK_MAX_ORDER_ENTRIES = 500

/** 终端集合面板（Ctrl+J）几何 clamp：sizeRatio [0.2, 0.8]、列表宽度 [160, 360]。 */
const FLOATING_PANEL_MIN_SIZE_RATIO = 0.2
const FLOATING_PANEL_MAX_SIZE_RATIO = 0.8
const FLOATING_PANEL_DEFAULT_SIZE_RATIO = 0.35
const FLOATING_PANEL_MIN_LIST_WIDTH = 160
const FLOATING_PANEL_MAX_LIST_WIDTH = 360
const FLOATING_PANEL_DEFAULT_LIST_WIDTH = 208

/** 项目内快捷目录归一化：空配置归一为 undefined，不写进快照。 */
function normalizeProjectQuickFoldersField(value: unknown): SavedProject['quickFolders'] {
  const normalized = normalizeProjectQuickFolders(value)
  return normalized.length > 0 ? normalized : undefined
}

/** 项目终端 title / order 归一化：titles 为覆盖标题表，order 为展示顺序（去重、限长）。 */
function normalizeProjectTerminalDock(value: unknown): SavedProject['terminalDock'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as { titles?: unknown; order?: unknown }

  const titleEntries: Array<[string, string]> = []
  if (raw.titles && typeof raw.titles === 'object' && !Array.isArray(raw.titles)) {
    for (const [rawKey, rawTitle] of Object.entries(raw.titles as Record<string, unknown>)) {
      const key = rawKey.trim()
      if (!key) continue
      if (typeof rawTitle !== 'string') continue
      const title = rawTitle.trim()
      if (!title) continue
      titleEntries.push([key, title.slice(0, TERMINAL_DOCK_MAX_TITLE_LENGTH)])
      if (titleEntries.length >= TERMINAL_DOCK_MAX_TITLE_ENTRIES) break
    }
  }

  const orderEntries: string[] = []
  if (Array.isArray(raw.order)) {
    const seen = new Set<string>()
    for (const rawKey of raw.order) {
      if (typeof rawKey !== 'string') continue
      const key = rawKey.trim()
      if (!key || seen.has(key)) continue
      seen.add(key)
      orderEntries.push(key.slice(0, 200))
      if (orderEntries.length >= TERMINAL_DOCK_MAX_ORDER_ENTRIES) break
    }
  }

  // 无任何有效字段时不落空对象：等价于未配置。
  if (titleEntries.length === 0 && orderEntries.length === 0) return undefined

  return {
    ...(titleEntries.length > 0 ? { titles: Object.fromEntries(titleEntries) } : {}),
    ...(orderEntries.length > 0 ? { order: orderEntries } : {}),
  }
}

function normalizeAgentHookConfig(value: AppConfig['agentHooks'] | unknown): NonNullable<AppConfig['agentHooks']> {
  const raw = value && typeof value === 'object' ? (value as NonNullable<AppConfig['agentHooks']>) : {}
  const rawFeishu = raw.feishu && typeof raw.feishu === 'object' ? raw.feishu : {}
  const rawTranscriptImport = raw.transcriptImport && typeof raw.transcriptImport === 'object' ? raw.transcriptImport : {}
  const rawLocalAgent = raw.localAgent && typeof raw.localAgent === 'object' ? raw.localAgent : {}
  const rawDesktop = raw.desktop && typeof raw.desktop === 'object' ? raw.desktop : {}
  const filterNotifyOn = (list: unknown): AgentHookFeishuNotifyEvent[] | undefined => (Array.isArray(list) ? list.filter((item): item is AgentHookFeishuNotifyEvent => (AGENT_HOOK_NOTIFY_EVENTS as readonly string[]).includes(item)) : undefined)
  const feishuNotifyOn = filterNotifyOn(rawFeishu.notifyOn)
  const desktopNotifyOn = filterNotifyOn(rawDesktop.notifyOn)

  return {
    ...DEFAULT_AGENT_HOOK_CONFIG,
    ...raw,
    localAgent: {
      ...DEFAULT_AGENT_HOOK_CONFIG.localAgent,
      ...rawLocalAgent,
    },
    desktop: {
      ...DEFAULT_AGENT_HOOK_CONFIG.desktop,
      ...rawDesktop,
      ...(desktopNotifyOn ? { notifyOn: desktopNotifyOn } : {}),
    },
    feishu: {
      ...DEFAULT_AGENT_HOOK_CONFIG.feishu,
      ...rawFeishu,
      ...(feishuNotifyOn ? { notifyOn: feishuNotifyOn } : {}),
    },
    transcriptImport: {
      ...DEFAULT_AGENT_HOOK_CONFIG.transcriptImport,
      ...rawTranscriptImport,
    },
  }
}

function normalizeAgentLogsConfig(value: AppConfig['agentLogs'] | unknown): NonNullable<AppConfig['agentLogs']> {
  const raw = value && typeof value === 'object' ? (value as Partial<AgentLogsConfig>) : {}

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_AGENT_LOGS_CONFIG.enabled,
  }
}

function normalizeCacheLocationConfig(value: AppConfig['cacheLocation'] | unknown): AppCacheLocationConfig {
  const raw = value && typeof value === 'object' ? (value as Partial<AppCacheLocationConfig>) : {}
  const mode = raw.mode === 'install' || raw.mode === 'custom' ? raw.mode : 'default'
  const customPath = typeof raw.customPath === 'string' && raw.customPath.trim() ? resolve(raw.customPath.trim()) : undefined

  if (mode === 'custom') {
    return {
      mode,
      customPath,
    }
  }

  return { mode }
}

function normalizePreviewLimitMb(value: unknown, defaultMb: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return defaultMb
  return Math.min(MAX_FILE_PREVIEW_LIMIT_MB, Math.max(MIN_FILE_PREVIEW_LIMIT_MB, Math.round(parsed)))
}

function normalizeCodeTreeAutoLoadFileLimit(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_CODE_TREE_AUTOLOAD_FILE_LIMIT
  return Math.min(MAX_CODE_TREE_AUTOLOAD_FILE_LIMIT, Math.max(MIN_CODE_TREE_AUTOLOAD_FILE_LIMIT, Math.round(parsed)))
}

function normalizeGitChangedFilesLimit(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_GIT_CHANGED_FILES_LIMIT
  return Math.min(MAX_GIT_CHANGED_FILES_LIMIT, Math.max(MIN_GIT_CHANGED_FILES_LIMIT, Math.round(parsed)))
}

function normalizeGestureHistoryStepDistance(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_GESTURE_HISTORY_STEP_DISTANCE
  return Math.min(MAX_GESTURE_HISTORY_STEP_DISTANCE, Math.max(MIN_GESTURE_HISTORY_STEP_DISTANCE, Math.round(parsed)))
}

function normalizeComponentGapDistance(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_COMPONENT_GAP_DISTANCE
  return Math.min(MAX_COMPONENT_GAP_DISTANCE, Math.max(MIN_COMPONENT_GAP_DISTANCE, Math.round(parsed)))
}

function normalizeHomeRecentRailCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_HOME_RECENT_RAIL_COUNT
  return Math.min(MAX_HOME_RECENT_RAIL_COUNT, Math.max(MIN_HOME_RECENT_RAIL_COUNT, Math.round(parsed)))
}

/** ACP 并发会话数：设置页与配置文件共用同一区间（1–12，默认 4）。 */
function normalizeAcpConcurrency(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_ACP_SESSION_CONCURRENCY
  return Math.min(MAX_ACP_SESSION_CONCURRENCY, Math.max(MIN_ACP_SESSION_CONCURRENCY, Math.trunc(parsed)))
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** id 稳定可复现：显式 id 优先，缺失按显示名派生；冲突追加序号，见 shared/acpAgents。 */
export function normalizeAcpAgents(value: unknown): AgentRuntimeAcpAgentConfig[] {
  if (!Array.isArray(value)) return []
  return normalizeAcpAgentEntries(value.map((item) => ({ value: item })))
}

/** `base` 用于局部更新：partial 里没带的字段沿用当前配置，避免保存自定义 Agent 时把并发数重置。 */
export function normalizeAgentRuntimeConfig(input: unknown, base?: AppConfig['agentRuntime']): NonNullable<AppConfig['agentRuntime']> {
  const record = asRecord(input) ?? {}
  const agents = Object.hasOwn(record, 'acpAgents') ? normalizeAcpAgents(record.acpAgents) : (base?.acpAgents ?? [])
  // ACP 通信日志开关：显式为 true 才保留（默认关闭），局部更新时沿用当前值。
  const traceLog = Object.hasOwn(record, 'acpTraceLog') ? record.acpTraceLog === true : base?.acpTraceLog === true
  // ACP 总开关：默认开启，显式 false 才落盘；局部更新时沿用当前值。
  const enabled = Object.hasOwn(record, 'acpEnabled') ? record.acpEnabled !== false : base?.acpEnabled !== false
  return {
    ...(traceLog ? { acpTraceLog: true } : {}),
    acpConcurrency: normalizeAcpConcurrency(Object.hasOwn(record, 'acpConcurrency') ? record.acpConcurrency : base?.acpConcurrency),
    ...(!enabled ? { acpEnabled: false } : {}),
    ...(agents.length ? { acpAgents: agents } : {}),
  }
}

type FilePreviewLimits = Pick<AppConfig, 'imagePreviewLimitMb' | 'pdfPreviewLimitMb' | 'audioPreviewLimitMb' | 'videoPreviewLimitMb' | 'docxPreviewLimitMb'>

/** 归一化四类预览上限；旧版单一 filePreviewLimitMb 不再继承，统一使用约定默认值。 */
function normalizeFilePreviewLimits(source: Partial<AppConfig> & { filePreviewLimitMb?: unknown }): FilePreviewLimits {
  return {
    imagePreviewLimitMb: normalizePreviewLimitMb(source.imagePreviewLimitMb, DEFAULT_IMAGE_PREVIEW_LIMIT_MB),
    pdfPreviewLimitMb: normalizePreviewLimitMb(source.pdfPreviewLimitMb, DEFAULT_PDF_PREVIEW_LIMIT_MB),
    audioPreviewLimitMb: normalizePreviewLimitMb(source.audioPreviewLimitMb, DEFAULT_AUDIO_PREVIEW_LIMIT_MB),
    videoPreviewLimitMb: normalizePreviewLimitMb(source.videoPreviewLimitMb, DEFAULT_VIDEO_PREVIEW_LIMIT_MB),
    docxPreviewLimitMb: normalizePreviewLimitMb(source.docxPreviewLimitMb, DEFAULT_DOCX_PREVIEW_LIMIT_MB),
  }
}

function normalizeShortcutPreferences(value: AppConfig['shortcutPreferences'] | unknown): ShortcutPreferencesConfig {
  const raw = value && typeof value === 'object' ? (value as Partial<ShortcutPreferencesConfig>) : {}

  return {
    quickTranscriptCaptureOpenViewer: typeof raw.quickTranscriptCaptureOpenViewer === 'boolean' ? raw.quickTranscriptCaptureOpenViewer : DEFAULT_SHORTCUT_PREFERENCES.quickTranscriptCaptureOpenViewer,
    floatingTerminalToggleAccelerator: FLOATING_TERMINAL_TOGGLE_ACCELERATORS.includes(raw.floatingTerminalToggleAccelerator as FloatingTerminalToggleAccelerator) ? (raw.floatingTerminalToggleAccelerator as FloatingTerminalToggleAccelerator) : DEFAULT_SHORTCUT_PREFERENCES.floatingTerminalToggleAccelerator,
    browserPanelToggleAccelerator: BROWSER_PANEL_TOGGLE_ACCELERATORS.includes(raw.browserPanelToggleAccelerator as BrowserPanelToggleAccelerator) ? (raw.browserPanelToggleAccelerator as BrowserPanelToggleAccelerator) : DEFAULT_SHORTCUT_PREFERENCES.browserPanelToggleAccelerator,
    globalHomeShortcutBehavior: GLOBAL_HOME_SHORTCUT_BEHAVIORS.includes(raw.globalHomeShortcutBehavior as GlobalHomeShortcutBehavior) ? (raw.globalHomeShortcutBehavior as GlobalHomeShortcutBehavior) : DEFAULT_SHORTCUT_PREFERENCES.globalHomeShortcutBehavior,
  }
}

/** 需求池偏好：只保留非空字符串的默认 Agent 名与合法通道值，其余回落为未设置。 */
function normalizeRequirementDispatchConfig(value: AppConfig['requirementDispatch'] | unknown): RequirementDispatchConfig {
  const raw = value && typeof value === 'object' ? (value as Partial<RequirementDispatchConfig>) : {}
  const defaultAgent = typeof raw.defaultAgent === 'string' ? raw.defaultAgent.trim() : ''
  const composerSource = raw.composerSource === 'model' || raw.composerSource === 'cli' || raw.composerSource === 'none' ? raw.composerSource : undefined
  const normalized: RequirementDispatchConfig = {}
  if (defaultAgent) normalized.defaultAgent = defaultAgent
  if (composerSource) normalized.composerSource = composerSource
  return normalized
}

/** 终端集合面板几何归一化：sizeRatio clamp [0.2,0.8]、旧 free 停靠迁移为 bottom；旧实例数组整体丢弃。 */
function normalizeFloatingPanel(value: unknown): FloatingTerminalPanelState | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as { dock?: unknown; sizeRatio?: unknown; listWidth?: unknown; listCollapsed?: unknown; hidden?: unknown }
  const clampNumber = (input: unknown, fallback: number, min: number, max: number): number => {
    const parsed = typeof input === 'number' ? input : Number(input)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(max, Math.max(min, parsed))
  }
  // 旧版本遗留的 'free' 停靠已下线，迁移为 bottom。
  const dock = raw.dock === 'top' || raw.dock === 'bottom' || raw.dock === 'left' || raw.dock === 'right' ? raw.dock : raw.dock === 'free' ? 'bottom' : 'bottom'
  return {
    dock,
    sizeRatio: clampNumber(raw.sizeRatio, FLOATING_PANEL_DEFAULT_SIZE_RATIO, FLOATING_PANEL_MIN_SIZE_RATIO, FLOATING_PANEL_MAX_SIZE_RATIO),
    listWidth: clampNumber(raw.listWidth, FLOATING_PANEL_DEFAULT_LIST_WIDTH, FLOATING_PANEL_MIN_LIST_WIDTH, FLOATING_PANEL_MAX_LIST_WIDTH),
    listCollapsed: raw.listCollapsed === true,
    hidden: raw.hidden === true,
  }
}

function normalizeCodeFileExclusions(value: AppConfig['codeFileExclusions'] | unknown): ProjectFileExclusionsConfig {
  const input = value && typeof value === 'object' ? (value as Partial<ProjectFileExclusionsConfig>) : {}
  const normalize = (items: unknown, fallback: string[]) => {
    if (!Array.isArray(items)) return [...fallback]
    return Array.from(
      new Set(
        items
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item && item !== '.' && item !== '..' && !item.includes('/') && !item.includes('\\')),
      ),
    ).slice(0, 200)
  }
  return {
    directories: normalize(input.directories, DEFAULT_CODE_FILE_EXCLUSIONS.directories),
    files: normalize(input.files, DEFAULT_CODE_FILE_EXCLUSIONS.files),
  }
}

function normalizeAiEnvironmentConfig(config: AppConfig): AppConfig['aiEnvironment'] {
  try {
    const capability = capabilityManager.get()
    return migrateLegacyEnvironment(config.aiEnvironment, capability, {
      runtimeLauncherScript: config.runtimeLauncherScript,
      aiCommitEntrypoint: config.aiEnvironment?.aiCommitEntrypoint,
    })
  } catch {
    return config.aiEnvironment
  }
}

export function loadConfig(): AppConfig {
  if (cachedConfig) return cachedConfig

  const configPath = getConfigPath()
  let rawConfigText: string | undefined
  try {
    rawConfigText = readFileSync(configPath, 'utf-8')
    const migrated = migrateConfigDocument(JSON.parse(rawConfigText))
    const parsed = migrated.document as unknown as AppConfig & { startupDefaultTagId?: string }
    const legacyStartupDefaultTagId = parsed.startupDefaultTagId
    const normalizedProjects = Array.isArray(parsed.projects)
      ? parsed.projects.map((project) => {
          const favorites = Array.isArray(project.codeFileDrawerState?.favorites)
            ? project.codeFileDrawerState.favorites
                .filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim())
                .filter(Boolean)
            : []
          const recents = Array.isArray(project.codeFileDrawerState?.recents)
            ? project.codeFileDrawerState.recents
                .filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim())
                .filter(Boolean)
            : []
          const hasDrawerState = favorites.length > 0 || recents.length > 0
          const codeSession = normalizeCodeSession(project.codeSession)
          const terminalDock = normalizeProjectTerminalDock(project.terminalDock)
          return {
            ...project,
            cli: isCliTool(project.cli) ? project.cli : undefined,
            aiRuntimeProfileId: typeof project.aiRuntimeProfileId === 'string' && project.aiRuntimeProfileId.trim() ? project.aiRuntimeProfileId.trim() : undefined,
            codeFileDrawerState: hasDrawerState
              ? {
                  favorites: Array.from(new Set(favorites)),
                  recents: Array.from(new Set(recents)).slice(0, 40),
                }
              : undefined,
            codeSession,
            // 项目级排除配置：相对路径归一化，空配置归一为 undefined（不写进快照）。
            codeFileExclusions: normalizeProjectCodeExclusions(project.codeFileExclusions),
            quickFolders: normalizeProjectQuickFoldersField(project.quickFolders),
            terminalDock,
          }
        })
      : []
    const normalizedRemovedProjects = Array.isArray(parsed.removedProjects)
      ? parsed.removedProjects.map((project) => {
          const favorites = Array.isArray(project.codeFileDrawerState?.favorites)
            ? project.codeFileDrawerState.favorites
                .filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim())
                .filter(Boolean)
            : []
          const recents = Array.isArray(project.codeFileDrawerState?.recents)
            ? project.codeFileDrawerState.recents
                .filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim())
                .filter(Boolean)
            : []
          const hasDrawerState = favorites.length > 0 || recents.length > 0
          const codeSession = normalizeCodeSession(project.codeSession)
          const terminalDock = normalizeProjectTerminalDock(project.terminalDock)
          return {
            ...project,
            cli: isCliTool(project.cli) ? project.cli : undefined,
            aiRuntimeProfileId: typeof project.aiRuntimeProfileId === 'string' && project.aiRuntimeProfileId.trim() ? project.aiRuntimeProfileId.trim() : undefined,
            removedAt: Number.isFinite(project.removedAt) ? Math.trunc(project.removedAt) : Date.now(),
            codeFileDrawerState: hasDrawerState
              ? {
                  favorites: Array.from(new Set(favorites)),
                  recents: Array.from(new Set(recents)).slice(0, 40),
                }
              : undefined,
            codeSession,
            codeFileExclusions: normalizeProjectCodeExclusions(project.codeFileExclusions),
            quickFolders: normalizeProjectQuickFoldersField(project.quickFolders),
            terminalDock,
          }
        })
      : []
    cachedConfig = {
      ...DEFAULT_CONFIG,
      ...parsed,
      configVersion: CURRENT_CONFIG_SCHEMA_VERSION,
      projects: normalizedProjects,
      removedProjects: normalizedRemovedProjects,
      docLinkTags: normalizeDocLinkTags(parsed.docLinkTags),
      codexProviderApiKeys: normalizeCodexProviderApiKeys(parsed.codexProviderApiKeys, (parsed as { codexSettingsSnapshot?: unknown }).codexSettingsSnapshot),
      codexSettingsSnapshots: normalizeCodexSettingsSnapshots(parsed.codexSettingsSnapshots, (parsed as { codexSettingsSnapshot?: unknown }).codexSettingsSnapshot),
      codexGatewayBindings: normalizeCodexGatewayBindings(parsed.codexGatewayBindings),
      aiCommit: normalizeAiCommitConfig(parsed.aiCommit),
      agentHooks: normalizeAgentHookConfig(parsed.agentHooks),
      agentLogs: normalizeAgentLogsConfig(parsed.agentLogs),
      aiGateway: normalizeAiGatewayConfig(parsed.aiGateway),
      remoteGateway: normalizeRemoteGatewayConfig(parsed.remoteGateway),
      aiProviderPresets: normalizeAiProviderPresets(parsed.aiProviderPresets),
      localAgent: normalizeLocalAgentConfig(parsed.localAgent),
      agentRuntime: normalizeAgentRuntimeConfig(parsed.agentRuntime),
      browserAi: normalizeBrowserAiConfig(parsed.browserAi),
      shortcutPreferences: normalizeShortcutPreferences(parsed.shortcutPreferences),
      requirementDispatch: normalizeRequirementDispatchConfig(parsed.requirementDispatch),
      quickActions: normalizeQuickActions(parsed.quickActions),
      cacheLocation: normalizeCacheLocationConfig(parsed.cacheLocation),
      codeFileExclusions: normalizeCodeFileExclusions(parsed.codeFileExclusions),
      ...normalizeFilePreviewLimits(parsed),
      aiEnvironment: normalizeAiEnvironmentConfig({
        ...DEFAULT_CONFIG,
        ...parsed,
      }),
      configRecovery,
    }
    cachedConfig.launchOnLogin = normalizeBooleanFlag(parsed.launchOnLogin, DEFAULT_CONFIG.launchOnLogin ?? false)
    cachedConfig.launchOnLoginDisplayMode = normalizeLaunchOnLoginDisplayMode(parsed.launchOnLoginDisplayMode)
    cachedConfig.closeWindowBehavior = normalizeCloseWindowBehavior(parsed.closeWindowBehavior)
    cachedConfig.mainWindowMaximized = parsed.mainWindowMaximized === true
    cachedConfig.windowsPwshPath = normalizeSystemToolPath(parsed.windowsPwshPath)
    cachedConfig.systemToolPaths = { ...(cachedConfig.windowsPwshPath ? { pwsh: cachedConfig.windowsPwshPath } : {}), ...normalizeSystemToolPaths(parsed.systemToolPaths) }
    delete (cachedConfig as AppConfig & { codexSettingsSnapshot?: unknown }).codexSettingsSnapshot
    delete (cachedConfig as AppConfig & { filePreviewLimitMb?: unknown }).filePreviewLimitMb
    cachedConfig.secretVault = normalizeSecretVault((parsed as { secretVault?: unknown }).secretVault)
    {
      const runtimeProfiles = normalizeAiRuntimeProfiles(parsed.aiRuntimeProfiles, parsed.activeAiRuntimeProfileId)
      cachedConfig.aiRuntimeProfiles = runtimeProfiles.profiles
      cachedConfig.activeAiRuntimeProfileId = runtimeProfiles.activeProfileId
    }
    {
      const runtimeProfiles = normalizeClaudeRuntimeProfiles(parsed.claudeRuntimeProfiles, parsed.activeClaudeRuntimeProfileId)
      cachedConfig.claudeRuntimeProfiles = runtimeProfiles.profiles
      cachedConfig.activeClaudeRuntimeProfileId = runtimeProfiles.activeProfileId
    }
    if (!cachedConfig.startupDefaultFilter && legacyStartupDefaultTagId) {
      cachedConfig.startupDefaultFilter = { type: 'tag', tagId: legacyStartupDefaultTagId }
    }
  } catch (error) {
    const backupPath = rawConfigText ? backupCorruptConfigSync(configPath, rawConfigText) : undefined
    configRecovery = existsSync(configPath)
      ? {
          recovered: true,
          reason: rawConfigText ? 'invalid-json' : 'read-failed',
          backupPath,
          occurredAt: Date.now(),
          message: error instanceof Error ? error.message : String(error),
        }
      : undefined
    const runtimeProfiles = normalizeAiRuntimeProfiles(DEFAULT_CONFIG.aiRuntimeProfiles, DEFAULT_CONFIG.activeAiRuntimeProfileId)
    cachedConfig = {
      ...DEFAULT_CONFIG,
      configVersion: CURRENT_CONFIG_SCHEMA_VERSION,
      docLinkTags: normalizeDocLinkTags(DEFAULT_CONFIG.docLinkTags),
      codexProviderApiKeys: normalizeCodexProviderApiKeys(DEFAULT_CONFIG.codexProviderApiKeys),
      codexSettingsSnapshots: normalizeCodexSettingsSnapshots(DEFAULT_CONFIG.codexSettingsSnapshots),
      codexGatewayBindings: normalizeCodexGatewayBindings(DEFAULT_CONFIG.codexGatewayBindings),
      aiCommit: normalizeAiCommitConfig(DEFAULT_CONFIG.aiCommit),
      aiRuntimeProfiles: runtimeProfiles.profiles,
      activeAiRuntimeProfileId: runtimeProfiles.activeProfileId,
      agentHooks: normalizeAgentHookConfig(DEFAULT_CONFIG.agentHooks),
      agentLogs: normalizeAgentLogsConfig(DEFAULT_CONFIG.agentLogs),
      aiGateway: normalizeAiGatewayConfig(DEFAULT_CONFIG.aiGateway),
      remoteGateway: normalizeRemoteGatewayConfig(DEFAULT_CONFIG.remoteGateway),
      localAgent: normalizeLocalAgentConfig(DEFAULT_CONFIG.localAgent),
      browserAi: normalizeBrowserAiConfig(DEFAULT_CONFIG.browserAi),
      shortcutPreferences: normalizeShortcutPreferences(DEFAULT_CONFIG.shortcutPreferences),
      requirementDispatch: normalizeRequirementDispatchConfig(DEFAULT_CONFIG.requirementDispatch),
      quickActions: normalizeQuickActions(DEFAULT_CONFIG.quickActions),
      cacheLocation: normalizeCacheLocationConfig(DEFAULT_CONFIG.cacheLocation),
      codeFileExclusions: normalizeCodeFileExclusions(DEFAULT_CONFIG.codeFileExclusions),
      ...normalizeFilePreviewLimits(DEFAULT_CONFIG),
      aiEnvironment: normalizeAiEnvironmentConfig(DEFAULT_CONFIG),
      configRecovery,
    }
  }

  // AppConfig 已就绪：把用户配置的系统工具路径同步给解析器（空值 = 自动识别）。
  configureSystemToolPaths(cachedConfig!.systemToolPaths)
  hydrateConfigSecrets(cachedConfig!)
  return cachedConfig!
}

/**
 * 提交成功（D17）：同步更新 cachedConfig + 安排延迟写入。
 * 语义从旧 saveConfig 的「调用返回即落盘」改为「内存已更新 + 已安排写入」；
 * 等待磁盘请用 flushConfigPersistence（保存成功）。
 */
export function commitConfig(config: AppConfig): Promise<void> {
  cachedConfig = config
  markWorkspaceConfigDirty('commitConfig')
  return Promise.resolve()
}

/** 保存成功：等待所有已发生修改真正写入磁盘 */
export function flushConfigPersistence(): Promise<void> {
  return workspacePersistence.flush()
}

/**
 * 带超时护栏的退出用 flush（D22）。
 * timeout 不取消在途写入、不代表保存成功；三种 outcome 由调用方（退出屏障）分别处理。
 */
export function flushConfigPersistenceWithOutcome(timeoutMs: number = WORKSPACE_PERSISTENCE_FLUSH_TIMEOUT_MS): Promise<WorkspacePersistenceFlushOutcome> {
  return flushWithOutcome(workspacePersistence.flush, timeoutMs)
}

/** 协调器当前状态（内部诊断用，v1 不暴露给 renderer） */
export function getWorkspacePersistenceStatus(): WorkspacePersistenceStatus {
  return workspacePersistence.getStatus()
}

export async function updateConfig(partial: Partial<AppConfig>): Promise<AppConfig> {
  const current = loadConfig()
  const updated: AppConfig = {
    ...current,
    ...partial,
    codexProviderApiKeys: Object.hasOwn(partial, 'codexProviderApiKeys') ? normalizeCodexProviderApiKeys(partial.codexProviderApiKeys) : current.codexProviderApiKeys,
    codexSettingsSnapshots: Object.hasOwn(partial, 'codexSettingsSnapshots') ? normalizeCodexSettingsSnapshots(partial.codexSettingsSnapshots) : current.codexSettingsSnapshots,
    codexGatewayBindings: Object.hasOwn(partial, 'codexGatewayBindings') ? normalizeCodexGatewayBindings(partial.codexGatewayBindings) : current.codexGatewayBindings,
    aiCommit: Object.hasOwn(partial, 'aiCommit') ? normalizeAiCommitConfig(partial.aiCommit) : normalizeAiCommitConfig(current.aiCommit),
    agentHooks: Object.hasOwn(partial, 'agentHooks') ? normalizeAgentHookConfig(partial.agentHooks) : current.agentHooks,
    agentLogs: Object.hasOwn(partial, 'agentLogs') ? normalizeAgentLogsConfig(partial.agentLogs) : normalizeAgentLogsConfig(current.agentLogs),
    aiGateway: Object.hasOwn(partial, 'aiGateway') ? normalizeAiGatewayConfig(partial.aiGateway) : normalizeAiGatewayConfig(current.aiGateway),
    remoteGateway: Object.hasOwn(partial, 'remoteGateway') ? normalizeRemoteGatewayConfig(partial.remoteGateway) : normalizeRemoteGatewayConfig(current.remoteGateway),
    aiProviderPresets: Object.hasOwn(partial, 'aiProviderPresets') ? normalizeAiProviderPresets(partial.aiProviderPresets) : normalizeAiProviderPresets(current.aiProviderPresets),
    localAgent: Object.hasOwn(partial, 'localAgent') ? normalizeLocalAgentConfig(partial.localAgent) : normalizeLocalAgentConfig(current.localAgent),
    agentRuntime: Object.hasOwn(partial, 'agentRuntime') ? normalizeAgentRuntimeConfig(partial.agentRuntime, current.agentRuntime) : normalizeAgentRuntimeConfig(current.agentRuntime),
    browserAi: Object.hasOwn(partial, 'browserAi') ? normalizeBrowserAiConfig(partial.browserAi) : normalizeBrowserAiConfig(current.browserAi),
    shortcutPreferences: Object.hasOwn(partial, 'shortcutPreferences') ? normalizeShortcutPreferences(partial.shortcutPreferences) : normalizeShortcutPreferences(current.shortcutPreferences),
    requirementDispatch: Object.hasOwn(partial, 'requirementDispatch') ? normalizeRequirementDispatchConfig(partial.requirementDispatch) : normalizeRequirementDispatchConfig(current.requirementDispatch),
    quickActions: Object.hasOwn(partial, 'quickActions') ? normalizeQuickActions(partial.quickActions) : normalizeQuickActions(current.quickActions),
    floatingPanel: Object.hasOwn(partial, 'floatingPanel') ? normalizeFloatingPanel(partial.floatingPanel) : current.floatingPanel,
    cacheLocation: Object.hasOwn(partial, 'cacheLocation') ? normalizeCacheLocationConfig(partial.cacheLocation) : normalizeCacheLocationConfig(current.cacheLocation),
    codeFileExclusions: Object.hasOwn(partial, 'codeFileExclusions') ? normalizeCodeFileExclusions(partial.codeFileExclusions) : normalizeCodeFileExclusions(current.codeFileExclusions),
    codeTreeAutoLoadFileLimit: Object.hasOwn(partial, 'codeTreeAutoLoadFileLimit') ? normalizeCodeTreeAutoLoadFileLimit(partial.codeTreeAutoLoadFileLimit) : normalizeCodeTreeAutoLoadFileLimit(current.codeTreeAutoLoadFileLimit),
    gitChangedFilesLimit: Object.hasOwn(partial, 'gitChangedFilesLimit') ? normalizeGitChangedFilesLimit(partial.gitChangedFilesLimit) : normalizeGitChangedFilesLimit(current.gitChangedFilesLimit),
    gestureHistoryStepDistance: Object.hasOwn(partial, 'gestureHistoryStepDistance') ? normalizeGestureHistoryStepDistance(partial.gestureHistoryStepDistance) : normalizeGestureHistoryStepDistance(current.gestureHistoryStepDistance),
    componentGapDistance: Object.hasOwn(partial, 'componentGapDistance') ? normalizeComponentGapDistance(partial.componentGapDistance) : normalizeComponentGapDistance(current.componentGapDistance),
    homeRecentRailCount: Object.hasOwn(partial, 'homeRecentRailCount') ? normalizeHomeRecentRailCount(partial.homeRecentRailCount) : normalizeHomeRecentRailCount(current.homeRecentRailCount),
    imagePreviewLimitMb: normalizePreviewLimitMb(Object.hasOwn(partial, 'imagePreviewLimitMb') ? partial.imagePreviewLimitMb : current.imagePreviewLimitMb, DEFAULT_IMAGE_PREVIEW_LIMIT_MB),
    pdfPreviewLimitMb: normalizePreviewLimitMb(Object.hasOwn(partial, 'pdfPreviewLimitMb') ? partial.pdfPreviewLimitMb : current.pdfPreviewLimitMb, DEFAULT_PDF_PREVIEW_LIMIT_MB),
    audioPreviewLimitMb: normalizePreviewLimitMb(Object.hasOwn(partial, 'audioPreviewLimitMb') ? partial.audioPreviewLimitMb : current.audioPreviewLimitMb, DEFAULT_AUDIO_PREVIEW_LIMIT_MB),
    videoPreviewLimitMb: normalizePreviewLimitMb(Object.hasOwn(partial, 'videoPreviewLimitMb') ? partial.videoPreviewLimitMb : current.videoPreviewLimitMb, DEFAULT_VIDEO_PREVIEW_LIMIT_MB),
    docxPreviewLimitMb: normalizePreviewLimitMb(Object.hasOwn(partial, 'docxPreviewLimitMb') ? partial.docxPreviewLimitMb : current.docxPreviewLimitMb, DEFAULT_DOCX_PREVIEW_LIMIT_MB),
  }
  updated.launchOnLogin = Object.hasOwn(partial, 'launchOnLogin') ? normalizeBooleanFlag(partial.launchOnLogin, current.launchOnLogin ?? false) : (current.launchOnLogin ?? false)
  updated.launchOnLoginDisplayMode = Object.hasOwn(partial, 'launchOnLoginDisplayMode') ? normalizeLaunchOnLoginDisplayMode(partial.launchOnLoginDisplayMode) : normalizeLaunchOnLoginDisplayMode(current.launchOnLoginDisplayMode)
  updated.docxPreviewCacheBudgetMb = normalizePreviewLimitMb(Object.hasOwn(partial, 'docxPreviewCacheBudgetMb') ? partial.docxPreviewCacheBudgetMb : current.docxPreviewCacheBudgetMb, DEFAULT_DOCX_PREVIEW_CACHE_BUDGET_MB)
  updated.docxPreviewSofficePath = Object.hasOwn(partial, 'docxPreviewSofficePath') ? (typeof partial.docxPreviewSofficePath === 'string' && partial.docxPreviewSofficePath.trim() ? partial.docxPreviewSofficePath.trim() : undefined) : current.docxPreviewSofficePath
  updated.closeWindowBehavior = Object.hasOwn(partial, 'closeWindowBehavior') ? normalizeCloseWindowBehavior(partial.closeWindowBehavior) : normalizeCloseWindowBehavior(current.closeWindowBehavior)
  delete (updated as AppConfig & { codexSettingsSnapshot?: unknown }).codexSettingsSnapshot
  delete (updated as AppConfig & { filePreviewLimitMb?: unknown }).filePreviewLimitMb
  // 密文槽位只归主进程：renderer 回传的一律丢弃，否则一个落后的快照就能覆盖掉别处写入的密文。
  updated.secretVault = current.secretVault
  const runtimeProfiles = normalizeClaudeRuntimeProfiles(Object.hasOwn(partial, 'claudeRuntimeProfiles') ? partial.claudeRuntimeProfiles : current.claudeRuntimeProfiles, Object.hasOwn(partial, 'activeClaudeRuntimeProfileId') ? partial.activeClaudeRuntimeProfileId : current.activeClaudeRuntimeProfileId)
  updated.claudeRuntimeProfiles = runtimeProfiles.profiles
  updated.activeClaudeRuntimeProfileId = runtimeProfiles.activeProfileId
  const aiRuntimeProfiles = normalizeAiRuntimeProfiles(Object.hasOwn(partial, 'aiRuntimeProfiles') ? partial.aiRuntimeProfiles : current.aiRuntimeProfiles, Object.hasOwn(partial, 'activeAiRuntimeProfileId') ? partial.activeAiRuntimeProfileId : current.activeAiRuntimeProfileId)
  updated.aiRuntimeProfiles = aiRuntimeProfiles.profiles
  updated.activeAiRuntimeProfileId = aiRuntimeProfiles.activeProfileId
  updated.aiEnvironment = normalizeAiEnvironmentConfig(updated)
  updated.systemToolPaths = Object.hasOwn(partial, 'systemToolPaths') ? normalizeSystemToolPaths(partial.systemToolPaths) : normalizeSystemToolPaths(current.systemToolPaths)
  // 旧字段仅作兼容镜像，真实来源是 systemToolPaths。
  updated.windowsPwshPath = updated.systemToolPaths.pwsh
  configureSystemToolPaths(updated.systemToolPaths)

  // 项目级排除配置随 workspace 快照整体写入：落盘前统一归一化，读路径（loadConfig）再兜一层。
  if (Array.isArray(partial.projects)) {
    updated.projects = partial.projects.map((project) => ({
      ...project,
      codeFileExclusions: normalizeProjectCodeExclusions(project.codeFileExclusions),
      quickFolders: normalizeProjectQuickFoldersField(project.quickFolders),
    }))
  }
  if (Array.isArray(partial.removedProjects)) {
    updated.removedProjects = partial.removedProjects.map((project) => ({
      ...project,
      codeFileExclusions: normalizeProjectCodeExclusions(project.codeFileExclusions),
      quickFolders: normalizeProjectQuickFoldersField(project.quickFolders),
    }))
  }

  if (isDestructiveEmptyWorkspaceSnapshot(partial, current)) {
    updated.projects = current.projects
    updated.removedProjects = current.removedProjects
    updated.folders = current.folders
    updated.tags = current.tags
    console.warn(`[config] ignored empty workspace snapshot: refusing to wipe ${current.projects.length} saved projects without removedProjects records`)
  }

  await commitConfig(updated)
  return updated
}
