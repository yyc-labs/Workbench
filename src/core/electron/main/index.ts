import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, nativeTheme, type Rectangle, screen } from 'electron'
import { APP_DISPLAY_NAME } from '../../shared/appName'
import { isPreviewableFilePath } from '../../shared/filePreviewRules'
import type { LocalAgentOpenThreadRequest } from '../../shared/localAgent/types'
import { projectIdFromPath } from '../../shared/rules'
import type { RunTaskProgressEvent } from '../../shared/runTasks'
import type { BrowserScreenshotViewerPayload, Capability, ProjectFileExternalChangeEvent, ProjectTreeChangedEvent, TranscriptCaptureInitialText, TranscriptFilesChangedEvent, TranscriptImportedEvent } from '../../shared/types'
import type { RequirementFilesChangedEvent } from '../../shared/types/requirement'
import { buildYworkbenchHelpDoc } from '../../shared/yworkbenchHelp'
import { flushAiCommitRegistry } from './ai-commit-registry'
import { registerAppLifecycle, runAppCleanupSteps, runAppStartupSteps } from './app-lifecycle'
import { createAppServices } from './app-services'
import { initializeBrowserProcessUserAgent } from './browser-panel/browser-user-agent'
import { applyAppCacheLocation } from './cache-location'
import { capabilityManager } from './capability-manager'
import { flushConfigPersistenceWithOutcome, loadConfig, updateConfig } from './config'
import { WORKSPACE_PERSISTENCE_FLUSH_TIMEOUT_MS } from './config/workspace-persistence'
import { DocLinkLibraryRepository } from './doc-link-library/docLinkLibraryRepository'
import { DocLinkLibrarySecretStore } from './doc-link-library/docLinkLibrarySecretStore'
import { DocLinkLibraryService } from './doc-link-library/docLinkLibraryService'
import { registerFileStreamHandler, registerFileStreamScheme } from './file-preview/file-stream-protocol'
import { ensureFileAssociations } from './file-preview/fileAssociationRepair'
import { FilePreviewOpenRequestStore, parseFilePreviewOpenRequest } from './file-preview/filePreviewOpenRequest'
import { FilePreviewRepository } from './file-preview/filePreviewRepository'
import { FilePreviewService } from './file-preview/filePreviewService'
import { IPC } from './ipc'
import { registerIpcHandlers } from './ipc/registerIpcHandlers'
import { isSilentAutostartLaunch, isWindowsAutostartLaunch, syncWindowsLaunchOnLogin } from './launchOnLogin'
import { resolveLocalAgentDataRoot } from './local-agent/data-root'
import { resolveMainLocale, translateMain } from './mainI18n'
import { MarkdownDocumentRepository } from './markdown-document/markdownDocumentRepository'
import { MarkdownDocumentService } from './markdown-document/markdownDocumentService'
import { registerYycWorkbenchHandler, registerYycWorkbenchScheme } from './project-file/project-file-protocol'
import { ProjectTreeWatcher } from './project-file/tree-watcher'
import { prewarmClipboardWorker } from './project-file-service'
import { createQuickActionLaunchRouter } from './quick-actions/quickActionLaunchRouter'
import { RequirementFilesWatcher } from './requirement/requirementFilesWatcher'
import { RunTaskService } from './run-tasks/run-task-service'
import { ProcessManager } from './runner'
import { openTerminalAtPath } from './shell/openers'
import { TranscriptFilesWatcher } from './transcript/transcriptFilesWatcher'
import { TranscriptCaptureController } from './transcript-capture-controller'
import { type AppTrayController, createAppTray } from './tray'
import { applyRendererV8HeapLimits } from './v8-heap-limits'
import { pasteTextToActiveWindow, prewarmActiveWindowPaste } from './window/activeWindowPaste'
import { stripDefaultToggleFullscreenMenuAccelerator } from './window/appMenu'
import { createBrowserCardWindowController } from './window/browserCardWindow'
import { APP_VIEW_WINDOW_TITLES, createAppViewWindow } from './window/createAppViewWindow'
import { createBrowserScreenshotViewerWindow } from './window/createBrowserScreenshotViewerWindow'
import { BROWSER_SCREENSHOT_DOCK_SIZE, BROWSER_SCREENSHOT_WINDOW_HEIGHT, BROWSER_SCREENSHOT_WINDOW_WIDTH, createBrowserScreenshotWindow } from './window/createBrowserScreenshotWindow'
import { createTranscriptCaptureWindow, TRANSCRIPT_CAPTURE_WINDOW_HEIGHT, TRANSCRIPT_CAPTURE_WINDOW_WIDTH } from './window/createTranscriptCaptureWindow'
import { applyNativeThemeSource, applyWindowBackground, createWindow } from './window/createWindow'
import { registerGlobalShortcuts, unregisterGlobalShortcuts } from './window/globalShortcuts'
import { ensureWindowsNotificationShortcut, resolveWindowsAppUserModelId } from './window/notificationIdentity'
import { captureTranscriptCaptureInitialText, readTranscriptCaptureClipboardText } from './window/transcriptCaptureSelection'
import { registerWebContentsSecurityPolicy } from './window/webContentsSecurity'
import { ensureWindowVisible } from './window/windowFocus'
import { installWslWakeTrace } from './wsl-wake-trace'

// 临时诊断：WB_WSL_TRACE=1 时给 spawn/fs 装「谁唤醒了 WSL」探针，需在业务模块初始化前生效。
installWslWakeTrace()

let mainWindow: BrowserWindow | null = null
let transcriptCaptureWindow: BrowserWindow | null = null
let browserScreenshotWindow: BrowserWindow | null = null
let browserScreenshotWindowPromise: Promise<void> | null = null
let browserScreenshotViewerWindow: BrowserWindow | null = null
const appViewWindows = new Map<string, BrowserWindow>()
let latestBrowserScreenshotViewerPayload: BrowserScreenshotViewerPayload | null = null
let browserScreenshotWindowCollapsed = false
let browserScreenshotWindowExpandedBounds: Rectangle | null = null
let browserScreenshotWindowAdjusting = false
let browserScreenshotDockTimer: ReturnType<typeof setTimeout> | null = null
const transcriptCaptureController = new TranscriptCaptureController()
let processManager: ProcessManager | null = null
let bootCapability: Capability | null = null
let trayController: AppTrayController | null = null
// Ctrl+Shift+L 全局粘贴 yworkbench 使用文档（--help 正文）：去抖与互斥，避免按住重复触发。
const YWORKBENCH_HELP_PASTE_DEBOUNCE_MS = 800
let lastYworkbenchHelpPasteAt = 0
let yworkbenchHelpPasteInFlight = false
const shouldStartHiddenToTray = isSilentAutostartLaunch(process.argv)
const shouldUseTrayLifecycle = process.platform === 'win32'
const gotSingleInstanceLock = app.requestSingleInstanceLock()
// 冷启动双击文件的系统打开统一交给全局文件预览页消费（Markdown 预览已并入文件预览）。
const filePreviewOpenRequestStore = new FilePreviewOpenRequestStore()
filePreviewOpenRequestStore.setFromArgv(process.argv)
// 快捷操作启动路由：模块顶层即捕获冷启动 argv（窗口/服务尚不存在），
// 热启动（second-instance）与冷启动共用同一入口；服务就绪后 markReady 统一分发。
const quickActionLaunchRouter = createQuickActionLaunchRouter({
  execute: (id) => quickActionService.execute({ id }),
  logWarn: (message) => console.warn(message),
})
quickActionLaunchRouter.handleArgv(process.argv)

