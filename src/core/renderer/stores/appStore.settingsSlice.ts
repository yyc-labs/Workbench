import type { StateCreator } from 'zustand'
import { getCodexScopeCacheKey } from '../../shared/codexScope'
import type { AiRuntimeProfile, ClaudeRuntimeProfile, CodexGatewayBindingResult, CodexGatewayBindingSaveInput, CodexSettingsInput, CodexSettingsSnapshot, ProjectDocTagOption, ProjectFileExclusionsConfig } from '../../shared/types'
import type { AppState } from './appStore.types'

const RUNTIME_MODE_SWITCH_COOLDOWN_MS = 1200

export type SettingsActionsSlice = Pick<
  AppState,
  | 'setTheme'
  | 'setLocale'
  | 'setLaunchOnLogin'
  | 'setLaunchOnLoginDisplayMode'
  | 'setCloseWindowBehavior'
  | 'setCodeFileExclusions'
  | 'setCodeTreeAutoLoadFileLimit'
  | 'setGitChangedFilesLimit'
  | 'setFilePreviewLimits'
  | 'setCacheLocation'
  | 'setAiEnvironmentConfig'
  | 'setRuntimeLauncherScript'
  | 'setRuntimeKeepAliveOnQuit'
  | 'setSystemToolPath'
  | 'setAiCommitConfig'
  | 'setAiProviderPresets'
  | 'setAiRuntimeProfiles'
  | 'loadCodexSettings'
  | 'saveCodexSettings'
  | 'saveCodexGatewayBinding'
  | 'setAgentLogConfig'
  | 'setAgentHookConfig'
  | 'setShortcutPreferences'
  | 'setClaudeRuntimeProfiles'
  | 'setDocLinkTags'
  | 'setStartupDefaultFilter'
  | 'setGestureHistoryStepDistance'
  | 'setComponentGapDistance'
  | 'setHomeRecentRailCount'
  | 'setAgentRuntimeAcpConcurrency'
  | 'setAgentRuntimeAcpEnabled'
  | 'setAgentRuntimeAcpAgents'
  | 'setSearchQuery'
  | 'setHomeClassifierFilter'
  | 'resetHomeToStartupDefault'
  | 'markHomeDefaultFilterApplied'
>

