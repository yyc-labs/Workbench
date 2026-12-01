import type { ProjectPanePreloadHandle, ProjectPanePreloadOptions, ProjectPaneTab } from '../components/ProjectPaneTabs'
import { isProjectPane } from './projectPaneNavigation'

type HomePageModule = typeof import('../pages/Home')
type DetailPageModule = typeof import('../pages/Detail')
type TranscriptPageModule = typeof import('../pages/TranscriptPage')
type SettingsPageModule = typeof import('../pages/Settings')
type LearningCenterPageModule = typeof import('../pages/LearningCenterPage')
type MarkdownDocumentPageModule = typeof import('../pages/markdown-document/MarkdownDocumentPage')
type CodeWorkspacePanelModule = typeof import('../pages/code/CodeWorkspacePanel')
type DetailAiCommitPaneHostModule = typeof import('../pages/detail/DetailAiCommitPaneHost')
type SessionsPageModule = typeof import('../pages/sessions/SessionsPage')
type RequirementsPageModule = typeof import('../pages/RequirementsPage')
type AgentPageModule = typeof import('../pages/agent/AgentPage')
type GlobalAgentsPageModule = typeof import('../pages/agents/GlobalAgentsPage')
type MonacoPreloadModule = typeof import('./monacoPreload')

const NOOP_PRELOAD_HANDLE: ProjectPanePreloadHandle = { cancel() {} }
const PROJECT_PANE_INTENT_DELAY_MS = 220
const MONACO_PRELOAD_FALLBACK_DELAY_MS = 350
const MONACO_PRELOAD_IDLE_TIMEOUT_MS = 1500

let homePageModulePromise: Promise<HomePageModule> | null = null
let detailPageModulePromise: Promise<DetailPageModule> | null = null
let transcriptPageModulePromise: Promise<TranscriptPageModule> | null = null
let settingsPageModulePromise: Promise<SettingsPageModule> | null = null
let learningCenterPageModulePromise: Promise<LearningCenterPageModule> | null = null
let markdownDocumentPageModulePromise: Promise<MarkdownDocumentPageModule> | null = null
let sessionsPageModulePromise: Promise<SessionsPageModule> | null = null
let requirementsPageModulePromise: Promise<RequirementsPageModule> | null = null
let agentPageModulePromise: Promise<AgentPageModule> | null = null
let globalAgentsPageModulePromise: Promise<GlobalAgentsPageModule> | null = null
let codeWorkspacePanelModulePromise: Promise<CodeWorkspacePanelModule> | null = null
let detailAiCommitPaneHostModulePromise: Promise<DetailAiCommitPaneHostModule> | null = null
let monacoPreloadModulePromise: Promise<MonacoPreloadModule> | null = null
let monacoEditorPreloadScheduled = false
let projectPaneIntentPreloadHandle: ProjectPanePreloadHandle | null = null

export function loadHomePageModule(): Promise<HomePageModule> {
  homePageModulePromise ??= import('../pages/Home')
  return homePageModulePromise
}

export function loadDetailPageModule(): Promise<DetailPageModule> {
  detailPageModulePromise ??= import('../pages/Detail')
  return detailPageModulePromise
}

export function loadTranscriptPageModule(): Promise<TranscriptPageModule> {
  transcriptPageModulePromise ??= import('../pages/TranscriptPage')
  return transcriptPageModulePromise
}

export function loadSettingsPageModule(): Promise<SettingsPageModule> {
  settingsPageModulePromise ??= import('../pages/Settings')
  return settingsPageModulePromise
}

export function loadLearningCenterPageModule(): Promise<LearningCenterPageModule> {
  learningCenterPageModulePromise ??= import('../pages/LearningCenterPage')
  return learningCenterPageModulePromise
}

export function loadMarkdownDocumentPageModule(): Promise<MarkdownDocumentPageModule> {
  markdownDocumentPageModulePromise ??= import('../pages/markdown-document/MarkdownDocumentPage')
  return markdownDocumentPageModulePromise
}

export function loadSessionsPageModule(): Promise<SessionsPageModule> {
  sessionsPageModulePromise ??= import('../pages/sessions/SessionsPage')
  return sessionsPageModulePromise
}

export function loadRequirementsPageModule(): Promise<RequirementsPageModule> {
  requirementsPageModulePromise ??= import('../pages/RequirementsPage')
  return requirementsPageModulePromise
}

export function loadAgentPageModule(): Promise<AgentPageModule> {
  agentPageModulePromise ??= import('../pages/agent/AgentPage')
  return agentPageModulePromise
}

export function loadGlobalAgentsPageModule(): Promise<GlobalAgentsPageModule> {
  globalAgentsPageModulePromise ??= import('../pages/agents/GlobalAgentsPage')
  return globalAgentsPageModulePromise
}