if (!gotSingleInstanceLock) {
  app.quit()
}

registerYycWorkbenchScheme()
// 媒体预览的 `yyc-file://` 流式协议（同样必须在任何窗口创建前注册 scheme）。
registerFileStreamScheme()
// renderer 侧 V8 上限：必须在第一个 BrowserWindow 创建前生效。
applyRendererV8HeapLimits()
// Must be registered before any window/webview exists so every WebContents
// gets the popup policy (window.open → system browser, never a new window).
registerWebContentsSecurityPolicy()

// 内置 Agent 浏览器经应用自身的 loopback CDP 接管 WebContentsView。
// 只在开关开启时开端口；port=0 让 Chromium 自选空闲端口，真实端口从 DevToolsActivePort 读回。
const browserCdpEnabled = loadConfig().localAgent?.browser?.enabled !== false
if (browserCdpEnabled) {
  app.commandLine.appendSwitch('remote-debugging-port', '0')
  // 开启 CDP 端口会让 navigator.webdriver 变成 true，Cloudflare / Turnstile 据此判定为
  // 自动化浏览器并陷入全屏验证循环（典型如访问 ChatGPT）。只在 Blink 层关掉
  // AutomationControlled 信号，不影响 CDP 接管与 Playwright 的 evaluate / click。
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
}
// 对齐 Orca 的 Native 默认身份：在 app ready 前只剥掉 App token、保留 Electron token。
// 伪装成纯 Chrome 会让带 CDP 的内嵌浏览器被 BOSS 直聘判为自动化并踢回城市首页；
// Cloudflare / Google 登录也都接受 Electron 原生身份。
initializeBrowserProcessUserAgent()

let resolvedDevToolsPort: number | null = null
async function resolveRemoteDebuggingPort(): Promise<number | null> {
  if (!browserCdpEnabled) return null
  if (resolvedDevToolsPort) return resolvedDevToolsPort
  const file = path.join(app.getPath('userData'), 'DevToolsActivePort')
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const text = await readFile(file, 'utf8')
      const port = Number(text.split(/\r?\n/)[0])
      if (Number.isFinite(port) && port > 0) {
        resolvedDevToolsPort = port
        return port
      }
    } catch {
      // 文件尚未写出：稍后重试。
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return null
}

const services = createAppServices({
  getCapability: () => bootCapability,
  setCapability: (capability) => {
    bootCapability = capability
  },
  getProcessManager: () => processManager,
  getMainWindow: () => mainWindow,
  getBrowserScreenshotWindow: () => browserScreenshotWindow,
  openBrowserScreenshotViewer,
  openBrowserScreenshotWindow: async () => {
    await showBrowserScreenshotWindow()
    return true
  },
  getRunTaskService: () => runTaskService,
  navigateMainWindow,
  openApprovalTarget: routeApprovalTarget,
  ensureWindowVisible: () => {
    ensureWindowVisible(mainWindow)
  },
  loadConfig,
  updateConfig,
  getUserDataPath: () => app.getPath('userData'),
  getRemoteDebuggingPort: resolveRemoteDebuggingPort,
  getLocalAgentDataRoot: () => resolveLocalAgentDataRoot(os.homedir()),
  getLocale: () => resolveMainLocale(loadConfig().locale, app.getLocale()),
  resolveLocale: (locale) => resolveMainLocale(locale, app.getLocale()),
  emitRuntimeStateChanged,
  emitTranscriptImported,
  // 远程文件浏览需要驱动同一份 watcher；用闭包避开 TDZ（watcher 在本调用之后才创建）。
  projectTreeWatcher: {
    watch: (projectPath, source) => projectTreeWatcher.watch(projectPath, source),
    unwatch: (projectPath, source) => projectTreeWatcher.unwatch(projectPath, source),
    trackFiles: (projectPath, relativePaths) => projectTreeWatcher.trackFiles(projectPath, relativePaths),
    untrackFiles: (projectPath, relativePaths) => projectTreeWatcher.untrackFiles(projectPath, relativePaths),
  },
})
const markdownDocumentService = new MarkdownDocumentService(new MarkdownDocumentRepository(app.getPath('userData')), () => mainWindow)
const filePreviewService = new FilePreviewService(new FilePreviewRepository(app.getPath('userData')), () => mainWindow)
const docLinkLibraryService = new DocLinkLibraryService(new DocLinkLibraryRepository(app.getPath('userData')), new DocLinkLibrarySecretStore())
const {
  gitService,
  runtimeService,
  processPortService,
  aiCommitService,
  aiConnectionService,
  approvalService,
  browserPanelService,
  browserRuntimeHost,
  browserRuntimeShutdown,
  shellPool,
  localAgentService,
  agentRuntimeService,
  customAcpAgentsStore,
  browserAgentService,
  transcriptService,
  codeSnapshotService,
  transcriptShareService,
  learningService,
  skillService,
  browserAiService,
  browserScreenshotAiService,
  browserScreenshotService,
  previewPageCaptureService,
  aiGatewayService,
  remoteGatewayService,
  agentHookGateway,
  agentLogService,
  quickActionService,
  quickActionScheduler,
  calendarService,
  calendarUpdater,
  agentHistoryService,
  agentHistoryWatch,
  agentHistoryFulltext,
  agentHistoryResume,
  agentHistoryDispatch,
  agentHistoryHandoff,
  agentHistoryProviders,
  requirementService,
} = services

const runTaskService = new RunTaskService({
  getProcessManager: () => processManager,
  emitRunTaskProgress,
  emitRunTaskConfigChanged,
  startInTerminal: (cwd, command) => openTerminalAtPath(cwd, bootCapability?.wslDistro || 'Ubuntu', command),
})

// 顶层浏览器卡片窗：固定快捷键唤起，与应用内 Ctrl+B 共用同一批浏览器视图（host = 'card'）。
const browserCardWindowController = createBrowserCardWindowController({
  getTheme: () => {
    const config = loadConfig()
    return { theme: config.theme, shouldUseDarkColors: nativeTheme.shouldUseDarkColors }
  },
  broadcast: (channel, payload) => {
    for (const view of BrowserWindow.getAllWindows()) {
      if (!view.isDestroyed()) view.webContents.send(channel, payload)
    }
  },
  isQuitting: () => isQuitting,
  onWindowHidden: (win) => browserPanelService.hideForWindow(win),
  onWindowClosed: (win) => browserPanelService.handleWindowDestroyed(win),
  onContentFocus: (win) => browserPanelService.focusVisibleView(win),
})

