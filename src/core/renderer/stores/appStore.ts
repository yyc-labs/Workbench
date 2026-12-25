import { createWithEqualityFn } from 'zustand/traditional'
import { defaultAiRuntimeProfileIdForCli, defaultAiRuntimeProfiles } from '../../shared/aiRuntimeProfiles'
import { PROJECT_DOC_LINK_DEFAULT_TAG_OPTIONS } from '../../shared/projectDocLinks'
import { createAgentDemoSlice } from './appStore.agentDemoSlice'
import { createAgentRuntimeSlice } from './appStore.agentRuntimeSlice'
import { createAgentSendQueueSlice } from './appStore.agentSendQueueSlice'
import { createApprovalSlice } from './appStore.approvalSlice'
import { createAttentionSlice } from './appStore.attentionSlice'
import { createBrowserAiActionsSlice } from './appStore.browserAiSlice'
import { createBrowserPanelSlice } from './appStore.browserPanelSlice'
import { createCodeSnapshotActionsSlice } from './appStore.codeSnapshotSlice'
import { createDocLinkLibraryActionsSlice } from './appStore.docLinkLibrarySlice'
import { createFilePreviewActionsSlice } from './appStore.filePreviewSlice'
import { bindWorkspaceHydrationSource, initialThemeMode, loadPersistedProcessUrls } from './appStore.helpers'
import { createInitActionsSlice } from './appStore.initSlice'
import { createLocalAgentConfigSlice } from './appStore.localAgentConfigSlice'
import { createNavigationSlice } from './appStore.navigationSlice'
import { createProcessActionsSlice } from './appStore.processSlice'
import { createQuickActionsSlice } from './appStore.quickActionsSlice'
import { createRequirementActionsSlice } from './appStore.requirementSlice'
import { createRunTaskActionsSlice } from './appStore.runTasksSlice'
import { createRuntimeActionsSlice } from './appStore.runtimeSlice'
import { createSettingsActionsSlice } from './appStore.settingsSlice'
import { createShellPoolSlice } from './appStore.shellPoolSlice'
import { createSkillActionsSlice } from './appStore.skillSlice'
import { createTerminalCollectionSlice } from './appStore.terminalCollectionSlice'
import { createTranscriptActionsSlice } from './appStore.transcriptSlice'
import type { AppState } from './appStore.types'
import { createWorkspaceActionsSlice } from './appStore.workspaceSlice'

export const useAppStore = createWithEqualityFn<AppState>()((...args) => ({
  isAppReady: false,
  workspaceHydrated: false,
  projects: [],
  folders: [],
  tags: [],
  processes: {},
  terminalOutputs: {},
  processUrls: loadPersistedProcessUrls(),
  config: {
    projects: [],
    removedProjects: [],
    theme: initialThemeMode,
    locale: 'system',
    launchOnLogin: false,
    launchOnLoginDisplayMode: 'tray',
    closeWindowBehavior: 'quit',
    cacheLocation: { mode: 'default' },
    codexProviderApiKeys: {},
    codexSettingsSnapshots: {},
    agentLogs: {
      enabled: true,
    },
    shortcutPreferences: {
      quickTranscriptCaptureOpenViewer: false,
      globalHomeShortcutBehavior: 'home',
    },
    docLinkTags: PROJECT_DOC_LINK_DEFAULT_TAG_OPTIONS.map((item) => ({ ...item })),
    aiRuntimeProfiles: defaultAiRuntimeProfiles(),
    activeAiRuntimeProfileId: defaultAiRuntimeProfileIdForCli('claude'),
  },
  searchQuery: '',
  homeClassifierFilter: { type: 'all' },
  homeDefaultFilterApplied: false,
  capability: null,
  tmuxSessions: [],
  sessions: {},
  runtimeEntries: {},
  runtimeModeSwitchCooldownUntil: 0,
  transcriptSummariesByProjectId: {},
  transcriptSessions: {},
  activeTranscriptIdByProjectId: {},
  transcriptModeBySessionId: {},
  activeTranscriptReferenceIdBySessionId: {},
  transcriptListStatusByProjectId: {},
  browserAi: null,
  browserAiProgress: null,
  browserAiSteps: [],
  browserAiTaskRecords: [],
  browserAiTaskRecord: null,
  skills: [],
  skillCategories: [],
  selectedSkill: null,
  skillsLoading: false,
  agentRuntimeAgents: [],
  agentRuntimeAgentsLoading: false,
  agentRuntimeCustomAgents: [],
  agentRuntimeCustomAgentsPath: '',
  agentRuntimeSessions: [],
  agentRuntimeSessionsLoaded: false,
  agentRuntimeSessionsLoading: false,
  agentRuntimeSessionsCursors: {},
  agentRuntimeActiveKey: null,
  agentRuntimeSnapshots: {},
  agentRuntimeSnapshotStatus: {},
  agentRuntimeNativeQueue: {},
  agentQueuePreviews: {},
  agentRuntimeLastSeq: {},
  agentRuntimeCompressProgress: null,
  agentRuntimeRetryByThread: {},
  agentRuntimeCommandSuggestions: {},
  agentRuntimeDebug: null,
  agentRuntimeDebugLoading: false,
  agentRuntimeConnections: [],
  agentRuntimeConnectionsLoading: false,
  agentRuntimeError: null,

  ...createInitActionsSlice(...args),
  ...createSettingsActionsSlice(...args),
  ...createWorkspaceActionsSlice(...args),
  ...createProcessActionsSlice(...args),
  ...createTerminalCollectionSlice(...args),
  ...createBrowserPanelSlice(...args),
  ...createShellPoolSlice(...args),
  ...createRunTaskActionsSlice(...args),
  ...createRuntimeActionsSlice(...args),
  ...createTranscriptActionsSlice(...args),
  ...createCodeSnapshotActionsSlice(...args),
  ...createRequirementActionsSlice(...args),
  ...createBrowserAiActionsSlice(...args),
  ...createLocalAgentConfigSlice(...args),
  ...createAgentSendQueueSlice(...args),
  ...createAgentRuntimeSlice(...args),
  ...createApprovalSlice(...args),
  ...createAttentionSlice(...args),
  ...createAgentDemoSlice(...args),
  ...createSkillActionsSlice(...args),
  ...createFilePreviewActionsSlice(...args),
  ...createDocLinkLibraryActionsSlice(...args),
  ...createQuickActionsSlice(...args),
  ...createNavigationSlice(...args),
}))

// 每次 store 重建（含热更新）都重新绑定：新 store 在 initApp/loadConfig 水合完成前拒绝工作区写盘。
bindWorkspaceHydrationSource(() => useAppStore.getState().workspaceHydrated)