export function loadCodeWorkspacePanelModule(): Promise<CodeWorkspacePanelModule> {
  codeWorkspacePanelModulePromise ??= import('../pages/code/CodeWorkspacePanel').then((module) => {
    // code 工作区是默认页：加载完成后趁空闲预热其余项目页路由模块，
    // 避免首次点击「转录 / 会话」时才现拉取大模块图（markdown 渲染管线等）。
    scheduleSecondaryProjectPageWarmup()
    return module
  })
  return codeWorkspacePanelModulePromise
}

let secondaryProjectPageWarmupScheduled = false
const SECONDARY_WARMUP_IDLE_TIMEOUT_MS = 3000
const SECONDARY_WARMUP_FALLBACK_DELAY_MS = 1500

function scheduleSecondaryProjectPageWarmup(): void {
  if (secondaryProjectPageWarmupScheduled) return
  secondaryProjectPageWarmupScheduled = true

  const run = () => {
    void loadTranscriptPageModule()
    void loadSessionsPageModule()
    void loadRequirementsPageModule()
    void loadAgentPageModule()
  }

  if (typeof window === 'undefined') {
    run()
    return
  }

  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
  }

  if (idleWindow.requestIdleCallback) {
    idleWindow.requestIdleCallback(run, { timeout: SECONDARY_WARMUP_IDLE_TIMEOUT_MS })
    return
  }

  window.setTimeout(run, SECONDARY_WARMUP_FALLBACK_DELAY_MS)
}

export function loadDetailAiCommitPaneHostModule(): Promise<DetailAiCommitPaneHostModule> {
  detailAiCommitPaneHostModulePromise ??= import('../pages/detail/DetailAiCommitPaneHost')
  return detailAiCommitPaneHostModulePromise
}

function preloadMonacoEditorModule(): void {
  monacoPreloadModulePromise ??= import('./monacoPreload')
  void monacoPreloadModulePromise.then((module) => module.preloadMonacoEditorModule())
}

function cancelProjectPaneIntentPreload(): void {
  projectPaneIntentPreloadHandle?.cancel()
  projectPaneIntentPreloadHandle = null
}

function scheduleProjectPaneIntentPreload(run: () => void): ProjectPanePreloadHandle {
  cancelProjectPaneIntentPreload()

  if (typeof window === 'undefined') {
    run()
    return NOOP_PRELOAD_HANDLE
  }

  let canceled = false
  const timerId = window.setTimeout(() => {
    if (canceled) return
    if (projectPaneIntentPreloadHandle === handle) {
      projectPaneIntentPreloadHandle = null
    }
    run()
  }, PROJECT_PANE_INTENT_DELAY_MS)

  const handle: ProjectPanePreloadHandle = {
    cancel() {
      if (canceled) return
      canceled = true
      window.clearTimeout(timerId)
      if (projectPaneIntentPreloadHandle === handle) {
        projectPaneIntentPreloadHandle = null
      }
    },
  }

  projectPaneIntentPreloadHandle = handle
  return handle
}

function scheduleMonacoEditorPreload(): void {
  if (monacoEditorPreloadScheduled) return
  monacoEditorPreloadScheduled = true

  const run = () => {
    monacoEditorPreloadScheduled = false
    preloadMonacoEditorModule()
  }

  if (typeof window === 'undefined') {
    run()
    return
  }

  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
  }

  if (idleWindow.requestIdleCallback) {
    idleWindow.requestIdleCallback(run, { timeout: MONACO_PRELOAD_IDLE_TIMEOUT_MS })
    return
  }

  window.setTimeout(run, MONACO_PRELOAD_FALLBACK_DELAY_MS)
}

function normalizeProjectPane(pane: string | undefined): ProjectPaneTab {
  if (pane === 'git') return 'aicommit'
  if (isProjectPane(pane)) return pane
  return 'code'
}

function preloadProjectPaneNow(activePane: ProjectPaneTab): void {
  if (activePane === 'transcript') {
    void loadTranscriptPageModule()
    return
  }

  if (activePane === 'sessions') {
    void loadSessionsPageModule()
    return
  }

  if (activePane === 'requirements') {
    void loadRequirementsPageModule()
    return
  }

  if (activePane === 'agent') {
    void loadAgentPageModule()
    return
  }

  void loadDetailPageModule()
  if (activePane === 'aicommit') {
    void loadDetailAiCommitPaneHostModule()
    return
  }

  void loadCodeWorkspacePanelModule()
  scheduleMonacoEditorPreload()
}

export function preloadProjectPane(pane: string | undefined, options: ProjectPanePreloadOptions = {}): ProjectPanePreloadHandle {
  const activePane = normalizeProjectPane(pane)

  if (options.intent === 'intent') {
    return scheduleProjectPaneIntentPreload(() => preloadProjectPaneNow(activePane))
  }

  cancelProjectPaneIntentPreload()
  preloadProjectPaneNow(activePane)
  return NOOP_PRELOAD_HANDLE
}