// .yworkbench/transcripts/*.md 落盘即重扫（项目文件是转录的权威来源），变化后推事件让列表刷新。
const transcriptFilesWatcher = new TranscriptFilesWatcher((projectPath) => {
  void transcriptService
    .rescanProjectTranscriptFiles(projectPath)
    .then((summary) => {
      if (summary?.changed) emitTranscriptFilesChanged({ projectId: summary.projectId, projectPath: summary.projectPath })
    })
    .catch(() => {
      /* best-effort: the next rescan/reload catches up */
    })
})

// 需求池以 .yworkbench/requirements/*.md 为唯一真相：外部或 agent 改文件后只推刷新事件。
const requirementFilesWatcher = new RequirementFilesWatcher((projectPath) => {
  emitRequirementFilesChanged({ projectId: projectIdFromPath(projectPath) })
})

// code 文件树轻量监听：renderer 打开项目页时挂 watch，结构变更（增删/重命名）防抖后推事件，
// 由 renderer 对受影响目录做增量刷新；监听失败静默降级为现有 TTL 刷新。
// 第二个回调：renderer 声明聚焦文件后，该文件被外部改动时防抖推事件，替代 mtime 轮询。
const projectTreeWatcher = new ProjectTreeWatcher(
  (event) => {
    emitProjectTreeChanged(event)
    // 同一扇出点再接一路：手机订阅了该项目时，网关按订阅命中裁剪后合并下发。
    remoteGatewayService.handleProjectTreeChanged(event)
  },
  (event) => {
    emitProjectFileExternalChange(event)
    remoteGatewayService.handleProjectFileExternalChange(event)
  },
)

function createMainWindow(): void {
  const config = loadConfig()
  // 先对齐原生主题源：webview 访客的 prefers-color-scheme 只由它决定。
  applyNativeThemeSource(config.theme)

  mainWindow = createWindow({
    theme: config.theme,
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    showOnReady: !(shouldUseTrayLifecycle && shouldStartHiddenToTray),
    restoreMaximized: config.mainWindowMaximized === true,
    onToggleViewMode: () => {
      mainWindow?.webContents.send(IPC.CODE_TOGGLE_VIEW_MODE)
    },
    onFocusSearch: () => {
      mainWindow?.webContents.send(IPC.CODE_FOCUS_SEARCH)
    },
    onWindowStateChange: (isMaximized) => {
      mainWindow?.webContents.send(IPC.WINDOW_STATE, { isMaximized })
      // 主窗口最大化状态不再只活在本次会话：落盘到配置，重启后复用。
      if (loadConfig().mainWindowMaximized !== isMaximized) {
        void updateConfig({ mainWindowMaximized: isMaximized }).catch(() => undefined)
      }
    },
    onClosed: () => {
      const window = mainWindow
      processManager?.setOutputWindow(null)
      mainWindow = null
      // 视图是窗口 contentView 的子原生视图：窗口销毁时一起回收，标签记录留待下次重建。
      if (window) browserPanelService.handleWindowDestroyed(window)
      // 主窗口销毁后卡片窗不再有可回归的宿主：一并收起（隐藏卡片会让 window-all-closed 永远不触发）。
      browserCardWindowController.destroy()
      if (shouldUseTrayLifecycle && !isQuitting && loadConfig().closeWindowBehavior === 'quit') {
        app.quit()
      }
      // 非 Windows（无托盘生命周期）关闭主窗口即退出：屏幕外宿主窗口会让 window-all-closed 永远不触发。
      if (!shouldUseTrayLifecycle && !isQuitting && process.platform !== 'darwin') {
        app.quit()
      }
    },
  })

  processManager?.setOutputWindow(mainWindow)

  // 隐藏/被遮挡时让 Chromium 真正节流 renderer 的定时器与合成（默认值，显式声明避免后续改动踩回去）。
  mainWindow.webContents.setBackgroundThrottling(true)

  // Agent 视图的家是独立运行宿主：主窗口最小化/收起/关闭前先 park 回去，避免随窗口销毁或零视口。
  mainWindow.on('minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) browserPanelService.handleWindowClosing(mainWindow)
  })
  mainWindow.on('hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) browserPanelService.handleWindowClosing(mainWindow)
  })
  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) browserPanelService.handleWindowClosing(mainWindow)
  })
  mainWindow.on('show', () => {
    browserRuntimeHost.recover()
  })

  // 审批/提问触发的任务栏闪烁在窗口获得焦点后停止（Windows 一般会自动停，这里显式兜底）。
  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(false)
  })

  if (shouldUseTrayLifecycle) {
    mainWindow.on('close', (event) => {
      if (isQuitting) return
      if (loadConfig().closeWindowBehavior !== 'tray') return
      if (!trayController?.ensure()) return
      event.preventDefault()
      mainWindow?.hide()
    })

    mainWindow.on('show', () => {
      trayController?.ensure()
    })

    mainWindow.on('hide', () => {
      trayController?.ensure()
      disposeAuxiliaryWindowsOnHide()
    })
  }
}

/**
 * 主窗口隐藏到托盘 = 用户离开应用。此时把「只为当下这一次查看」而开的窗口销毁掉：
 * 预览页（monaco/mermaid/pdfjs）与截图窗的 renderer 是全应用最重的那一堆，
 * 留着隐藏等于常驻几百 MB；重新需要时再冷启动一次即可（只多一帧首屏）。
 */
function disposeAuxiliaryWindowsOnHide(): void {
  const previewWindow = appViewWindows.get('/preview')
  if (previewWindow) {
    appViewWindows.delete('/preview')
    if (!previewWindow.isDestroyed()) previewWindow.destroy()
  }
  if (browserScreenshotViewerWindow && !browserScreenshotViewerWindow.isDestroyed()) browserScreenshotViewerWindow.destroy()
  if (browserScreenshotWindow && !browserScreenshotWindow.isDestroyed()) browserScreenshotWindow.destroy()
  if (transcriptCaptureWindow && !transcriptCaptureWindow.isDestroyed()) transcriptCaptureWindow.destroy()
}

function positionTranscriptCaptureWindow(window: BrowserWindow): void {
  const cursorPoint = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursorPoint)
  const x = Math.round(display.workArea.x + (display.workArea.width - TRANSCRIPT_CAPTURE_WINDOW_WIDTH) / 2)
  const y = Math.round(display.workArea.y + (display.workArea.height - TRANSCRIPT_CAPTURE_WINDOW_HEIGHT) / 2)
  window.webContents.setZoomFactor(1)
  window.setBounds({
    x,
    y,
    width: TRANSCRIPT_CAPTURE_WINDOW_WIDTH,
    height: TRANSCRIPT_CAPTURE_WINDOW_HEIGHT,
  })
}

function revealTranscriptCaptureWindow(window: BrowserWindow, focus: boolean): void {
  positionTranscriptCaptureWindow(window)
  if (focus) {
    window.show()
    window.focus()
    transcriptCaptureController.consumeFocusRequest()
    return
  }
  window.showInactive()
}