export const createSettingsActionsSlice: StateCreator<AppState, [], [], SettingsActionsSlice> = (set, get) => ({
  setTheme: async (theme) => {
    const updated = await window.electronAPI.setConfig({ theme })
    set((state) => ({
      config: {
        ...state.config,
        theme: updated.theme,
      },
    }))
  },

  setLocale: async (locale) => {
    const updated = await window.electronAPI.setConfig({ locale })
    set((state) => ({
      config: {
        ...state.config,
        locale: updated.locale,
      },
    }))
  },

  setLaunchOnLogin: async (enabled) => {
    const updated = await window.electronAPI.setConfig({ launchOnLogin: enabled })
    set((state) => ({
      config: {
        ...state.config,
        launchOnLogin: updated.launchOnLogin ?? false,
      },
    }))
  },

  setLaunchOnLoginDisplayMode: async (mode) => {
    const updated = await window.electronAPI.setConfig({ launchOnLoginDisplayMode: mode })
    set((state) => ({
      config: {
        ...state.config,
        launchOnLoginDisplayMode: updated.launchOnLoginDisplayMode ?? 'tray',
      },
    }))
  },

  setCloseWindowBehavior: async (behavior) => {
    const updated = await window.electronAPI.setConfig({ closeWindowBehavior: behavior })
    set((state) => ({
      config: {
        ...state.config,
        closeWindowBehavior: updated.closeWindowBehavior ?? 'quit',
      },
    }))
  },

  setCodeFileExclusions: async (codeFileExclusions: ProjectFileExclusionsConfig) => {
    const updated = await window.electronAPI.setConfig({ codeFileExclusions })
    set((state) => ({
      config: {
        ...state.config,
        codeFileExclusions: updated.codeFileExclusions,
      },
    }))
  },

  setCodeTreeAutoLoadFileLimit: async (limit) => {
    const updated = await window.electronAPI.setConfig({ codeTreeAutoLoadFileLimit: limit })
    set((state) => ({
      config: {
        ...state.config,
        codeTreeAutoLoadFileLimit: updated.codeTreeAutoLoadFileLimit,
      },
    }))
  },

  setGitChangedFilesLimit: async (limit) => {
    const updated = await window.electronAPI.setConfig({ gitChangedFilesLimit: limit })
    set((state) => ({
      config: {
        ...state.config,
        gitChangedFilesLimit: updated.gitChangedFilesLimit,
      },
    }))
  },

  setFilePreviewLimits: async (limits) => {
    const updated = await window.electronAPI.setConfig(limits)
    set((state) => ({
      config: {
        ...state.config,
        imagePreviewLimitMb: updated.imagePreviewLimitMb,
        pdfPreviewLimitMb: updated.pdfPreviewLimitMb,
        audioPreviewLimitMb: updated.audioPreviewLimitMb,
        videoPreviewLimitMb: updated.videoPreviewLimitMb,
        docxPreviewLimitMb: updated.docxPreviewLimitMb,
      },
    }))
  },

  setCacheLocation: async (cacheLocation) => {
    const updated = await window.electronAPI.setConfig({ cacheLocation })
    set((state) => ({
      config: {
        ...state.config,
        cacheLocation: updated.cacheLocation,
      },
    }))
  },

  setAiEnvironmentConfig: async (aiEnvironment) => {
    const previousMode = get().config.aiEnvironment?.mode
    const updated = await window.electronAPI.setConfig({ aiEnvironment })
    const capability = await window.electronAPI.getCapability()
    const nextMode = updated.aiEnvironment?.mode
    const modeChanged = previousMode !== nextMode
    set((state) => ({
      config: {
        ...state.config,
        aiEnvironment: updated.aiEnvironment,
      },
      capability,
      runtimeModeSwitchCooldownUntil: modeChanged ? Date.now() + RUNTIME_MODE_SWITCH_COOLDOWN_MS : state.runtimeModeSwitchCooldownUntil,
    }))
  },

  setRuntimeLauncherScript: async (scriptPath) => {
    const updated = await window.electronAPI.setConfig({ runtimeLauncherScript: scriptPath })
    set((state) => ({
      config: {
        ...state.config,
        runtimeLauncherScript: updated.runtimeLauncherScript,
      },
    }))
  },

  setRuntimeKeepAliveOnQuit: async (enabled) => {
    const updated = await window.electronAPI.setConfig({ runtimeKeepAliveOnQuit: enabled })
    set((state) => ({
      config: {
        ...state.config,
        runtimeKeepAliveOnQuit: updated.runtimeKeepAliveOnQuit ?? false,
      },
    }))
  },

  setSystemToolPath: async (id, path) => {
    const currentPaths = get().config.systemToolPaths ?? {}
    const nextPaths: Record<string, string> = { ...currentPaths }
    const normalized = typeof path === 'string' ? path.trim() : ''
    if (normalized) nextPaths[id] = normalized
    else delete nextPaths[id]
    const updated = await window.electronAPI.setConfig({ systemToolPaths: nextPaths })
    set((state) => ({
      config: {
        ...state.config,
        systemToolPaths: updated.systemToolPaths,
        windowsPwshPath: updated.windowsPwshPath,
      },
    }))
  },

  setAiCommitConfig: async (aiCommit) => {
    const updated = await window.electronAPI.setConfig({ aiCommit })
    set((state) => ({
      config: {
        ...state.config,
        aiCommit: updated.aiCommit,
      },
    }))
  },

  setAiProviderPresets: async (presets) => {
    const updated = await window.electronAPI.setConfig({ aiProviderPresets: presets })
    set((state) => ({
      config: {
        ...state.config,
        aiProviderPresets: updated.aiProviderPresets,
      },
    }))
  },

  setAiRuntimeProfiles: async (profiles: AiRuntimeProfile[], activeProfileId: string) => {
    const updated = await window.electronAPI.setConfig({
      aiRuntimeProfiles: profiles,
      activeAiRuntimeProfileId: activeProfileId,
    })
    set((state) => ({
      config: {
        ...state.config,
        aiRuntimeProfiles: updated.aiRuntimeProfiles,
        activeAiRuntimeProfileId: updated.activeAiRuntimeProfileId,
      },
    }))
  },

  loadCodexSettings: async (): Promise<CodexSettingsSnapshot> => {
    const snapshot = await window.electronAPI.getCodexSettings()
    const scopeKey = getCodexScopeCacheKey(snapshot.scope)
    const currentConfig = window.electronAPI.getConfig ? await window.electronAPI.getConfig() : undefined
    const updated = await window.electronAPI.setConfig({
      codexProviderApiKeys: {
        ...(currentConfig?.codexProviderApiKeys ?? {}),
        [scopeKey]: snapshot.providerApiKeys,
      },
      codexSettingsSnapshots: {
        ...(currentConfig?.codexSettingsSnapshots ?? {}),
        [scopeKey]: snapshot,
      },
    })
    set({
      config: updated,
    })
    return snapshot
  },

  saveCodexSettings: async (payload: CodexSettingsInput): Promise<CodexSettingsSnapshot> => {
    const { snapshot, appConfig } = await window.electronAPI.setCodexSettings(payload)
    set({
      config: appConfig,
    })
    return snapshot
  },

  saveCodexGatewayBinding: async (payload: CodexGatewayBindingSaveInput): Promise<CodexGatewayBindingResult> => {
    const result = await window.electronAPI.saveCodexGatewayBinding(payload)
    set({
      config: result.appConfig,
    })
    return result
  },

  setAgentLogConfig: async (agentLogs) => {
    const updated = await window.electronAPI.setConfig({ agentLogs })
    set((state) => ({
      config: {
        ...state.config,
        agentLogs: updated.agentLogs,
      },
    }))
  },

  setAgentHookConfig: async (agentHooks) => {
    const updated = await window.electronAPI.setConfig({ agentHooks })
    set((state) => ({
      config: {
        ...state.config,
        agentHooks: updated.agentHooks,
      },
    }))
  },

  setShortcutPreferences: async (shortcutPreferences) => {
    const updated = await window.electronAPI.setConfig({ shortcutPreferences })
    set((state) => ({
      config: {
        ...state.config,
        shortcutPreferences: updated.shortcutPreferences,
      },
    }))
  },

  setClaudeRuntimeProfiles: async (profiles: ClaudeRuntimeProfile[], activeProfileId: string) => {
    const updated = await window.electronAPI.setConfig({
      claudeRuntimeProfiles: profiles,
      activeClaudeRuntimeProfileId: activeProfileId,
    })
    set((state) => ({
      config: {
        ...state.config,
        claudeRuntimeProfiles: updated.claudeRuntimeProfiles,
        activeClaudeRuntimeProfileId: updated.activeClaudeRuntimeProfileId,
      },
    }))
  },

  setDocLinkTags: async (tags: ProjectDocTagOption[]) => {
    const normalized = tags
      .filter((item) => item.value.trim() && item.label.trim())
      .map((item, index) => ({
        value: item.value.trim(),
        label: item.label.trim(),
        sortOrder: index,
      }))
    const updated = await window.electronAPI.setConfig({ docLinkTags: normalized })
    set((state) => ({
      config: {
        ...state.config,
        docLinkTags: updated.docLinkTags,
      },
    }))
  },

  setStartupDefaultFilter: async (filter) => {
    const updated = await window.electronAPI.setConfig({ startupDefaultFilter: filter })
    set((state) => ({
      config: {
        ...state.config,
        startupDefaultFilter: updated.startupDefaultFilter,
      },
    }))
  },

  setGestureHistoryStepDistance: async (distance) => {
    const updated = await window.electronAPI.setConfig({ gestureHistoryStepDistance: distance })
    set((state) => ({
      config: {
        ...state.config,
        gestureHistoryStepDistance: updated.gestureHistoryStepDistance,
      },
    }))
  },

  setComponentGapDistance: async (distance) => {
    const updated = await window.electronAPI.setConfig({ componentGapDistance: distance })
    set((state) => ({
      config: {
        ...state.config,
        componentGapDistance: updated.componentGapDistance,
      },
    }))
  },

  setHomeRecentRailCount: async (count) => {
    const updated = await window.electronAPI.setConfig({ homeRecentRailCount: count })
    set((state) => ({
      config: {
        ...state.config,
        homeRecentRailCount: updated.homeRecentRailCount,
      },
    }))
  },

  /** ACP 每连接并发会话数：主进程派发前实时读取，改完立即对后续轮次生效。 */
  setAgentRuntimeAcpConcurrency: async (count) => {
    const updated = await window.electronAPI.setConfig({ agentRuntime: { acpConcurrency: count } })
    set((state) => ({
      config: {
        ...state.config,
        agentRuntime: updated.agentRuntime,
      },
    }))
  },

  /** ACP 总开关：主进程实时读取；关闭时释放现有连接并禁止新建/发送。 */
  setAgentRuntimeAcpEnabled: async (enabled) => {
    const updated = await window.electronAPI.setConfig({ agentRuntime: { acpEnabled: enabled } })
    set((state) => ({
      config: {
        ...state.config,
        agentRuntime: updated.agentRuntime,
      },
    }))
  },

  /** 自定义 ACP Agent：写入 agent_servers.json，保存后重新探测，列表/对话页无需重启即可看到新 Agent。 */
  setAgentRuntimeAcpAgents: async (agents) => {
    const snapshot = await window.electronAPI.saveAgentRuntimeCustomAgents(agents)
    set({ agentRuntimeCustomAgents: snapshot.agents, agentRuntimeCustomAgentsPath: snapshot.path })
    await get()
      .loadAgentRuntimeAgents(true)
      .catch(() => undefined)
  },

  setSearchQuery: (query) => {
    set({ searchQuery: query })
  },

  setHomeClassifierFilter: (filter) => {
    set({ homeClassifierFilter: filter })
  },

  markHomeDefaultFilterApplied: () => {
    set({ homeDefaultFilterApplied: true })
  },

  resetHomeToStartupDefault: () => {
    const { config, folders, tags } = get()
    const defaultFilter = config.startupDefaultFilter
    const stale = (defaultFilter?.type === 'folder' && !folders.some((folder) => folder.id === defaultFilter.folderId)) || (defaultFilter?.type === 'tag' && !tags.some((tag) => tag.id === defaultFilter.tagId))
    set({ searchQuery: '', homeClassifierFilter: stale ? { type: 'all' } : (defaultFilter ?? { type: 'all' }) })
  },
})
