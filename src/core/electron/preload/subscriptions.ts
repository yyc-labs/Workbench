import { type IpcRendererEvent, ipcRenderer } from 'electron'
import type { ApprovalEvent } from '../../shared/approval/types'
import type { LocalAgentBrowserStatus } from '../../shared/browserAgent/types'
import type {
  BrowserPanelAgentActivityEvent,
  BrowserPanelAnnotationEvent,
  BrowserPanelCardDisplayState,
  BrowserPanelCardStateEvent,
  BrowserPanelDownloadEvent,
  BrowserPanelGuestGestureMessage,
  BrowserPanelGuestRect,
  BrowserPanelGuestShortcutMessage,
  BrowserPanelTabAddedEvent,
  BrowserPanelTabRemovedEvent,
  BrowserPanelViewState,
  BrowserPanelWebviewCommandEvent,
} from '../../shared/browserPanel/types'
import type { WindowFullscreenStateEvent, WindowStateEvent } from '../../shared/electronApi'
import type { LocalAgentOpenThreadRequest } from '../../shared/localAgent/types'
import type { RemoteGatewayEvent } from '../../shared/remoteGateway/types'
import type { RunTaskProgressEvent } from '../../shared/runTasks'
import type { ShellPoolEvent } from '../../shared/shellPool'
import type {
  AgentHookEnvelope,
  AiGatewayStatus,
  BrowserAiSnapshot,
  BrowserAiTaskProgressEvent,
  BrowserScreenshotProgress,
  BrowserScreenshotTargetsChanged,
  BrowserScreenshotViewerPayload,
  FilePreviewOpenRequest,
  ProcessPortInventory,
  ProjectFileExternalChangeEvent,
  ProjectTreeChangedEvent,
  RequirementFilesChangedEvent,
  TerminalInventoryEvent,
  TranscriptFilesChangedEvent,
  TranscriptImportedEvent,
} from '../../shared/types'
import { IPC } from '../main/ipc'

type AiCommitOutputData = { projectId: string; data: string }
type AiCommitStatusData = { projectId: string; status: 'running' | 'success' | 'error' }