function requestTranscriptCaptureWindowFocus(): void {
  if (!transcriptCaptureWindow || transcriptCaptureWindow.isDestroyed()) return
  transcriptCaptureController.requestFocus()
  if (!transcriptCaptureWindow.isVisible()) return
  revealTranscriptCaptureWindow(transcriptCaptureWindow, true)
}

function showTranscriptCaptureWindow(options: { focus?: boolean } = {}): void {
  const shouldFocus = options.focus !== false
  if (shouldFocus) {
    transcriptCaptureController.requestFocus()
  }

  if (transcriptCaptureWindow && !transcriptCaptureWindow.isDestroyed()) {
    revealTranscriptCaptureWindow(transcriptCaptureWindow, shouldFocus)
    return
  }

  const config = loadConfig()
  transcriptCaptureWindow = createTranscriptCaptureWindow({
    theme: config.theme,
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
  })
  transcriptCaptureWindow.once('ready-to-show', () => {
    if (!transcriptCaptureWindow || transcriptCaptureWindow.isDestroyed()) return
    revealTranscriptCaptureWindow(transcriptCaptureWindow, shouldFocus || transcriptCaptureController.consumeFocusRequest())
  })
  transcriptCaptureWindow.on('blur', () => {
    transcriptCaptureWindow?.close()
  })
  transcriptCaptureWindow.on('closed', () => {
    transcriptCaptureWindow = null
    transcriptCaptureController.reset()
  })
}

/** 视图事件统一扇出：主窗口 + 全部存活独立窗口（终端独立窗口依赖这些事件维持面板数据）。 */
function sendToWorkbenchWindows(channel: string, payload?: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
  for (const viewWindow of appViewWindows.values()) {
    if (!viewWindow.isDestroyed() && !viewWindow.webContents.isDestroyed()) viewWindow.webContents.send(channel, payload)
  }
}

function emitRuntimeStateChanged(payload: { reason: string; projectId?: string; sessionName?: string }): void {
  sendToWorkbenchWindows(IPC.RUNTIME_STATE_CHANGED, payload)
}

function emitRunTaskProgress(event: RunTaskProgressEvent): void {
  sendToWorkbenchWindows(IPC.RUN_TASK_PROGRESS, event)
}

function emitRunTaskConfigChanged(projectPath: string): void {
  sendToWorkbenchWindows(IPC.RUN_TASK_CONFIG_CHANGED, projectPath)
}

function emitTranscriptImported(payload: TranscriptImportedEvent): void {
  if (!mainWindow && payload.openViewer) {
    createMainWindow()
  }
  if (!mainWindow) return

  if (payload.openViewer) {
    ensureWindowVisible(mainWindow)
  }

  const targetWindow = mainWindow
  const send = () => {
    targetWindow?.webContents.send(IPC.TRANSCRIPT_IMPORTED, payload)
  }
  if (targetWindow.webContents.isLoading()) {
    targetWindow.webContents.once('did-finish-load', send)
    return
  }
  send()
}

function emitTranscriptFilesChanged(payload: TranscriptFilesChangedEvent): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) return

  const send = () => {
    if (!window.isDestroyed()) window.webContents.send(IPC.TRANSCRIPT_FILES_CHANGED, payload)
  }
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', send)
    return
  }
  send()
}

function emitRequirementFilesChanged(payload: RequirementFilesChangedEvent): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) return

  const send = () => {
    if (!window.isDestroyed()) window.webContents.send(IPC.REQUIREMENT_FILES_CHANGED, payload)
  }
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', send)
    return
  }
  send()
}

function emitProjectTreeChanged(payload: ProjectTreeChangedEvent): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) return

  const send = () => {
    if (!window.isDestroyed()) window.webContents.send(IPC.PROJECT_FILE_TREE_CHANGED, payload)
  }
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', send)
    return
  }
  send()
}

function emitProjectFileExternalChange(payload: ProjectFileExternalChangeEvent): void {
  const window = mainWindow
  if (!window || window.isDestroyed()) return

  const send = () => {
    if (!window.isDestroyed()) window.webContents.send(IPC.PROJECT_FILE_EXTERNAL_CHANGE, payload)
  }
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', send)
    return
  }
  send()
}

function sendGlobalHomeShortcut(): void {
  if (!mainWindow) {
    createMainWindow()
  }

  const window = ensureWindowVisible(mainWindow)
  if (!window) return
  window.webContents.send(IPC.GLOBAL_HOME_SHORTCUT)
}

function sendGlobalThemeShortcut(): void {
  if (!mainWindow) {
    createMainWindow()
  }

  mainWindow?.webContents.send(IPC.GLOBAL_THEME_SHORTCUT)
}

function sendGlobalBrowserScreenshotShortcut(): void {
  void (async () => {
    try {
      const { context } = await browserScreenshotAiService.ensureBrowserConnection()
      const page = context.pages().at(-1)
      if (page && !page.isClosed()) await page.bringToFront().catch(() => undefined)
      await browserScreenshotService.listTargets()
      if (browserScreenshotWindow && !browserScreenshotWindow.isDestroyed()) browserScreenshotWindow.hide()
    } catch (error) {
      console.warn('[browser-screenshot] Failed to open the browser.', error)
      await showBrowserScreenshotWindow()
    }
  })()
}

// 把 yworkbench 使用文档（双语功能引导 + --help 命令清单）粘贴到当前聚焦窗口（Windows/macOS/Linux X11），agent 无需执行即可了解 Workbench CLI 能力。
function sendGlobalYworkbenchHelpShortcut(): void {
  const now = Date.now()
  if (now - lastYworkbenchHelpPasteAt < YWORKBENCH_HELP_PASTE_DEBOUNCE_MS || yworkbenchHelpPasteInFlight) {
    return
  }
  lastYworkbenchHelpPasteAt = now
  yworkbenchHelpPasteInFlight = true
  void (async () => {
    try {
      await pasteTextToActiveWindow(buildYworkbenchHelpDoc(resolveMainLocale(loadConfig().locale, app.getLocale())))
    } catch (error) {
      console.warn('[global-shortcut] yworkbench help paste failed.', error)
    } finally {
      yworkbenchHelpPasteInFlight = false
    }
  })()
}

function positionBrowserScreenshotWindow(window: BrowserWindow): void {
  const cursorPoint = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursorPoint)
  const x = Math.round(display.workArea.x + (display.workArea.width - BROWSER_SCREENSHOT_WINDOW_WIDTH) / 2)
  const y = Math.round(display.workArea.y + (display.workArea.height - BROWSER_SCREENSHOT_WINDOW_HEIGHT) / 2)
  window.setBounds({ x, y, width: BROWSER_SCREENSHOT_WINDOW_WIDTH, height: BROWSER_SCREENSHOT_WINDOW_HEIGHT })
}

