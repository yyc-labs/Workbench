import { app, BrowserWindow, clipboard, dialog, type IpcMainInvokeEvent, ipcMain, nativeImage, nativeTheme } from 'electron'
import type { TaskbarBadgePayload } from '../../../shared/electronApi'
import type { AiCommitAgentModelsRequest, AiCommitRunOverride, AiCommitTaskSnapshot, AiCommitUndoCloseReason, AiCommitUndoResult, AppConfig, CodexSettingsSaveResult } from '../../../shared/types'
import { cleanupLegacyBrowserCaches, getBrowserDataMaintenanceInfo } from '../browser-data-maintenance'
import { describeAppCacheLocation, rememberAppCacheLocation } from '../cache-location'
import { normalizeClaudeBashrcConfig, readClaudeBashrcConfig, writeClaudeBashrcConfig } from '../claude-bashrc'
import { normalizeCodexConfig, readCodexSettings, resolveCodexEnvironmentScope, writeCodexSettings } from '../codex-config'
import { getPlaintextSecretMigrationInfo, getSecretRecoveryInfo, loadConfig, migratePlaintextConfigSecrets, recoverSecretsFromBackups, updateConfig } from '../config'
import { detectProject } from '../detector'
import { deleteDocLinkSecret, getDocLinkSecret, setDocLinkSecret } from '../doc-link-secret-store'
import { IPC } from '../ipc'
import { buildInteractiveRelaunchArgs } from '../launchArgs'
import { syncWindowsLaunchOnLogin } from '../launchOnLogin'
import { getLegacyUserDataMigrationInfo, migrateLegacyUserData } from '../legacy-user-data-migration'
import { readLocalImageAsDataUrl } from '../local-image-service'
import { openExternalUrlWithBrowserPreflight } from '../shell/browser-preflight'
import { openFolder, openVsCode } from '../shell/openers'
import { applyNativeThemeSource, applyWindowBackground } from '../window/createWindow'
import { isWindowFullscreen, setWindowFullscreen } from '../window/windowFullscreen'
import { applyWindowsUserEnvToCurrentProcess, writeWindowsUserEnv } from '../windows-env'
import { getBootDistro, type RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerCoreIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  const resolveSenderWindow = (event: IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(event.sender) ?? deps.getMainWindow()

  ipcMain.handle(IPC.DETECT_DIRECTORY, (_event, dirPath: string) => {
    return detectProject(dirPath)
  })

  ipcMain.handle(IPC.PROCESS_START, (_event, projectId: string, command: string, cwd: string, useWsl?: boolean, initialSize?: { cols: number; rows: number }) => {
    const started = deps.getProcessManager()?.start(projectId, command, cwd, useWsl, initialSize) ?? false
    if (started) {
      deps.emitRuntimeStateChanged({ reason: 'process-start', projectId })
    }
    return started
  })

  ipcMain.handle(IPC.PROCESS_STOP, (_event, projectId: string) => {
    const stopped = deps.getProcessManager()?.stop(projectId) ?? false
    if (stopped) {
      deps.emitRuntimeStateChanged({ reason: 'process-stop', projectId })
    }
    return stopped
  })

  ipcMain.handle(IPC.PROCESS_INPUT, (_event, projectId: string, data: string) => {
    deps.getProcessManager()?.sendInput(projectId, data)
    return true
  })

  ipcMain.handle(IPC.PROCESS_RESIZE, (_event, projectId: string, cols: number, rows: number) => {
    return Boolean(deps.getProcessManager()?.resize(projectId, cols, rows))
  })

  ipcMain.handle(IPC.WINDOW_CAPTURE_RECT, async (_event, rect: { x: number; y: number; width: number; height: number }) => {
    const targetWindow = deps.getMainWindow()
    if (!targetWindow || targetWindow.isDestroyed()) {
      throw new Error('Main window is not available.')
    }

    const x = Math.max(0, Math.floor(Number(rect?.x) || 0))
    const y = Math.max(0, Math.floor(Number(rect?.y) || 0))
    const width = Math.max(1, Math.floor(Number(rect?.width) || 0))
    const height = Math.max(1, Math.floor(Number(rect?.height) || 0))

    const image = await targetWindow.webContents.capturePage({ x, y, width, height })
    return image.toPNG().toString('base64')
  })

  ipcMain.handle(IPC.CLIPBOARD_WRITE_IMAGE, (_event, pngBase64: string) => {
    const normalized = typeof pngBase64 === 'string' ? pngBase64.trim() : ''
    if (!normalized) {
      throw new Error('Clipboard image payload is empty.')
    }

    const image = nativeImage.createFromBuffer(Buffer.from(normalized, 'base64'))
    if (image.isEmpty()) {
      throw new Error('Clipboard image payload is invalid.')
    }

    clipboard.writeImage(image)
    return true
  })

  ipcMain.handle(IPC.LOCAL_IMAGE_READ_DATA_URL, async (_event, source: string) => {
    return readLocalImageAsDataUrl(source)
  })

  ipcMain.handle(IPC.TRANSCRIPT_CAPTURE_INITIAL_TEXT_CONSUME, () => {
    return deps.consumeTranscriptCaptureInitialText()
  })

  ipcMain.handle(IPC.CONFIG_GET, () => {
    return loadConfig()
  })

  ipcMain.handle(IPC.CONFIG_SET, async (_event, partial: Record<string, unknown>) => {
    const updated = await updateConfig(partial as Partial<AppConfig> & { startupDefaultTagId?: string })
    if (Object.hasOwn(partial, 'theme')) {
      // 先切换原生主题源，再读 shouldUseDarkColors：webview 访客的 prefers-color-scheme 才会同步生效。
      applyNativeThemeSource(updated.theme)
      applyWindowBackground(deps.getMainWindow(), updated.theme, nativeTheme.shouldUseDarkColors)
    }
    if (Object.hasOwn(partial, 'launchOnLogin') || Object.hasOwn(partial, 'launchOnLoginDisplayMode')) {
      syncWindowsLaunchOnLogin(updated)
    }
    if (Object.hasOwn(partial, 'cacheLocation')) {
      rememberAppCacheLocation(updated.cacheLocation)
    }
    if (Object.hasOwn(partial, 'agentHooks')) {
      // agentHooks 配置（host/port/token/开关）变更后立即重启网关，无需重启应用。
      deps.agentHookGateway.restart()
    }
    return updated
  })

  ipcMain.handle(IPC.APP_RESTART, () => {
    setTimeout(() => {
      app.relaunch({ args: buildInteractiveRelaunchArgs(process.argv) })
      app.quit()
    }, 50)
    return true
  })

  ipcMain.handle(IPC.CACHE_LOCATION_GET, () => {
    return describeAppCacheLocation(loadConfig().cacheLocation)
  })

  ipcMain.handle(IPC.LEGACY_USER_DATA_MIGRATION_GET, () => {
    return getLegacyUserDataMigrationInfo()
  })

  ipcMain.handle(IPC.LEGACY_USER_DATA_MIGRATION_RUN, () => {
    return migrateLegacyUserData()
  })

  ipcMain.handle(IPC.PLAINTEXT_SECRET_MIGRATION_GET, () => {
    return getPlaintextSecretMigrationInfo()
  })

  ipcMain.handle(IPC.PLAINTEXT_SECRET_MIGRATION_RUN, () => {
    return migratePlaintextConfigSecrets()
  })

  ipcMain.handle(IPC.SECRET_RECOVERY_GET, () => {
    return getSecretRecoveryInfo()
  })

  ipcMain.handle(IPC.SECRET_RECOVERY_RUN, () => {
    return recoverSecretsFromBackups()
  })

  ipcMain.handle(IPC.BROWSER_DATA_MAINTENANCE_GET, () => {
    return getBrowserDataMaintenanceInfo()
  })

  ipcMain.handle(IPC.BROWSER_DATA_MAINTENANCE_CLEANUP, async (_event, rootPath?: string) => {
    return cleanupLegacyBrowserCaches(rootPath)
  })

  ipcMain.handle(IPC.CODEX_SCOPE_GET, async () => {
    return resolveCodexEnvironmentScope(deps.getCapability())
  })

  ipcMain.handle(IPC.CODEX_SETTINGS_GET, async () => {
    return readCodexSettings(deps.getCapability())
  })

  ipcMain.handle(IPC.CODEX_SETTINGS_SET, async (_event, payload: Record<string, unknown>): Promise<CodexSettingsSaveResult> => {
    const providerApiKeys = payload.providerApiKeys && typeof payload.providerApiKeys === 'object' ? (payload.providerApiKeys as Record<string, string>) : {}
    const config = payload.config && typeof payload.config === 'object' ? normalizeCodexConfig(payload.config as Record<string, unknown>) : normalizeCodexConfig({})

    const snapshot = await writeCodexSettings(deps.getCapability(), {
      providerApiKeys,
      config,
    })
    return {
      snapshot,
      appConfig: loadConfig(),
    }
  })

  ipcMain.handle(IPC.CLAUDE_BASHRC_GET, async () => {
    return readClaudeBashrcConfig()
  })

  ipcMain.handle(IPC.CLAUDE_BASHRC_SET, async (_event, config: Record<string, unknown>) => {
    const normalized = normalizeClaudeBashrcConfig(config)
    const saved = await writeClaudeBashrcConfig(normalized)
    await writeWindowsUserEnv(saved).catch(() => {})
    return process.platform === 'win32' ? applyWindowsUserEnvToCurrentProcess(saved) : saved
  })

  ipcMain.handle(IPC.WINDOWS_USER_ENV_SET, async (_event, config: Record<string, unknown>) => {
    const normalized = normalizeClaudeBashrcConfig(config)
    await writeWindowsUserEnv(normalized)
    return applyWindowsUserEnvToCurrentProcess(normalized)
  })

  ipcMain.handle(IPC.DOC_LINK_SECRET_SET, (_event, projectId: string, linkId: string, secret: string) => {
    setDocLinkSecret(projectId, linkId, secret)
    return true
  })

  ipcMain.handle(IPC.DOC_LINK_SECRET_GET, (_event, projectId: string, linkId: string) => {
    const secret = getDocLinkSecret(projectId, linkId)
    return { secret }
  })

  ipcMain.handle(IPC.DOC_LINK_SECRET_DELETE, (_event, projectId: string, linkId: string) => {
    deleteDocLinkSecret(projectId, linkId)
    return true
  })

  ipcMain.handle(IPC.AI_COMMIT_RUN, async (_event, projectId: string, repoRoot: string, override?: AiCommitRunOverride) => {
    return deps.aiCommitService.runAiCommit(projectId, repoRoot, override)
  })

  ipcMain.handle(IPC.AI_COMMIT_CANCEL, (_event, projectId: string): boolean => {
    return deps.aiCommitService.cancelAiCommit(projectId)
  })

  ipcMain.handle(IPC.AI_COMMIT_AGENT_MODELS, async (_event, request: AiCommitAgentModelsRequest) => {
    const safeRequest: AiCommitAgentModelsRequest = {
      agent: typeof request?.agent === 'string' ? request.agent : '',
      repoRoot: typeof request?.repoRoot === 'string' ? request.repoRoot : undefined,
    }
    return deps.aiCommitService.getAiCommitAgentModels(safeRequest)
  })

  ipcMain.handle(IPC.AI_COMMIT_PROMPT, async (_event, repoRoot: string, override?: AiCommitRunOverride) => {
    return deps.aiCommitService.getAiCommitPrompt({ repoRoot: typeof repoRoot === 'string' ? repoRoot : '', override })
  })

  ipcMain.handle(IPC.AI_COMMIT_GET_STATE, (_event, projectId: string): AiCommitTaskSnapshot | null => {
    return deps.aiCommitService.getAiCommitState(projectId)
  })

  ipcMain.handle(IPC.AI_COMMIT_BEGIN_UNDO_AUTH, (_event, projectId: string): AiCommitTaskSnapshot | null => {
    return deps.aiCommitService.beginAiCommitUndoAuth(projectId)
  })

  ipcMain.handle(IPC.AI_COMMIT_CANCEL_UNDO_AUTH, (_event, projectId: string): AiCommitTaskSnapshot | null => {
    return deps.aiCommitService.cancelAiCommitUndoAuth(projectId)
  })

  ipcMain.handle(IPC.AI_COMMIT_UNDO, async (_event, projectId: string): Promise<AiCommitUndoResult> => {
    return deps.aiCommitService.undoAiCommit(projectId)
  })

  ipcMain.handle(IPC.AI_COMMIT_CLOSE_UNDO, (_event, projectId: string, reason?: AiCommitUndoCloseReason): AiCommitTaskSnapshot | null => {
    return deps.aiCommitService.closeAiCommitUndo(projectId, reason)
  })

  ipcMain.handle(IPC.AGENT_HOOK_GET_STATUS, () => {
    return deps.agentHookGateway.getStatus()
  })

  ipcMain.handle(IPC.AGENT_HOOK_GET_RECENT_EVENTS, () => {
    return deps.agentHookGateway.getRecentEvents()
  })

  ipcMain.handle(IPC.SHELL_OPEN_EXTERNAL, (_event, url: string) => {
    return openExternalUrlWithBrowserPreflight(url)
  })

  ipcMain.handle(IPC.SHELL_OPEN_FOLDER, async (_event, folderPath: string, revealPath?: string) => {
    return openFolder(folderPath, revealPath)
  })

  ipcMain.handle(IPC.SHELL_OPEN_VSCODE, (_event, folderPath: string) => {
    openVsCode(folderPath, getBootDistro(deps))
  })

  ipcMain.handle(IPC.WINDOW_MINIMIZE, (event) => {
    resolveSenderWindow(event)?.minimize()
    return true
  })

  ipcMain.handle(IPC.WINDOW_TOGGLE_MAXIMIZE, (event) => {
    const currentWindow = resolveSenderWindow(event)
    if (!currentWindow) return false
    if (currentWindow.isMaximized()) {
      currentWindow.unmaximize()
    } else {
      currentWindow.maximize()
    }
    return currentWindow.isMaximized()
  })

  ipcMain.handle(IPC.WINDOW_CLOSE, (event) => {
    resolveSenderWindow(event)?.close()
    return true
  })

  ipcMain.handle(IPC.WINDOW_OPEN_APP_VIEW, (_event, viewPath: string) => {
    return deps.openAppViewWindow(viewPath)
  })

  ipcMain.handle(IPC.WINDOW_HAS_APP_VIEW, (_event, viewPath: string) => {
    return deps.hasAppViewWindow(viewPath)
  })

  // 独立视图窗口（如 Agents）跳主窗口路由用：窗口内路由被锁定，跨视图跳转必须交还主窗口。
  ipcMain.handle(IPC.WINDOW_NAVIGATE_MAIN, (_event, pathname: string) => {
    if (typeof pathname !== 'string' || !pathname.startsWith('/')) return false
    deps.navigateMainWindow(pathname)
    return true
  })

  ipcMain.handle(IPC.TRAY_PANEL_SHOW_MAIN, () => {
    deps.getMainWindow()?.show()
    deps.getMainWindow()?.focus()
    return true
  })

  ipcMain.handle(IPC.TRAY_PANEL_HIDE_MAIN, () => {
    deps.getMainWindow()?.hide()
    return true
  })

  ipcMain.handle(IPC.TRAY_PANEL_QUIT, () => {
    app.quit()
    return true
  })

  ipcMain.handle(IPC.TRAY_PANEL_DISMISS, () => {
    return true
  })

  ipcMain.handle(IPC.TRAY_PANEL_RESIZE_TO_CONTENT, () => true)

  ipcMain.handle(IPC.WINDOW_IS_MAXIMIZED, (event) => {
    return resolveSenderWindow(event)?.isMaximized() ?? false
  })

  // 内置浏览器「全屏查看」：全屏的是承载面板的窗口（主窗口 / 顶层卡片窗），
  // 真实状态由 windowFullscreen 桥推回渲染层，这里的返回值只是当下的即时快照。
  ipcMain.handle(IPC.WINDOW_FULLSCREEN_SET, (event, fullscreen: unknown) => {
    const currentWindow = resolveSenderWindow(event)
    if (!currentWindow) return false
    const next = fullscreen === true
    return deps.setBrowserCardFullscreen(currentWindow, next) ?? setWindowFullscreen(currentWindow, next)
  })

  ipcMain.handle(IPC.WINDOW_IS_FULLSCREEN, (event) => {
    const currentWindow = resolveSenderWindow(event)
    return currentWindow ? isWindowFullscreen(currentWindow) : false
  })

  // 自定义标题栏改用页面内拖拽（draw 区不派发 hover/pointer 事件），所以由渲染层
  // 上报屏幕坐标，这里只做边界校验并移动窗口；最大化时交给系统还原逻辑。
  ipcMain.handle(IPC.WINDOW_SET_POSITION, (event, x: number, y: number) => {
    const currentWindow = resolveSenderWindow(event)
    if (!currentWindow || currentWindow.isMaximized()) return false
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    currentWindow.setPosition(Math.round(x), Math.round(y))
    return true
  })

  // Windows 任务栏没有数字徽标 API：渲染层把数字画成 PNG，这里盖到主窗口的 overlay 图标上。
  ipcMain.handle(IPC.WINDOW_TASKBAR_BADGE, (_event, payload: TaskbarBadgePayload) => {
    if (process.platform !== 'win32') return false
    const currentWindow = deps.getMainWindow()
    if (!currentWindow || currentWindow.isDestroyed()) return false
    if (!payload || payload.count <= 0 || !payload.dataUrl) {
      currentWindow.setOverlayIcon(null, '')
      return true
    }
    const image = nativeImage.createFromDataURL(payload.dataUrl)
    if (image.isEmpty()) return false
    currentWindow.setOverlayIcon(image, payload.description ?? '')
    return true
  })

  ipcMain.handle(IPC.DIALOG_SELECT_DIRECTORY, async (_event, defaultPath?: string) => {
    const currentWindow = deps.getMainWindow()
    if (!currentWindow) return null

    const result = await dialog.showOpenDialog(currentWindow, {
      properties: ['openDirectory'],
      defaultPath: typeof defaultPath === 'string' && defaultPath.trim() ? defaultPath.trim() : undefined,
    })
    if (!result.canceled && result.filePaths.length > 0) {
      return result.filePaths[0]
    }
    return null
  })
}