function subscribeIpcEvent<T>(channel: string, cb: (data: T) => void) {
  const handler = (_event: IpcRendererEvent, data: T) => cb(data)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

function subscribeIpcSignal(channel: string, cb: () => void) {
  const handler = () => cb()
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

function createFanoutSubscription<T>(channel: string) {
  const subscribers = new Set<(data: T) => void>()
  const handler = (_event: IpcRendererEvent, data: T) => {
    for (const callback of subscribers) {
      callback(data)
    }
  }

  return (cb: (data: T) => void) => {
    subscribers.add(cb)
    if (subscribers.size === 1) {
      ipcRenderer.on(channel, handler)
    }
    return () => {
      subscribers.delete(cb)
      if (subscribers.size === 0) {
        ipcRenderer.removeListener(channel, handler)
      }
    }
  }
}

const subscribeAiCommitOutput = createFanoutSubscription<AiCommitOutputData>(IPC.AI_COMMIT_OUTPUT)
const subscribeAiCommitStatus = createFanoutSubscription<AiCommitStatusData>(IPC.AI_COMMIT_STATUS)
const subscribeAgentRuntimeEvent = createFanoutSubscription<import('../../shared/agentRuntime/runtimeApi').AgentRuntimeBroadcast>(IPC.AGENT_RUNTIME_EVENT)

// 进程端口扫描是低频后台任务：只有 renderer 订阅时才通知主进程开始/停止扫描。
let processPortsWatchers = 0
function subscribeProcessPorts(cb: (data: ProcessPortInventory) => void) {
  const handler = (_event: IpcRendererEvent, data: ProcessPortInventory) => cb(data)
  ipcRenderer.on(IPC.PROCESS_PORTS_CHANGED, handler)
  processPortsWatchers += 1
  if (processPortsWatchers === 1) ipcRenderer.send(IPC.PROCESS_PORTS_WATCH, true)
  let active = true
  return () => {
    if (!active) return
    active = false
    ipcRenderer.removeListener(IPC.PROCESS_PORTS_CHANGED, handler)
    processPortsWatchers -= 1
    if (processPortsWatchers === 0) ipcRenderer.send(IPC.PROCESS_PORTS_WATCH, false)
  }
}

export function createSubscriptionApi() {
  return {
    onProcessOutput: (cb: (data: { projectId: string; data: string }) => void) => subscribeIpcEvent(IPC.PROCESS_OUTPUT, cb),

    onAgentHistoryChanged: (cb: (data: { projectId: string; bursts: number }) => void) => subscribeIpcEvent(IPC.AGENT_HISTORY_CHANGED, cb),

    onRunTaskProgress: (cb: (data: RunTaskProgressEvent) => void) => subscribeIpcEvent(IPC.RUN_TASK_PROGRESS, cb),

    onRunTaskConfigChanged: (cb: (projectPath: string) => void) => subscribeIpcEvent(IPC.RUN_TASK_CONFIG_CHANGED, cb),

    onProcessStatus: (cb: (data: { projectId: string; status: string }) => void) => subscribeIpcEvent(IPC.PROCESS_STATUS, cb),

    onProcessExit: (cb: (data: { projectId: string; code: number | null }) => void) => subscribeIpcEvent(IPC.PROCESS_EXIT, cb),

    onTerminalInventoryChanged: (cb: (data: TerminalInventoryEvent) => void) => subscribeIpcEvent(IPC.TERMINAL_INVENTORY_CHANGED, cb),

    onShellPoolEvent: (cb: (data: ShellPoolEvent) => void) => subscribeIpcEvent(IPC.SHELL_POOL_EVENT, cb),

    onRuntimeStateChanged: (cb: (data: { reason: string; projectId?: string; sessionName?: string }) => void) => subscribeIpcEvent(IPC.RUNTIME_STATE_CHANGED, cb),

    onAiCommitOutput: (cb: (data: AiCommitOutputData) => void) => subscribeAiCommitOutput(cb),

    onAiCommitStatus: (cb: (data: AiCommitStatusData) => void) => subscribeAiCommitStatus(cb),

    onAgentHookEvent: (cb: (data: AgentHookEnvelope) => void) => subscribeIpcEvent(IPC.AGENT_HOOK_EVENT, cb),

    onAgentRuntimeEvent: (cb: (data: import('../../shared/agentRuntime/runtimeApi').AgentRuntimeBroadcast) => void) => subscribeAgentRuntimeEvent(cb),

    /** agent_servers.json 被外部修改：Agent 列表需要重载。 */
    onAgentRuntimeAgentsChanged: (cb: () => void) => subscribeIpcSignal(IPC.AGENT_RUNTIME_AGENTS_CHANGED, cb),

    onBrowserAgentStatus: (cb: (data: LocalAgentBrowserStatus) => void) => subscribeIpcEvent(IPC.BROWSER_AGENT_STATUS, cb),

    onBrowserPanelState: (cb: (data: BrowserPanelViewState) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_STATE, cb),

    onBrowserPanelAgentActivity: (cb: (data: BrowserPanelAgentActivityEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_AGENT_ACTIVITY, cb),

    onBrowserPanelTabAdded: (cb: (data: BrowserPanelTabAddedEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_TAB_ADDED, cb),

    onBrowserPanelTabRemoved: (cb: (data: BrowserPanelTabRemovedEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_TAB_REMOVED, cb),

    onBrowserPanelDownload: (cb: (data: BrowserPanelDownloadEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_DOWNLOAD, cb),

    onBrowserPanelAnnotation: (cb: (data: BrowserPanelAnnotationEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_ANNOTATION, cb),

    onBrowserPanelGuestGesture: (cb: (data: { tabId: string; message: BrowserPanelGuestGestureMessage }) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_GUEST_GESTURE, cb),

    onBrowserPanelGuestShortcut: (cb: (data: { tabId: string; message: BrowserPanelGuestShortcutMessage }) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_GUEST_SHORTCUT, cb),

    onBrowserPanelWebviewCommand: (cb: (data: BrowserPanelWebviewCommandEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_WEBVIEW_COMMAND, cb),

    onBrowserPanelCardState: (cb: (data: BrowserPanelCardStateEvent) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_CARD_STATE, cb),

    onBrowserPanelCardBounds: (cb: (data: BrowserPanelGuestRect) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_CARD_BOUNDS, cb),

    onBrowserPanelCardDisplayState: (cb: (data: BrowserPanelCardDisplayState) => void) => subscribeIpcEvent(IPC.BROWSER_PANEL_CARD_DISPLAY_STATE, cb),

    onApprovalEvent: (cb: (data: ApprovalEvent) => void) => subscribeIpcEvent(IPC.APPROVAL_EVENT, cb),

    onRemoteGatewayEvent: (cb: (data: RemoteGatewayEvent) => void) => subscribeIpcEvent(IPC.REMOTE_GATEWAY_EVENT, cb),

    onApprovalOpenThread: (cb: (data: LocalAgentOpenThreadRequest) => void) => subscribeIpcEvent(IPC.APPROVAL_OPEN_THREAD_EVENT, cb),

    onTranscriptImported: (cb: (data: TranscriptImportedEvent) => void) => subscribeIpcEvent(IPC.TRANSCRIPT_IMPORTED, cb),

    onTranscriptFilesChanged: (cb: (data: TranscriptFilesChangedEvent) => void) => subscribeIpcEvent(IPC.TRANSCRIPT_FILES_CHANGED, cb),

    onRequirementFilesChanged: (cb: (data: RequirementFilesChangedEvent) => void) => subscribeIpcEvent(IPC.REQUIREMENT_FILES_CHANGED, cb),

    onProjectTreeChanged: (cb: (data: ProjectTreeChangedEvent) => void) => subscribeIpcEvent(IPC.PROJECT_FILE_TREE_CHANGED, cb),

    onProjectFileExternalChange: (cb: (data: ProjectFileExternalChangeEvent) => void) => subscribeIpcEvent(IPC.PROJECT_FILE_EXTERNAL_CHANGE, cb),

    onBrowserAiProgress: (cb: (data: BrowserAiTaskProgressEvent) => void) => subscribeIpcEvent(IPC.BROWSER_AI_PROGRESS, cb),

    onBrowserAiSnapshot: (cb: (data: BrowserAiSnapshot) => void) => subscribeIpcEvent(IPC.BROWSER_AI_SNAPSHOT_CHANGED, cb),

    onAiGatewayStatus: (cb: (data: AiGatewayStatus) => void) => subscribeIpcEvent(IPC.AI_GATEWAY_STATUS_CHANGED, cb),

    onAgentLogsChanged: (cb: () => void) => subscribeIpcSignal(IPC.AGENT_LOGS_CHANGED, cb),

    onProcessPortsChanged: (cb: (data: ProcessPortInventory) => void) => subscribeProcessPorts(cb),

    onBrowserScreenshotProgress: (cb: (data: BrowserScreenshotProgress) => void) => subscribeIpcEvent(IPC.BROWSER_SCREENSHOT_PROGRESS, cb),

    onBrowserScreenshotTargetsChanged: (cb: (data: BrowserScreenshotTargetsChanged) => void) => subscribeIpcEvent(IPC.BROWSER_SCREENSHOT_TARGETS_CHANGED, cb),

    onBrowserScreenshotViewerData: (cb: (data: BrowserScreenshotViewerPayload) => void) => subscribeIpcEvent(IPC.BROWSER_SCREENSHOT_VIEWER_DATA, cb),

    onWindowState: (cb: (data: WindowStateEvent) => void) => subscribeIpcEvent(IPC.WINDOW_STATE, cb),

    onWindowFullscreenState: (cb: (data: WindowFullscreenStateEvent) => void) => subscribeIpcEvent(IPC.WINDOW_FULLSCREEN_STATE, cb),

    onAppNavigate: (cb: (data: { path: string }) => void) => subscribeIpcEvent(IPC.APP_NAVIGATE, cb),

    onCodeFocusSearch: (cb: () => void) => subscribeIpcSignal(IPC.CODE_FOCUS_SEARCH, cb),

    onCodeToggleViewMode: (cb: () => void) => subscribeIpcSignal(IPC.CODE_TOGGLE_VIEW_MODE, cb),

    onGlobalHomeShortcut: (cb: () => void) => subscribeIpcSignal(IPC.GLOBAL_HOME_SHORTCUT, cb),

    onGlobalThemeShortcut: (cb: () => void) => subscribeIpcSignal(IPC.GLOBAL_THEME_SHORTCUT, cb),

    onFilePreviewOpenRequested: (cb: (data: FilePreviewOpenRequest) => void) => subscribeIpcEvent(IPC.FILE_PREVIEW_OPEN_REQUESTED, cb),
  }
}