function expandBrowserScreenshotWindow(): boolean {
  if (!browserScreenshotWindow || browserScreenshotWindow.isDestroyed()) return false
  if (!browserScreenshotWindowCollapsed) {
    browserScreenshotWindow.show()
    browserScreenshotWindow.focus()
    return true
  }

  const bounds = browserScreenshotWindowExpandedBounds
  browserScreenshotWindowAdjusting = true
  browserScreenshotWindow.setMinimumSize(BROWSER_SCREENSHOT_WINDOW_WIDTH, BROWSER_SCREENSHOT_WINDOW_HEIGHT)
  browserScreenshotWindow.setMaximumSize(BROWSER_SCREENSHOT_WINDOW_WIDTH, BROWSER_SCREENSHOT_WINDOW_HEIGHT)
  if (bounds) {
    const display = screen.getDisplayMatching(bounds)
    const workArea = display.workArea
    const x = bounds.x <= workArea.x + 12 ? workArea.x + 24 : workArea.x + workArea.width - bounds.width - 24
    browserScreenshotWindow.setBounds({ ...bounds, x })
  }
  browserScreenshotWindowCollapsed = false
  browserScreenshotWindowAdjusting = false
  browserScreenshotWindow.show()
  browserScreenshotWindow.focus()
  return true
}

function collapseBrowserScreenshotWindow(window: BrowserWindow): void {
  if (browserScreenshotWindowAdjusting || browserScreenshotWindowCollapsed || window.isDestroyed()) return
  const bounds = window.getBounds()
  const display = screen.getDisplayMatching(bounds)
  const workArea = display.workArea
  const nearLeft = bounds.x <= workArea.x + 12
  const nearRight = bounds.x + bounds.width >= workArea.x + workArea.width - 12
  if (!nearLeft && !nearRight) return

  browserScreenshotWindowExpandedBounds = bounds
  const x = nearLeft ? workArea.x : workArea.x + workArea.width - BROWSER_SCREENSHOT_DOCK_SIZE
  const y = Math.min(Math.max(bounds.y, workArea.y), workArea.y + workArea.height - BROWSER_SCREENSHOT_DOCK_SIZE)
  browserScreenshotWindowAdjusting = true
  window.setMinimumSize(BROWSER_SCREENSHOT_DOCK_SIZE, BROWSER_SCREENSHOT_DOCK_SIZE)
  window.setMaximumSize(BROWSER_SCREENSHOT_DOCK_SIZE, BROWSER_SCREENSHOT_DOCK_SIZE)
  window.setBounds({ x, y, width: BROWSER_SCREENSHOT_DOCK_SIZE, height: BROWSER_SCREENSHOT_DOCK_SIZE })
  browserScreenshotWindowCollapsed = true
  browserScreenshotWindowAdjusting = false
}

function snapCollapsedBrowserScreenshotWindow(window: BrowserWindow): void {
  if (browserScreenshotWindowAdjusting || !browserScreenshotWindowCollapsed || window.isDestroyed()) return
  const bounds = window.getBounds()
  const workArea = screen.getDisplayMatching(bounds).workArea
  const attachRight = bounds.x + bounds.width / 2 >= workArea.x + workArea.width / 2
  const x = attachRight ? workArea.x + workArea.width - BROWSER_SCREENSHOT_DOCK_SIZE : workArea.x
  const y = Math.min(Math.max(bounds.y, workArea.y), workArea.y + workArea.height - BROWSER_SCREENSHOT_DOCK_SIZE)
  browserScreenshotWindowAdjusting = true
  window.setBounds({ x, y, width: BROWSER_SCREENSHOT_DOCK_SIZE, height: BROWSER_SCREENSHOT_DOCK_SIZE })
  browserScreenshotWindowAdjusting = false
}

function scheduleBrowserScreenshotDockCheck(window: BrowserWindow): void {
  if (browserScreenshotDockTimer !== null) clearTimeout(browserScreenshotDockTimer)
  browserScreenshotDockTimer = setTimeout(() => {
    browserScreenshotDockTimer = null
    if (browserScreenshotWindowCollapsed) snapCollapsedBrowserScreenshotWindow(window)
    else collapseBrowserScreenshotWindow(window)
  }, 260)
}

function toggleBrowserScreenshotWindow(): Promise<boolean> {
  return Promise.resolve(expandBrowserScreenshotWindow())
}

function markBrowserScreenshotViewerReady(senderId: number): Promise<boolean> {
  if (!browserScreenshotViewerWindow || browserScreenshotViewerWindow.isDestroyed() || browserScreenshotViewerWindow.webContents.id !== senderId) return Promise.resolve(false)
  browserScreenshotViewerWindow.show()
  browserScreenshotViewerWindow.focus()
  return Promise.resolve(true)
}

async function showBrowserScreenshotWindow(): Promise<void> {
  if (browserScreenshotWindow && !browserScreenshotWindow.isDestroyed()) {
    if (browserScreenshotWindowCollapsed) {
      expandBrowserScreenshotWindow()
      return
    }
    positionBrowserScreenshotWindow(browserScreenshotWindow)
    browserScreenshotWindow.show()
    browserScreenshotWindow.focus()
    return
  }

  if (browserScreenshotWindowPromise) return browserScreenshotWindowPromise

  browserScreenshotWindowPromise = (async () => {
    try {
      await browserAiService.ensureBrowserConnection()
    } catch (error) {
      console.warn('[browser-screenshot] Failed to prepare the browser connection.', error)
    }

    const config = loadConfig()
    browserScreenshotWindow = createBrowserScreenshotWindow({ theme: config.theme, shouldUseDarkColors: nativeTheme.shouldUseDarkColors })
    browserScreenshotWindow.on('move', () => {
      if (browserScreenshotWindow) scheduleBrowserScreenshotDockCheck(browserScreenshotWindow)
    })
    browserScreenshotWindow.once('ready-to-show', () => {
      if (!browserScreenshotWindow || browserScreenshotWindow.isDestroyed()) return
      positionBrowserScreenshotWindow(browserScreenshotWindow)
      browserScreenshotWindow.show()
      browserScreenshotWindow.focus()
    })
    browserScreenshotWindow.on('closed', () => {
      if (browserScreenshotDockTimer !== null) clearTimeout(browserScreenshotDockTimer)
      browserScreenshotDockTimer = null
      browserScreenshotWindow = null
      browserScreenshotWindowCollapsed = false
      browserScreenshotWindowExpandedBounds = null
    })
  })().finally(() => {
    browserScreenshotWindowPromise = null
  })

  return browserScreenshotWindowPromise
}

function openBrowserScreenshotViewer(payload: BrowserScreenshotViewerPayload): Promise<boolean> {
  latestBrowserScreenshotViewerPayload = payload
  if (browserScreenshotWindow && !browserScreenshotWindow.isDestroyed()) browserScreenshotWindow.hide()
  if (browserScreenshotViewerWindow && !browserScreenshotViewerWindow.isDestroyed()) {
    browserScreenshotViewerWindow.hide()
    browserScreenshotViewerWindow.webContents.send(IPC.BROWSER_SCREENSHOT_VIEWER_DATA, payload)
    return Promise.resolve(true)
  }

  const config = loadConfig()
  const viewerWindow = createBrowserScreenshotViewerWindow({ theme: config.theme, shouldUseDarkColors: nativeTheme.shouldUseDarkColors })
  browserScreenshotViewerWindow = viewerWindow
  viewerWindow.webContents.once('did-finish-load', () => {
    if (!viewerWindow.isDestroyed()) viewerWindow.webContents.send(IPC.BROWSER_SCREENSHOT_VIEWER_DATA, payload)
  })
  viewerWindow.on('closed', () => {
    if (browserScreenshotViewerWindow === viewerWindow) browserScreenshotViewerWindow = null
    if (browserScreenshotWindow && !browserScreenshotWindow.isDestroyed()) {
      browserScreenshotWindow.show()
      browserScreenshotWindow.focus()
    }
  })
  return Promise.resolve(true)
}

function openAppViewWindow(viewPath: string): Promise<boolean> {
  if (!APP_VIEW_WINDOW_TITLES[viewPath]) return Promise.resolve(false)

  const existing = appViewWindows.get(viewPath)
  if (existing && !existing.isDestroyed()) {
    ensureWindowVisible(existing)
    return Promise.resolve(true)
  }

  const config = loadConfig()
  const viewWindow = createAppViewWindow({ path: viewPath, theme: config.theme, shouldUseDarkColors: nativeTheme.shouldUseDarkColors })
  appViewWindows.set(viewPath, viewWindow)
  // 终端独立窗口要直接收进程输出/状态/清单事件，否则面板里是断流的空壳。
  if (viewPath === '/terminals') processManager?.addOutputWindow(viewWindow)
  viewWindow.on('closed', () => {
    if (viewPath === '/terminals') processManager?.removeOutputWindow(viewWindow)
    if (appViewWindows.get(viewPath) === viewWindow) appViewWindows.delete(viewPath)
    browserPanelService.handleWindowDestroyed(viewWindow)
  })
  viewWindow.once('ready-to-show', () => {
    if (viewWindow.isDestroyed()) return

    // 独立窗口跟随主窗口的尺寸与窗口状态创建:主窗口全屏则同样全屏,最大化则同样最大化,否则沿用主窗口大小与位置。
    const sourceWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    if (sourceWindow?.isFullScreen()) {
      viewWindow.setFullScreen(true)
    } else if (sourceWindow?.isMaximized()) {
      viewWindow.maximize()
    } else if (sourceWindow) {
      viewWindow.setBounds(sourceWindow.getBounds())
    }

    viewWindow.show()
  })
  return Promise.resolve(true)
}

function hasAppViewWindow(viewPath: string): Promise<boolean> {
  const viewWindow = appViewWindows.get(viewPath)
  return Promise.resolve(Boolean(viewWindow && !viewWindow.isDestroyed()))
}

/**
 * 全局文件预览打开请求的路由：优先送到已存在的预览独立窗口，否则回落到主窗口。
 * 事件定向送达后立即清空待处理路径，避免主窗口后续挂载预览页面时重复消费造成双开。
 * 拖拽落点已按文件系统类型校验过是普通文件，因此允许不支持的格式进入预览页（显示「暂不支持预览」）。
 */
function routeFilePreviewOpenRequest(filePath: string, options: { allowUnsupported?: boolean } = {}): void {
  if (!filePath || !path.isAbsolute(filePath) || !existsSync(filePath)) return
  if (!options.allowUnsupported && !isPreviewableFilePath(filePath)) return
  filePreviewOpenRequestStore.set(filePath)

  const previewViewWindow = appViewWindows.get('/preview')
  if (previewViewWindow && !previewViewWindow.isDestroyed() && !previewViewWindow.webContents.isLoading()) {
    ensureWindowVisible(previewViewWindow)
    previewViewWindow.webContents.send(IPC.FILE_PREVIEW_OPEN_REQUESTED, { path: filePath })
    filePreviewOpenRequestStore.consume()
    return
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow()
  }
  showMainWindowFromTray()
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send(IPC.FILE_PREVIEW_OPEN_REQUESTED, { path: filePath })
  }
}

function beginTranscriptCaptureInitialText(): Promise<TranscriptCaptureInitialText> {
  return transcriptCaptureController.begin({
    capture: captureTranscriptCaptureInitialText,
    fallback: () => readTranscriptCaptureClipboardText(),
  })
}

function consumeTranscriptCaptureInitialText(): Promise<TranscriptCaptureInitialText> {
  return transcriptCaptureController.consume()
}

function sendGlobalTranscriptCaptureShortcut(): void {
  if (transcriptCaptureController.isShortcutPending()) {
    showTranscriptCaptureWindow({ focus: false })
    return
  }

  if (transcriptCaptureWindow && !transcriptCaptureWindow.isDestroyed()) {
    showTranscriptCaptureWindow()
    return
  }

  const capturePromise = beginTranscriptCaptureInitialText()
  showTranscriptCaptureWindow({ focus: false })
  void capturePromise.finally(requestTranscriptCaptureWindowFocus)
}

function hideMainWindowToTray(): void {
  if (!mainWindow) return
  mainWindow.hide()
}

function showMainWindowFromTray(): void {
  if (!mainWindow) {
    createMainWindow()
  }
  ensureWindowVisible(mainWindow)
}

function navigateMainWindow(pathname: string): void {
  showMainWindowFromTray()
  if (!mainWindow) return

  const send = () => {
    mainWindow?.webContents.send(IPC.APP_NAVIGATE, { path: pathname })
  }

  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', send)
    return
  }

  send()
}

/**
 * 把目标审批/提问会话送进某个窗口：页面还没挂载时不会丢，renderer 侧 store 会先收下，
 * 由 Agents 页在挂载后消费并切到对应项目的会话。
 */
function sendApprovalOpenThread(targetWindow: BrowserWindow, target: LocalAgentOpenThreadRequest): void {
  if (targetWindow.isDestroyed()) return
  const send = () => {
    if (!targetWindow.isDestroyed()) targetWindow.webContents.send(IPC.APPROVAL_OPEN_THREAD_EVENT, target)
  }
  if (targetWindow.webContents.isLoading()) {
    targetWindow.webContents.once('did-finish-load', send)
    return
  }
  send()
}

/**
 * 审批/提问的「去处理」路由：独立 Agents 窗口开着就聚焦并把目标会话送过去；
 * 否则统一回到主窗口的全局 Agents 页，并把目标会话一起送过去——
 * 项目内的会话也在全局页打开（跨项目切换由页面消费 target.projectId 完成），
 * 不再只是把主窗口丢到项目 Agent 页却不定位到具体会话。
 */
function routeApprovalTarget(target: LocalAgentOpenThreadRequest): void {
  const agentsWindow = appViewWindows.get('/agents')
  if (agentsWindow && !agentsWindow.isDestroyed()) {
    ensureWindowVisible(agentsWindow)
    sendApprovalOpenThread(agentsWindow, target)
    return
  }
  navigateMainWindow('/agents')
  if (mainWindow) sendApprovalOpenThread(mainWindow, target)
}

function openMainWindowFromTray(): void {
  if (!mainWindow) {
    createMainWindow()
    ensureWindowVisible(mainWindow)
    return
  }

  showMainWindowFromTray()
}

function buildTrayMenuTemplate() {
  const isVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
  const locale = resolveMainLocale(loadConfig().locale, app.getLocale())
  return [
    {
      label: isVisible ? translateMain(locale, 'tray.hideMainWindow') : translateMain(locale, 'tray.showMainWindow'),
      click: () => {
        if (isVisible) {
          hideMainWindowToTray()
        } else {
          showMainWindowFromTray()
        }
      },
    },
    {
      type: 'separator' as const,
    },
    {
      label: translateMain(locale, 'tray.openHome'),
      click: () => {
        navigateMainWindow('/')
      },
    },
    {
      label: translateMain(locale, 'tray.openSettings'),
      click: () => {
        navigateMainWindow('/settings/general')
      },
    },
    {
      type: 'separator' as const,
    },
    {
      label: translateMain(locale, 'tray.quitApp'),
      click: () => {
        app.quit()
      },
    },
  ]
}

// ── before-quit ───────────────────────────────────────────

let isQuitting = false

const handleBeforeQuit = async (e: { preventDefault: () => void }) => {
  if (isQuitting) return
  e.preventDefault()
  isQuitting = true
  trayController?.destroy()

  const { runtimeKeepAliveOnQuit = false } = loadConfig()
  await runAppCleanupSteps([
    ...(!runtimeKeepAliveOnQuit ? [{ name: 'runtime', run: () => runtimeService.cleanupOnBeforeQuit() }] : []),
    { name: 'ai-commit', run: () => aiCommitService.cleanupOnBeforeQuit() },
    { name: 'local-agent', run: () => localAgentService.dispose() },
    { name: 'agent-runtime', run: () => agentRuntimeService.dispose() },
    { name: 'browser-agent', run: () => browserAgentService.cleanupOnQuit() },
    { name: 'browser-panel', run: () => browserPanelService.dispose() },
    { name: 'browser-runtime', run: async () => browserRuntimeShutdown.shutdown() },
    { name: 'shell-pool', run: () => shellPool.disposeAll() },
    { name: 'process-manager', run: () => processManager?.stopAllImmediate() },
    { name: 'agent-hooks', run: () => agentHookGateway.stop() },
    { name: 'ai-gateway', run: () => aiGatewayService.shutdown() },
    { name: 'remote-gateway', run: () => remoteGatewayService.shutdown() },
    { name: 'transcript-share', run: () => transcriptShareService.shutdown() },
    { name: 'browser-ai', run: () => browserAiService.cleanupOnBeforeQuit() },
    { name: 'browser-screenshot-ai', run: () => browserScreenshotAiService.cleanupOnBeforeQuit() },
    { name: 'browser-screenshot', run: () => browserScreenshotService.cleanupOnBeforeQuit() },
  ])

  // 退出屏障：等待工作区配置真正落盘（保存成功）。
  // 三种 outcome 都继续退出——运行期防抖保存是主要保障，这里只是最后一道兜底。
  // timeout 不取消在途写入、绝不代表保存成功（D22）；退出总耗时上界 = 清理步骤 + 3000ms + 1500ms。
  const persistenceOutcome = await flushConfigPersistenceWithOutcome(WORKSPACE_PERSISTENCE_FLUSH_TIMEOUT_MS)
  if (persistenceOutcome.status === 'saved') {
    // console.debug('[workspace-persistence] flush on quit: saved')
  } else if (persistenceOutcome.status === 'timeout') {
    // 超时不取消在途写入；明确接受可能丢失最后一批修改，运行期定期保存是主要保障。
    console.warn('[workspace-persistence] flush on quit: timeout, last changes may be lost')
  } else {
    console.error('[workspace-persistence] flush on quit: failed', persistenceOutcome.error)
  }

  setTimeout(() => {
    flushAiCommitRegistry()
    app.quit()
  }, 1500)
}

registerAppLifecycle(app, {
  onSecondInstance: (_event, argv) => {
    if (isWindowsAutostartLaunch(argv) && isSilentAutostartLaunch(argv)) return
    // 快捷操作优先于 markdown 路由：.lnk 双击是显式用户动作。
    // 不聚焦主窗口：open-project / run-task 内部自行 ensureWindowVisible，
    // open-path / open-url 只打开目标，不应抢占焦点（路由不接管焦点）。
    if (quickActionLaunchRouter.handleArgv(argv)) return
    // 系统“打开方式”进入的文件统一路由到全局文件预览（含 .md，替代原 Markdown 路由）。
    const filePreviewPath = parseFilePreviewOpenRequest(argv)
    if (filePreviewPath) {
      routeFilePreviewOpenRequest(filePreviewPath)
      return
    }
    showMainWindowFromTray()
  },
  onBeforeQuit: handleBeforeQuit,
  onWillQuit: () => {
    flushAiCommitRegistry()
    trayController?.destroy()
    unregisterGlobalShortcuts()
    quickActionScheduler.stop()
    calendarUpdater.stop()
    transcriptFilesWatcher.dispose()
    requirementFilesWatcher.dispose()
    // 回填队列的定时器和 SQLite 句柄随进程退出一起收掉，避免 WAL 残留半截写。
    codeSnapshotService.dispose()
    projectTreeWatcher.stopAll()
  },
  onActivate: () => {
    const hasAppWindow = BrowserWindow.getAllWindows().some((window) => !(window as unknown as { __wbRuntimeHost?: boolean }).__wbRuntimeHost)
    if (!hasAppWindow) {
      createMainWindow()
    }
    // macOS 隐藏应用会连带隐藏屏幕外宿主：回到前台时把宿主拉回 visible（对用户无感）。
    browserRuntimeHost.recover()
  },
  onWindowAllClosed: () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  },
})

// ── startup ──────────────────────────────────────────────

// Windows 通知身份必须在 ready 前设定；dev 用独立 AUMID，避免和安装版的通知分组混在一起。
if (process.platform === 'win32') {
  app.setAppUserModelId(resolveWindowsAppUserModelId())
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return

  // 默认应用菜单里的 F11「Toggle Full Screen」会和浏览器面板自己的 F11 全屏切换双重触发，先摘掉。
  stripDefaultToggleFullscreenMenuAccelerator()

  // 只有隐藏到托盘时系统通知才有意义：开始菜单快捷方式决定 toast 是否能弹横幅。
  ensureWindowsNotificationShortcut()

  // 文件关联只登记「打开方式」候选，绝不抢系统默认双击；历史版本抢注过的默认关联
  // 由维护脚本按版本还原一次。dev 环境完全不碰注册表。
  if (app.isPackaged) {
    void ensureFileAssociations({
      exePath: app.getPath('exe'),
      appVersion: app.getVersion(),
      userDataPath: app.getPath('userData'),
      resourcesPath: process.resourcesPath,
    }).catch((error) => {
      console.warn('[file-associations] Failed to update file associations.', error)
    })
  }

  const bootConfig = loadConfig()
  try {
    applyAppCacheLocation(bootConfig.cacheLocation)
  } catch (error) {
    console.warn('[cache-location] Failed to apply cache location.', error)
  }

  nativeTheme.on('updated', () => {
    const { theme } = loadConfig()
    if (theme === 'system') {
      applyWindowBackground(mainWindow, theme, nativeTheme.shouldUseDarkColors)
    }
  })

  // 预热剪贴板 worker：把 .NET 冷启动挪到启动阶段，首次复制文件也能毫秒级完成。
  prewarmClipboardWorker()

  try {
    await runAppStartupSteps(
      [
        {
          name: 'capability',
          run: async () => {
            await capabilityManager.init()
            bootCapability = capabilityManager.get()
          },
        },
        {
          name: 'process-manager',
          run: () => {
            if (!bootCapability) throw new Error('Capability is not initialized')
            processManager = new ProcessManager(bootCapability)
          },
          rollback: async () => {
            processManager?.stopAllImmediate()
            processManager = null
          },
        },
        {
          name: 'tray',
          run: () => {
            if (!shouldUseTrayLifecycle) return
            trayController = createAppTray({
              getTooltip: () => APP_DISPLAY_NAME,
              buildMenu: buildTrayMenuTemplate,
              onOpenMainWindow: openMainWindowFromTray,
            })
          },
          rollback: () => {
            trayController?.destroy()
            trayController = null
          },
        },
        {
          name: 'ipc',
          run: () => {
            registerIpcHandlers({
              getMainWindow: () => mainWindow,
              getProcessManager: () => processManager,
              getCapability: () => bootCapability,
              emitRuntimeStateChanged,
              emitTranscriptImported,
              consumeTranscriptCaptureInitialText,
              agentLogService,
              aiCommitService,
              aiConnectionService,
              localAgentService,
              agentRuntimeService,
              customAcpAgentsStore,
              browserAgentService,
              browserPanelService,
              openBrowserCard: (options) => browserCardWindowController.show(options),
              revealBrowserCard: () => browserCardWindowController.reveal(),
              closeBrowserCard: (options) => browserCardWindowController.close(options),
              isBrowserCardOpen: () => browserCardWindowController.isOpen(),
              isBrowserCardPinned: () => browserCardWindowController.isPinned(),
              setBrowserCardPinned: (pinned) => browserCardWindowController.setPinned(pinned),
              setBrowserCardStoredPinned: (pinned) => browserCardWindowController.setStoredPinned(pinned),
              setBrowserCardStoredBounds: (bounds) => browserCardWindowController.setStoredBounds(bounds),
              resetBrowserCardPosition: () => browserCardWindowController.resetPosition(),
              setBrowserCardImmersive: (immersive) => browserCardWindowController.setImmersive(immersive),
              getBrowserCardViewState: () => browserCardWindowController.getSessionViewState(),
              toggleBrowserCardMaximize: () => browserCardWindowController.toggleMaximized(),
              isBrowserCardMaximized: () => browserCardWindowController.isMaximized(),
              setBrowserCardFullscreen: (win, next) => browserCardWindowController.setFullscreen(win, next),
              setBrowserCardStoredDisplayState: (state) => browserCardWindowController.setStoredDisplayState(state),
              approvalService,
              shellPool,
              aiGatewayService,
              remoteGatewayService,
              browserAiService,
              browserScreenshotService,
              previewPageCaptureService,
              openBrowserScreenshotViewer,
              getBrowserScreenshotViewerData: () => latestBrowserScreenshotViewerPayload,
              toggleBrowserScreenshotWindow,
              markBrowserScreenshotViewerReady,
              openAppViewWindow,
              hasAppViewWindow,
              navigateMainWindow,
              agentHookGateway,
              gitService,
              runtimeService,
              processPortService,
              runTaskService,
              openApprovalTarget: routeApprovalTarget,
              emitRunTaskProgress,
              learningService,
              skillService,
              transcriptService,
              codeSnapshotService,
              transcriptFilesWatcher,
              projectTreeWatcher,
              transcriptShareService,
              markdownDocumentService,
              filePreviewService,
              filePreviewOpenRequestStore,
              routeFilePreviewOpen: routeFilePreviewOpenRequest,
              docLinkLibraryService,
              quickActionService,
              calendarService,
              calendarUpdater,
              agentHistoryService,
              agentHistoryWatch,
              agentHistoryFulltext,
              agentHistoryResume,
              agentHistoryDispatch,
              agentHistoryHandoff,
              agentHistoryProviders,
              requirementService,
              requirementFilesWatcher,
            })
          },
        },
        {
          name: 'yyc-workbench-protocol',
          run: () => {
            registerYycWorkbenchHandler()
            registerFileStreamHandler()
          },
        },
        {
          name: 'main-window',
          run: createMainWindow,
          rollback: () => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
            mainWindow = null
          },
        },
        {
          name: 'tray-visibility',
          run: () => {
            if (!shouldUseTrayLifecycle || !trayController) return
            if (shouldStartHiddenToTray && !trayController.ensure()) {
              showMainWindowFromTray()
            } else {
              trayController.ensure()
            }
          },
        },
      ],
      (name, error) => {
        console.error(`[startup] Failed at ${name}`, error)
      },
    )
  } catch {
    app.quit()
    return
  }

  syncWindowsLaunchOnLogin(bootConfig)
  registerGlobalShortcuts(
    sendGlobalHomeShortcut,
    sendGlobalThemeShortcut,
    sendGlobalTranscriptCaptureShortcut,
    sendGlobalBrowserScreenshotShortcut,
    sendGlobalYworkbenchHelpShortcut,
    () => browserCardWindowController.toggle(),
    () => browserCardWindowController.resetPosition(),
    () => browserCardWindowController.togglePinned(),
  )
  prewarmActiveWindowPaste()
  agentHookGateway.start()
  void aiGatewayService.start(false).catch((error) => {
    console.warn('[ai-gateway] Failed to start from saved config.', error)
  })
  {
    const remoteGatewayConfig = bootConfig.remoteGateway
    if (remoteGatewayConfig?.enabled && remoteGatewayConfig.bindAddress) {
      void remoteGatewayService.start(false).catch((error) => {
        console.warn('[remote-gateway] Failed to start from saved config.', error)
      })
    }
  }

  // 冷启动 .lnk 触发：服务就绪，分发启动路由里排队的请求（冷/热共用逻辑）。
  quickActionLaunchRouter.markReady()
  // 启动对账：按期望状态恢复/清理桌面快捷方式（失败仅记日志，UI 徽标已反映状态）。
  void quickActionService.reconcileDesktopShortcuts().catch((error) => {
    console.warn('[quick-actions] Failed to reconcile desktop shortcuts:', error)
  })
  // 定时启动调度器：立即评估一次 + 对齐分钟边界 tick（宽限窗口与重试上限见 quickActionScheduler）。
  quickActionScheduler.start()
  // 日历数据低频更新：到期的年度才发起检查（没到期零请求），随后按最早 nextCheckAt 安排一次性定时器。
  void calendarUpdater.evaluateOnStartup().catch((error) => {
    console.warn('[calendar-updater] Startup evaluation failed:', error)
  })
})
