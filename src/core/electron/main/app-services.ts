import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path, { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, Notification, safeStorage, shell } from 'electron'
import { agentLaunchCli, buildAgentLaunchProfile } from '../../shared/agentHistory/agentLaunch'
import { DEFAULT_ACP_SESSION_CONCURRENCY } from '../../shared/agentRuntime/types'
import { isCliTool } from '../../shared/aiRuntimeProfiles'
import { normalizeLocalAgentBrowserConfig } from '../../shared/browserAgent/types'
import { computeLocalAgentRunsSpend, createLocalAgentPricingResolver } from '../../shared/localAgent/spend'
import { DEFAULT_LOCAL_AGENT_CONFIG, type LocalAgentLifecycleHookEvent, type LocalAgentOpenThreadRequest, normalizeLocalAgentConfig } from '../../shared/localAgent/types'
import { resolveProjectPathExclusion } from '../../shared/projectExclusions'
import { projectIdFromPath } from '../../shared/rules'
import { getEffectiveRunTasks } from '../../shared/runTasks'
import type { AiRuntimeProfile, AppConfig, BrowserScreenshotViewerPayload, Capability, TranscriptImportedEvent } from '../../shared/types'
import { agentHistoryAgentLabel } from '../../shared/types/agentHistory'
import { isAgentLaunchable, resolveAgentLaunchTemplate } from './agent-history/agent-launch'
import { createAgentHistoryDispatchMatchService } from './agent-history/dispatch-match'
import { createFulltextSearchService } from './agent-history/fulltext/search-service'
import { createAgentHistoryHandoffService } from './agent-history/handoff/handoff-service'
import { createAgentHistoryServiceBundle, createAgentHistoryWatchServiceFor } from './agent-history/index'
import { createAgentHistoryProviderAdmin } from './agent-history/provider-admin'
import { loadDynamicProviders } from './agent-history/providers/dynamic/loader'
import { createAgentHistoryResumeService } from './agent-history/resume-service'
import type { AgentHistoryScanService } from './agent-history/scan-service'
import type { AgentHistoryWatchService } from './agent-history/watch-service'
import { createAgentLogService } from './agent-logs/agent-log-service'
import { buildCustomAcpDescriptors } from './agent-runtime/adapters/acp-custom'
import { AgentRuntimeService, DEFAULT_ACP_DESCRIPTORS } from './agent-runtime/agent-runtime-service'
import { createBrowserMcpServer } from './agent-runtime/browser-mcp/server'
import { CustomAcpAgentsStore } from './agent-runtime/custom-agents-store'
import { createAiCommitService } from './ai-commit/ai-commit-service'
import { createAiConnectionService } from './ai-connection/ai-connection-service'
import { AiEnvironmentController } from './ai-environment/environment-controller'
import { createAiGatewayService } from './ai-gateway/gateway-service'
import { resolveAppResourcePath } from './app-resource-path'
import { createApprovalService } from './approval/approval-service'
import { approvalExpiresAt, discardSessionApprovals, hostApprovalId, permissionApprovalId } from './approval/session-approvals'
import { createBrowserAgentService } from './browser-agent/browser-agent-service'
import { createBrowserAiService, createDefaultBrowserAiRepository } from './browser-ai/browserAiService'
import { createBrowserPanelService } from './browser-panel/browser-panel-service'
import { createBrowserRuntimeHost } from './browser-runtime/host'
import { createBrowserRuntimeShutdown } from './browser-runtime/shutdown'
import { createCalendarService, readBuiltinYearCalendar } from './calendar/calendar-service'
import { createCalendarUpdater } from './calendar/calendar-updater'
import { CliTranscriptService } from './cli-transcript/cliTranscriptService'
import { createCodeSnapshotService } from './code-snapshot/codeSnapshotService'
import { createGitBaselineReader } from './code-snapshot/git-baseline'
import { createGitService } from './git/git-service'
import { AgentHookGateway } from './hooks/agent-hook-gateway'
import { DesktopNotifier, type DesktopNotifyPayload } from './hooks/desktop-notifier'
import { FeishuNotifier } from './hooks/feishu-notifier'
import { mapLocalAgentLifecycleEvent } from './hooks/local-agent-lifecycle'
import { readTranscriptImportSkillFile } from './hooks/transcript-import-skill'
import { IPC } from './ipc'
import { createLearningRepository } from './learning/learningRepository'
import { createLearningService } from './learning/learningService'
import { createLocalAgentService } from './local-agent/agent-service'
import { createLocalAgentAppToolExecutor } from './local-agent/app-tools'
import { runProjectCommand } from './local-agent/command-runner'
import { isWritablePath } from './local-agent/file-ops'
import type { LocalAgentAppToolExecutor } from './local-agent/protocol'
import { type MainLocale, translateMain } from './mainI18n'
import { createProcessPortService } from './process-ports/process-port-service'
import { createQuickActionDesktopShortcuts } from './quick-actions/quickActionDesktopShortcuts'
import { createQuickActionScheduler, type QuickActionScheduleNotifyEvent } from './quick-actions/quickActionScheduler'
import { createQuickActionService } from './quick-actions/quickActionService'
import type { FileWatchPort } from './remote-gateway/files/file-subscription-service'
import { RemoteGatewayService } from './remote-gateway/remote-gateway-service'
import { createRequirementRepository } from './requirement/requirementRepository'
import { createRequirementService } from './requirement/requirementService'
import type { RunTaskService } from './run-tasks/run-task-service'
import type { ProcessManager } from './runner'
import { createRuntimeService } from './runtime/runtime-service'
import { createPreviewPageCaptureService } from './screenshot/previewCaptureService'
import { createBrowserScreenshotService } from './screenshot/screenshotService'
import { createShellPoolManager } from './shell-pool/shell-pool-manager'
import { createSkillRepository } from './skill/skillRepository'
import { createSkillService } from './skill/skillService'
import { listTranscriptImportProjects } from './transcript/transcriptImportProjects'
import { normalizeTranscriptProjectPath } from './transcript/transcriptPathMatch'
import { createTranscriptRepository } from './transcript/transcriptRepository'
import { createTranscriptService } from './transcript/transcriptService'
import { createTranscriptShareService } from './transcript/transcriptShareService'

export type RuntimeStateChangedPayload = {
  reason: string
  projectId?: string
  sessionName?: string
}

export type AppServicesOptions = {
  getCapability: () => Capability | null
  setCapability: (capability: Capability) => void
  getProcessManager: () => ProcessManager | null
  getMainWindow: () => BrowserWindow | null
  getBrowserScreenshotWindow: () => BrowserWindow | null
  openBrowserScreenshotViewer: (payload: BrowserScreenshotViewerPayload) => Promise<boolean>
  openBrowserScreenshotWindow: () => Promise<boolean>
  /** RunTaskService is assembled after app-services; quick actions and agent tools need it lazily. */
  getRunTaskService: () => Pick<RunTaskService, 'restart' | 'restartAll' | 'getConfig' | 'start' | 'stop' | 'getState' | 'getTaskOutput'> | null
  navigateMainWindow: (pathname: string) => void
  /** 审批/提问跳转：已打开独立 Agents 窗口就送过去，否则走项目内 Agent 页。 */
  openApprovalTarget: (target: LocalAgentOpenThreadRequest) => void
  ensureWindowVisible: () => void
  loadConfig: () => AppConfig
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>
  getUserDataPath: () => string
  /** 应用自身 loopback CDP 端口（remote-debugging-port=0 由 DevToolsActivePort 读出）。 */
  getRemoteDebuggingPort: () => Promise<number | null>
  /** 内置 Agent 会话数据根（home 下）：不随应用安装位置/版本迁移。 */
  getLocalAgentDataRoot: () => string
  getLocale: () => MainLocale
  resolveLocale: (locale: AppConfig['locale']) => MainLocale
  emitRuntimeStateChanged: (payload: RuntimeStateChangedPayload) => void
  emitTranscriptImported: (payload: TranscriptImportedEvent) => void
  /** 文件树监听端口：远程文件浏览需反向驱动 watcher，用闭包延后取引用（watcher 在装配后才创建）。 */
  projectTreeWatcher: FileWatchPort
}

/**
 * Build the main-process service graph in one place. The factory receives only
 * boundary callbacks, so services remain independent of Electron globals and
 * the entrypoint can focus on lifecycle/window assembly.
 */
let agentHistoryServiceRef: ReturnType<typeof createAgentHistoryServiceBundle>
/** 远程网关在 Agent 服务之后才创建；审批/Agent 事件扇出先留委托。 */
let remoteGatewayServiceRef: RemoteGatewayService | null = null

export function createAppServices(options: AppServicesOptions) {
  // 设置页等推送型数据统一扇出到全部窗口；订阅生命周期由 renderer 自己控制。
  function sendToAllWindows(channel: string, payload?: unknown): void {
    for (const view of BrowserWindow.getAllWindows()) {
      if (view.isDestroyed() || view.webContents.isDestroyed()) continue
      if (typeof payload === 'undefined') view.webContents.send(channel)
      else view.webContents.send(channel, payload)
    }
  }

  const aiEnvironmentController = new AiEnvironmentController(
    options.getCapability,
    (capability) => {
      options.setCapability(capability)
      options.getProcessManager()?.updateCapability(capability)
    },
    options.loadConfig,
  )
  const gitService = createGitService({
    getDefaultWslDistro: () => options.getCapability()?.wslDistro || 'Ubuntu',
    getLocale: options.getLocale,
  })
  const runtimeService = createRuntimeService({
    getCapability: options.getCapability,
    getProcessManager: options.getProcessManager,
    aiEnvironmentController,
    emitRuntimeStateChanged: options.emitRuntimeStateChanged,
  })
  const processPortService = createProcessPortService({
    getCapability: options.getCapability,
    onInventoryChanged: (inventory) => sendToAllWindows(IPC.PROCESS_PORTS_CHANGED, inventory),
  })
  const aiCommitService = createAiCommitService({
    getMainWindow: options.getMainWindow,
    getDefaultWslDistro: () => options.getCapability()?.wslDistro || 'Ubuntu',
    aiEnvironmentController,
    getLocale: options.getLocale,
  })
  const aiConnectionService = createAiConnectionService()
  // 公共审批通道：任何来源的审批都经这里广播到所有窗口；窗口未聚焦时额外发系统通知。
  const approvalService = createApprovalService({
    emitEvent: (event) => {
      for (const view of BrowserWindow.getAllWindows()) {
        if (!view.isDestroyed()) view.webContents.send(IPC.APPROVAL_EVENT, event)
      }
      // 最后一个挂起审批处理完就停止任务栏闪烁；还有别的审批就继续闪。
      if (event.kind === 'resolved' && approvalService.list().length === 0) {
        const mainWindow = options.getMainWindow()
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(false)
      }
      // 同一扇出点转发给远程网关：按设备 Scope 裁剪后广播（§8.2）。
      remoteGatewayServiceRef?.handleApprovalEvent(event)
    },
    notifyRequest: (request) => {
      const mainWindow = options.getMainWindow()
      const windowAlive = Boolean(mainWindow && !mainWindow.isDestroyed())
      const focused = Boolean(windowAlive && mainWindow?.isFocused())
      const anyAppWindowFocused = Boolean(BrowserWindow.getFocusedWindow())
      const visible = Boolean(windowAlive && mainWindow?.isVisible())
      const minimized = Boolean(windowAlive && mainWindow?.isMinimized())
      // 窗口可见或最小化：闪任务栏等用户回来处理；隐藏到托盘时没有任务栏按钮，只能发系统通知。
      if (windowAlive && mainWindow && !focused && (visible || minimized)) mainWindow.flashFrame(true)
      // 内置 Agent 的审批/提问已作为钩子事件进入事件流，由桌面通知渠道统一处理（可在设置里开关/选事件），此处不再重复弹。
      if (request.source === 'local-agent') return
      const hiddenToTray = !windowAlive || (!visible && !minimized)
      if (!hiddenToTray || anyAppWindowFocused) return
      if (!Notification.isSupported()) return
      const locale = options.getLocale()
      const command = request.command.length > 140 ? `${request.command.slice(0, 140)}…` : request.command
      const keys =
        request.kind === 'question'
          ? { title: 'approval.notification.questionTitle', body: 'approval.notification.questionBody' }
          : request.kind === 'file-write'
            ? { title: 'approval.notification.fileWriteTitle', body: 'approval.notification.fileWriteBody' }
            : request.kind === 'browser-tab'
              ? { title: 'approval.notification.browserTabTitle', body: 'approval.notification.browserTabBody' }
              : { title: 'approval.notification.title', body: 'approval.notification.body' }
      const notification = new Notification({
        title: translateMain(locale, keys.title),
        body: translateMain(locale, keys.body, { command }),
        silent: false,
      })
      notification.on('click', () => {
        options.openApprovalTarget({ projectId: request.context?.projectId, threadId: request.context?.threadId })
      })
      notification.show()
    },
  })
  // 内置浏览器视图服务：面板、Agent 右 rail 与 Agent 工具共用同一批 WebContentsView。
  const localAgentConfigNow = () => normalizeLocalAgentConfig(options.loadConfig().localAgent ?? DEFAULT_LOCAL_AGENT_CONFIG)
  // Agent 视图的独立运行宿主：屏幕外、固定视口，不随主窗口/面板布局销毁。
  let browserAgentHealthRef: { getPageExecutionState: (tabId: string) => import('../../shared/browserAgent/types').BrowserPageExecutionState } | null = null
  const browserRuntimeHost = createBrowserRuntimeHost({
    getViewport: () => normalizeLocalAgentBrowserConfig(options.loadConfig().localAgent?.browser).runtimeViewport,
    getPageExecutionState: (tabId) => browserAgentHealthRef?.getPageExecutionState(tabId) ?? 'idle',
  })
  const browserRuntimeShutdown = createBrowserRuntimeShutdown(browserRuntimeHost)
  const browserPanelService = createBrowserPanelService({
    getMainWindow: options.getMainWindow,
    emitToRenderers: (channel, payload) => {
      for (const view of BrowserWindow.getAllWindows()) {
        if (!view.isDestroyed()) view.webContents.send(channel, payload)
      }
    },
    runtimeHost: browserRuntimeHost,
    getRuntimeViewport: () => normalizeLocalAgentBrowserConfig(options.loadConfig().localAgent?.browser).runtimeViewport,
    getContextMenuLabels: () => ({
      copy: translateMain(options.getLocale(), 'browserPageMenu.copy'),
      paste: translateMain(options.getLocale(), 'browserPageMenu.paste'),
    }),
    getProjectPath: (projectId) => {
      if (!projectId) return null
      return options.loadConfig().projects.find((item) => projectIdFromPath(item.path) === projectId)?.path ?? null
    },
    getDownloadDir: (record) => {
      if (record.owner !== 'agent' || !record.projectId) return null
      const threadId = record.threadId || record.scopeId || 'default'
      const dir = join(options.getLocalAgentDataRoot(), 'threads', record.projectId, threadId, 'downloads', record.id)
      try {
        mkdirSync(dir, { recursive: true })
      } catch {
        return null
      }
      return dir
    },
    getUserDownloadsDir: () => app.getPath('downloads'),
    isDownloadApprovalRequired: () => localAgentConfigNow().commandPolicy === 'ask',
    approveDownload: async (input) => {
      const decision = await approvalService.request({
        source: 'app-tool',
        kind: 'browser-download',
        command: input.filename,
        cwd: dirname(input.targetPath),
        timeoutSec: 0,
        context: {
          ...(input.record.projectId ? { projectId: input.record.projectId } : {}),
          ...(input.record.threadId ? { threadId: input.record.threadId } : {}),
          browserDownload: {
            owner: input.record.owner,
            filename: input.filename,
            url: input.url,
            origin: input.origin,
            ...(input.bytes !== undefined ? { bytes: input.bytes } : {}),
            targetPath: input.targetPath,
            remainingBytes: input.remainingBytes,
          },
        },
      })
      return decision.approved
    },
  })
  // 内置 Agent 浏览器：接管应用自身的 WebContentsView（CDP 桥），不再 spawn 外部 Edge。
  const browserAgentService = createBrowserAgentService({
    panel: browserPanelService,
    approvals: approvalService,
    runtimeHost: browserRuntimeHost,
    getConfig: () => normalizeLocalAgentBrowserConfig(options.loadConfig().localAgent?.browser),
    getCommandPolicy: () => localAgentConfigNow().commandPolicy,
    getRemoteDebuggingPort: options.getRemoteDebuggingPort,
    updateConfig: async (patch) => {
      const current = localAgentConfigNow()
      await options.updateConfig({ localAgent: { ...current, browser: normalizeLocalAgentBrowserConfig({ ...current.browser, ...patch }) } })
    },
    emitStatus: (status) => {
      for (const view of BrowserWindow.getAllWindows()) {
        if (!view.isDestroyed()) view.webContents.send(IPC.BROWSER_AGENT_STATUS, status)
      }
    },
  })
  browserAgentHealthRef = browserAgentService
  browserPanelService.onTabEvent((event) => browserAgentService.handlePanelEvent(event))
  // ACP Agent 的浏览器工具：经 MCP 注入，执行仍走同一套浏览器服务与审批闸。
  const browserMcpServer = createBrowserMcpServer({
    callTool: (input) => {
      if (input.name === 'ask_user') {
        const service = agentRuntimeServiceRef
        if (!service) return Promise.resolve({ ok: false, summary: 'Agent runtime is not ready.' })
        return service.askUserViaMcp(input.sessionRef?.() ?? null, input.args).then((result) => ({ ok: !result.isError, summary: result.text }))
      }
      return browserAgentService.executeTool({ name: input.name, args: input.args, projectId: input.projectId, projectPath: input.projectPath, scopeId: input.scopeId })
    },
    isEnabled: () => normalizeLocalAgentBrowserConfig(options.loadConfig().localAgent?.browser).enabled,
  })
  const packagedLocalAgentWorkerPath = join(process.resourcesPath, 'app.asar.unpacked', 'out', 'main', 'localAgentWorker.js')
  // Agent shell pool: persistent pwsh/WSL shells in the main process. Slots are
  // mirrored into the terminal collection; the worker only proxies commands.
  const shellPool = createShellPoolManager({
    emit: (event) => {
      for (const view of BrowserWindow.getAllWindows()) {
        if (!view.isDestroyed()) view.webContents.send(IPC.SHELL_POOL_EVENT, event)
      }
    },
  })
  // app 工具依赖需求/转录服务，服务创建顺序在其后：先留委托，装配完成后回填。
  let localAgentAppTools: LocalAgentAppToolExecutor | null = null
  // 内置 Agent 生命周期钩子转发到 Hook 网关；网关创建顺序在服务之后，同样先留委托。
  let localAgentHookSink: ((event: LocalAgentLifecycleHookEvent) => void) | null = null
  // Agent Runtime 门面在本地 Agent / transcript 之后创建；事件入口先留委托。
  let agentRuntimeServiceRef: AgentRuntimeService | null = null
  const localAgentService = createLocalAgentService({
    getUserDataPath: options.getUserDataPath,
    getLocalAgentDataRoot: options.getLocalAgentDataRoot,
    loadConfig: options.loadConfig,
    updateConfig: options.updateConfig,
    getWslDistro: () => options.getCapability()?.wslDistro || 'Ubuntu',
    workerPath: app.isPackaged && existsSync(packagedLocalAgentWorkerPath) ? packagedLocalAgentWorkerPath : join(__dirname, 'localAgentWorker.js'),
    approvals: approvalService,
    appTools: {
      execute: (input) => (localAgentAppTools ? localAgentAppTools.execute(input) : Promise.resolve({ ok: false, summary: 'App tools are not ready yet.', error: 'App tools are not ready yet.', code: 'APP_TOOLS_NOT_READY' })),
    },
    runCommand: async (request, signal) => {
      const pooled = await shellPool.run({ ...request, signal })
      if (pooled) return pooled
      return await runProjectCommand({
        projectPath: request.projectPath,
        command: request.command,
        cwdAbsolute: request.cwdAbsolute,
        timeoutSec: request.timeoutSec,
        signal,
        wslDistro: request.wslDistro,
        preferredShell: request.preferredShell,
      })
    },
    warmShell: (projectId, projectPath, wslDistro, preferredShell) => shellPool.warm({ projectId, projectPath, wslDistro, preferredShell }),
    releaseShells: (projectId) => shellPool.releaseProject(projectId),
    getLocale: options.getLocale,
    // 停用内置 Agent 只回收 worker 与预热 shell；浏览器标签是用户可见资源，不在这里销毁。
    releaseBackgroundResources: () => undefined,
    onLifecycleEvent: (event) => localAgentHookSink?.(event),
    emitEvent: (event) => {
      // 统一会话模型：本机 Agent 的实时事件归一后落进 Agent Runtime 事件存储。
      void agentRuntimeServiceRef?.ingestNativeEvent(event).catch(() => undefined)
      // 压缩进度 / 重连 / 命令规则候选不属于 Thread 归约，走统一广播的 native-signal。
      if (event.kind === 'compress-progress') {
        agentRuntimeServiceRef?.publishNativeSignal({ kind: 'compress-progress', projectId: event.projectId, threadId: event.threadId, content: event.content })
      } else if (event.kind === 'retry') {
        agentRuntimeServiceRef?.publishNativeSignal({
          kind: 'retry',
          projectId: event.projectId,
          threadId: event.threadId ?? event.runId,
          runId: event.runId,
          attempt: event.attempt,
          maxRetries: event.maxRetries,
          delayMs: event.delayMs,
          errorCode: event.errorCode,
        })
      } else if (event.kind === 'command-rules-suggested') {
        agentRuntimeServiceRef?.publishNativeSignal({ kind: 'command-rules-suggested', projectId: event.projectId, runId: event.runId, ...(event.threadId ? { threadId: event.threadId } : {}), item: event.item })
      }
    },
  })
  // CLI Agent transcript 服务：只读增量监听 + Hook 归属，供手机端可视化。
  // 需在 RemoteGatewayService 之前创建，远程层要注入它的只读查询口径。
  const cliConfig = options.loadConfig().cliTranscript
  const cliTranscriptService = new CliTranscriptService({
    cursorPath: join(options.getUserDataPath(), 'cli-transcript-cursors.json'),
    useHookAttribution: cliConfig?.useHookAttribution ?? true,
    pollIntervalMs: cliConfig?.pollIntervalMs,
  })
  if (cliConfig?.enabled !== false) cliTranscriptService.start()

  // Agent Runtime 门面：统一列表/快照/发送/审批/调试；native 与 transcript 作为 Adapter 接入，
  // ACP Agent（Qoder CN / CodeBuddy）在本机安装并通过 probe 后可用。
  const getProjectPathById = (projectId: string | null): string | null => {
    if (!projectId) return null
    return options.loadConfig().projects.find((item) => projectIdFromPath(item.path) === projectId)?.path ?? null
  }
  // Host 写入排除（D9）：复用本地 Agent 的 isWritablePath 与项目级排除规则，只作用于写。
  const isPathWriteExcluded = (absolutePath: string): boolean => {
    const target = absolutePath.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (!target) return false
    const config = options.loadConfig()
    let project: (typeof config.projects)[number] | null = null
    let rootKey = ''
    for (const item of config.projects ?? []) {
      if (typeof item.path !== 'string' || !item.path) continue
      const key = item.path.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      if (!key || (target !== key && !target.startsWith(`${key}/`))) continue
      if (!project || key.length > rootKey.length) {
        project = item
        rootKey = key
      }
    }
    // 项目外不做排除：由审批通道兜底。
    if (!project) return false
    const relative = absolutePath.trim().replace(/\\/g, '/').replace(/\/+$/, '').slice(rootKey.length).replace(/^\/+/, '')
    const configured = config.codeFileExclusions
    if (configured) {
      const writable = isWritablePath(relative, { directories: configured.directories, files: configured.files })
      if (!writable.writable) return true
    }
    return resolveProjectPathExclusion(relative, project.codeFileExclusions).excluded
  }
  const resolveRuntimeEnv = (projectId: string | null) => {
    const projectPath = getProjectPathById(projectId)
    const normalized = (projectPath ?? '').replace(/\\/g, '/')
    const wsl = normalized.match(/^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)/i)
    if (wsl) return { kind: 'wsl' as const, distro: wsl[1] }
    return { kind: 'windows' as const }
  }
  // 自定义 ACP Agent 以 userData/agent_servers.json 为唯一事实来源：文件手改后热重载，
  // 旧版 config.agentRuntime.acpAgents 只在文件缺失时迁移一次。
  // 内置 Agent 也落这个文件：默认模式写 default_config_options.mode，全应用一份，旧对话同样套用。
  const builtinAcpAgentDefaults = DEFAULT_ACP_DESCRIPTORS.map((descriptor) => ({
    agentId: descriptor.agentId,
    label: descriptor.label,
    command: descriptor.command,
    ...(descriptor.args ? { args: descriptor.args } : {}),
    defaultModeId: descriptor.defaultModeId ?? 'auto',
  }))
  const customAcpAgentsStore = new CustomAcpAgentsStore({
    filePath: join(options.getUserDataPath(), 'agent_servers.json'),
    legacyAgents: () => options.loadConfig().agentRuntime?.acpAgents ?? [],
    builtinAgents: () => builtinAcpAgentDefaults,
    onChanged: (origin) => {
      agentRuntimeServiceRef?.refreshAcpAdapters()
      if (origin === 'external') sendToAllWindows(IPC.AGENT_RUNTIME_AGENTS_CHANGED)
    },
  })
  const { migrated: legacyAcpAgentsMigrated } = customAcpAgentsStore.init()
  if (legacyAcpAgentsMigrated) void options.updateConfig({ agentRuntime: { acpAgents: [] } }).catch(() => undefined)
  const agentRuntimeService = new AgentRuntimeService({
    eventsRootDir: join(options.getUserDataPath(), 'agent-runtime', 'sessions'),
    // ACP 通信日志默认关闭；只有显式开启时才创建落盘器，生产零内存/CPU 开销。
    ...(options.loadConfig().agentRuntime?.acpTraceLog === true ? { acpLogFilePath: join(options.getUserDataPath(), 'agent-runtime', 'acp-trace.jsonl') } : {}),
    backupsDir: join(options.getUserDataPath(), 'agent-runtime', 'backups'),
    getEnv: (projectId) => resolveRuntimeEnv(projectId),
    getProjectPath: getProjectPathById,
    listProjectPaths: () => options.loadConfig().projects.map((item) => item.path),
    isPathWriteExcluded,
    emit: (payload) => {
      sendToAllWindows(IPC.AGENT_RUNTIME_EVENT, payload)
      // 统一会话事件同时扇出到远程网关：按会话订阅精确投递，避免广播全量正文。
      remoteGatewayServiceRef?.handleAgentRuntimeBroadcast(payload)
    },
    // ACP 每连接并发会话数：设置变更立即对后续派发生效，不需要重启进程。
    acpSessionConcurrency: () => options.loadConfig().agentRuntime?.acpConcurrency ?? DEFAULT_ACP_SESSION_CONCURRENCY,
    // ACP 总开关：关闭时 service 不再建 adapter，并释放现有连接；实时读取配置。
    acpEnabled: () => options.loadConfig().agentRuntime?.acpEnabled !== false,
    browserMcp: browserMcpServer,
    // 内置 Agent 固定在前，用户自定义配置只追加；描述符读文件缓存，保存/手改后即时生效。
    // 内置的默认模式来自同一个 agent_servers.json，手改文件也能直接改默认行为。
    acpDescriptors: () => [
      ...DEFAULT_ACP_DESCRIPTORS.map((descriptor) => {
        const defaultModeId = customAcpAgentsStore.builtinDefaultMode(descriptor.agentId) ?? descriptor.defaultModeId
        return defaultModeId ? { ...descriptor, defaultModeId } : descriptor
      }),
      ...buildCustomAcpDescriptors(customAcpAgentsStore.snapshot().agents),
    ],
    // 切换模式即写回文件的 default_config_options.mode：内置与自定义共用同一份全局默认。
    onAcpModeChanged: (agentId, modeId) => customAcpAgentsStore.setDefaultMode(agentId, modeId),
    native: {
      source: {
        listRuns: (projectId) => localAgentService.listRuns(projectId),
        getThread: (projectId, threadId) => localAgentService.getThread(projectId, threadId),
        listArchivedThreads: (projectId) => localAgentService.listArchivedThreads(projectId),
        startRun: (request) => localAgentService.startRun(request),
        steerRun: (projectId, runId, input) => localAgentService.steerRun(projectId, runId, input),
        cancelRun: (projectId, runId) => localAgentService.cancelRun(projectId, runId),
        renameThread: (projectId, threadId, title) => localAgentService.renameThread(projectId, threadId, title),
        setThreadArchived: (projectId, threadId, archived) => localAgentService.setThreadArchived(projectId, threadId, archived),
        listQueued: async (projectId) => localAgentService.listQueued(projectId),
        listQueuedDetails: (projectId) => localAgentService.listQueuedDetails(projectId),
        removeQueued: (projectId, runId) => localAgentService.removeQueued(projectId, runId),
        promoteQueued: (projectId, runId) => localAgentService.promoteQueued(projectId, runId),
        reorderQueued: (projectId, runId, targetRunId) => localAgentService.reorderQueued(projectId, runId, targetRunId),
        retryQueued: (projectId, runId) => localAgentService.retryQueued(projectId, runId),
        undoRun: (projectId, runId) => localAgentService.undoRun(projectId, runId),
        compressContext: (projectId, threadId) => localAgentService.compressContext({ projectId, threadId }),
        getThreadPromptStatus: (projectId, threadId) => localAgentService.getThreadPromptStatus(projectId, threadId),
        getRunContext: (projectId, runId) => localAgentService.getRunContext(projectId, runId),
        getChangeDiff: (projectId, firstRunId, firstSeq, lastRunId, lastSeq) => localAgentService.getChangeDiff(projectId, firstRunId, firstSeq, lastRunId, lastSeq),
        previewCheckpoint: (projectId, runId) => localAgentService.previewCheckpoint(projectId, runId),
        restoreCheckpoint: (projectId, runId, paths, removeUntracked) => localAgentService.restoreCheckpoint(projectId, runId, paths, removeUntracked),
        listCommandRules: (projectId) => localAgentService.listCommandRules(projectId),
        addCommandRules: (projectId, rules) => localAgentService.addCommandRules(projectId, rules),
        removeCommandRule: (projectId, pattern) => localAgentService.removeCommandRule(projectId, pattern),
        getStoragePaths: (projectId, threadId) => localAgentService.getStoragePaths(projectId, threadId),
        deleteThread: (projectId, threadId) => localAgentService.deleteThread(projectId, threadId),
        deleteRun: (projectId, runId) => localAgentService.deleteRun(projectId, runId),
        readSubagentTranscript: (filePath) => localAgentService.readSubagentTranscript(filePath),
      },
      resolveModelId: () => {
        const agentConfig = normalizeLocalAgentConfig(options.loadConfig().localAgent)
        const enabled = agentConfig.models.filter((model) => model.enabled !== false)
        return enabled.find((model) => model.id === agentConfig.activeModelId)?.id ?? enabled[0]?.id ?? ''
      },
      // 会话花费随目录下发：手机列表不再自己维护计价，只看桌面算好的两种币种。
      resolveThreadSpend: (runs) => {
        const resolve = createLocalAgentPricingResolver(normalizeLocalAgentConfig(options.loadConfig().localAgent))
        const spend: { CNY?: number; USD?: number } = {}
        for (const currency of ['CNY', 'USD'] as const) {
          const estimate = computeLocalAgentRunsSpend(runs, resolve, currency)
          if (estimate.pricedCalls > 0) spend[currency] = Math.round(estimate.amount * 10_000) / 10_000
        }
        return spend.CNY === undefined && spend.USD === undefined ? undefined : spend
      },
    },
    transcript: {
      listSessions: (projectId) => cliTranscriptService.listSessions(projectId),
      getSessionHistory: (sessionId, before, limit) => cliTranscriptService.getSessionHistory(sessionId, before, limit),
    },
    approvals: {
      // ACP 权限：remember 且请求仍带 allow-always 才算会话内「始终允许」；
      // 危险请求的 allow-always 已在 HostPermissionService 侧过滤，这里自然回落 allow-once。
      permission: async (request) => {
        const cwd = getProjectPathById(request.sessionRef.projectId) ?? ''
        const approvalId = permissionApprovalId(request.sessionRef, request.requestId)
        const decision = await approvalService.request({
          ...(approvalId ? { id: approvalId } : {}),
          source: 'cli',
          kind: 'command',
          command: request.title,
          cwd,
          timeoutSec: 0,
          expiresAt: approvalExpiresAt(),
          context: { ...(request.sessionRef.projectId ? { projectId: request.sessionRef.projectId } : {}), sessionRef: request.sessionRef },
        })
        if (!decision.approved) return { outcome: 'reject-once' }
        const allowAlways = request.options.find((option) => option.kind === 'allow-always')
        if (decision.remember && allowAlways) return { outcome: 'allow-always', optionId: allowAlways.optionId }
        const allowOnce = request.options.find((option) => option.kind === 'allow-once')
        return { outcome: 'allow-once', optionId: allowOnce?.optionId ?? request.options[0]?.optionId }
      },
      host: async (input) => {
        const sessionRef = input.sessionRef
        // 稳定 id：取消 / 断线时按会话前缀回收；没有会话归属时退回随机 id。
        const approvalId = hostApprovalId(sessionRef, input.operation)
        const decision = await approvalService.request({
          ...(approvalId ? { id: approvalId } : {}),
          source: 'cli',
          kind: input.operation === 'fs-write' ? 'file-write' : 'command',
          command: input.title,
          cwd: input.cwd,
          timeoutSec: 0,
          expiresAt: approvalExpiresAt(),
          ...(sessionRef || input.operation === 'fs-write'
            ? {
                context: {
                  ...(sessionRef ? { sessionRef, ...(sessionRef.projectId ? { projectId: sessionRef.projectId } : {}) } : {}),
                  ...(input.operation === 'fs-write' ? { fileOperation: 'write' as const } : {}),
                  ...(input.permanent ? { permanent: true } : {}),
                },
              }
            : {}),
        })
        return decision.approved
      },
      // ask_user：经统一审批通道弹出一题一题的提问卡（与 native agent 同款 UI）。
      question: async ({ sessionRef, questions }) => {
        const decision = await approvalService.request({
          source: 'cli',
          kind: 'question',
          command: questions.map((item) => item.question).join(' / '),
          cwd: '',
          timeoutSec: 0,
          expiresAt: approvalExpiresAt(),
          context: { sessionRef },
          questions,
        })
        if (!decision.approved) return null
        return { approved: true, remember: decision.remember, answers: decision.answers, supplement: decision.supplement }
      },
      // 取消 / 关闭 / 断线：只收起该会话的挂起审批，重连后旧卡片不可用。
      discardSession: (sessionRef) => {
        discardSessionApprovals(approvalService, sessionRef)
      },
    },
    openUrl: async (url) => {
      await shell.openExternal(url)
    },
    now: () => Date.now(),
  })
  agentRuntimeServiceRef = agentRuntimeService

  remoteGatewayServiceRef = new RemoteGatewayService({
    userDataPath: options.getUserDataPath(),
    loadConfig: options.loadConfig,
    updateConfig: options.updateConfig,
    approvals: approvalService,
    localAgent: localAgentService,
    safeStorage,
    appVersion: app.getVersion(),
    // 文件浏览订阅要能反向挂/退桌面 watcher；闭包延后取值，watcher 在装配完成后才存在。
    watchPort: options.projectTreeWatcher,
    // Git / 运行任务只给读口径：远程层不需要也不应该拿到任何写方法。
    git: { readGitRepositorySnapshot: gitService.readGitRepositorySnapshot },
    runTasks: {
      getConfig: (projectPath) => options.getRunTaskService()?.getConfig(projectPath) ?? { config: null },
      getState: (projectId) => options.getRunTaskService()?.getState(projectId) ?? null,
      getTaskOutput: (projectId, taskId) => options.getRunTaskService()?.getTaskOutput(projectId, taskId) ?? '',
    },
    agentRuntime: agentRuntimeService,
    emitRendererEvent: (event) => {
      for (const view of BrowserWindow.getAllWindows()) {
        if (!view.isDestroyed()) view.webContents.send(IPC.REMOTE_GATEWAY_EVENT, event)
      }
    },
  })
  const remoteGatewayService = remoteGatewayServiceRef
  // CLI transcript 增量统一喂 Agent Runtime：手机与桌面都从统一事件流取正文。
  cliTranscriptService.setMessageSink((sessionId, messages) => {
    agentRuntimeServiceRef?.ingestTranscriptMessages(sessionId, messages)
  })
  // 代码引用快照：转录引用定格用的对象库 + 后台回填队列（数据落在 userData，不进用户仓库）。
  const codeSnapshotService = createCodeSnapshotService({
    getProjectPathById,
    gitBaseline: createGitBaselineReader({ getDefaultWslDistro: () => options.getCapability()?.wslDistro || 'Ubuntu' }),
  })
  const transcriptService = createTranscriptService({
    repository: createTranscriptRepository({
      // 转录删掉后引用就没主人了：回收该会话的记录与随之孤立的对象（删除项目不挂这里，留给用户决定）。
      onSessionDeleted: (projectId, sessionId) => {
        void codeSnapshotService.pruneSession(projectId, sessionId).catch(() => undefined)
      },
    }),
    getProjectIdByPath: (projectPath) => {
      const normalizedTarget = normalizeTranscriptProjectPath(path.resolve(projectPath))
      const project = options.loadConfig().projects.find((item) => normalizeTranscriptProjectPath(path.resolve(item.path)) === normalizedTarget)
      return project ? projectIdFromPath(project.path) : null
    },
    getProjectPathById,
    listProjects: () => options.loadConfig().projects.map((item) => ({ projectId: projectIdFromPath(item.path), projectPath: item.path })),
    onProjectFileSession: (session) => {
      // 扫描只登记待抓引用，真正读盘在后台队列里发生（不同步抓、不阻塞扫描）。
      codeSnapshotService.seedSession({ projectId: session.projectId, sessionId: session.id, sourceType: session.sourceType, references: session.references })
    },
  })
  const feishuNotifier = new FeishuNotifier({
    getConfig: () => options.loadConfig().agentHooks,
    getLocale: () => options.loadConfig().locale,
  })
  // 桌面通知器：与飞书并列，同为钩子事件流的消费者；本地 Agent 生命周期事件（含审批/提问）经此渠道弹系统通知。
  const desktopNotifier = new DesktopNotifier({
    getConfig: () => options.loadConfig().agentHooks,
    getLocale: () => options.loadConfig().locale,
    showNotification: (payload: DesktopNotifyPayload) => {
      const mainWindow = options.getMainWindow()
      const windowAlive = Boolean(mainWindow && !mainWindow.isDestroyed())
      const visible = Boolean(windowAlive && mainWindow?.isVisible())
      const minimized = Boolean(windowAlive && mainWindow?.isMinimized())
      // 与原审批 toast 一致：仅在前台无聚焦窗口且主窗口隐藏到托盘时弹通知，其余场景靠任务栏闪烁。
      if (BrowserWindow.getFocusedWindow()) return
      if (visible || minimized) return
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: payload.title, body: payload.body, silent: false })
      notification.on('click', () => options.openApprovalTarget({ projectId: payload.target?.projectId, threadId: payload.target?.threadId }))
      notification.show()
    },
  })
  const transcriptShareService = createTranscriptShareService()
  const requirementService = createRequirementService({
    repository: createRequirementRepository(),
    getProjectPathById,
    listProjects: () => options.loadConfig().projects.map((item) => ({ projectId: projectIdFromPath(item.path), projectPath: item.path })),
    loadConfig: () => options.loadConfig(),
    // Same delivery chain as the agent-history handoff: the requirement file is
    // the context package, so the prompt only has to point the agent at it.
    startTargetRuntime: async (input) => {
      const target = options.loadConfig().projects.find((item) => projectIdFromPath(item.path) === input.projectId)
      if (!target) return false
      // 命中拉起模板就按模板组装（含既有的自动授权参数）；带 flag 的长命令等自定义值维持旧链路原样执行。
      const template = resolveAgentLaunchTemplate(input.agent, agentHistoryServiceRef.providers)
      // 只有三家内置 CLI 属于 CliTool；其余 provider 省略 cli，避免在 runtime 侧被归一成 claude。
      const cli = template ? agentLaunchCli(template) : isCliTool(input.agent) ? input.agent : undefined
      const profile: AiRuntimeProfile = template
        ? buildAgentLaunchProfile(template, { prompt: input.initialPrompt, autoApprove: true }, { id: 'requirement-dispatch', name: 'Requirement Dispatch' })
        : {
            id: 'requirement-dispatch',
            name: 'Requirement Dispatch',
            kind: 'native',
            mode: 'inherit',
            ...(cli ? { cli } : {}),
            command: input.agent,
            args: [input.initialPrompt],
            env: {},
            passProjectPath: false,
          }
      return runtimeService.startRuntime(input.projectId, target.path, profile, cli)
    },
    // Built-in agent dispatch: starts a local run instead of an external CLI, so the
    // renderer can bind the requirement to a real chat id (no handoff file involved).
    startLocalAgentRun: async (input) => {
      const localConfig = normalizeLocalAgentConfig(options.loadConfig().localAgent ?? DEFAULT_LOCAL_AGENT_CONFIG)
      const modelId = input.modelId || localConfig.activeModelId || localConfig.models.find((model) => model.enabled !== false)?.id || ''
      const result = await localAgentService.startRun({ projectId: input.projectId, threadId: input.threadId, modelId, prompt: input.prompt })
      return result.ok ? { ok: true, threadId: result.threadId } : { ok: false, error: result.error }
    },
    emitFilesChanged: (projectId) => {
      options.getMainWindow()?.webContents.send(IPC.REQUIREMENT_FILES_CHANGED, { projectId })
    },
  })
  localAgentAppTools = createLocalAgentAppToolExecutor({
    gitService,
    requirementService,
    transcriptService,
    browserAgent: browserAgentService,
    threadTitles: {
      applyThreadTitle: (input) => localAgentService.applyThreadTitle(input.projectId, input.threadId, input.title, { locked: input.locked }),
    },
    runTasks: {
      listTasks: (projectId, projectPath) => {
        const service = options.getRunTaskService()
        if (!service) return { tasks: [], fromConfig: false }
        const config = service.getConfig(projectPath).config
        const project = options.loadConfig().projects.find((item) => projectIdFromPath(item.path) === projectId)
        const effective = getEffectiveRunTasks(project ?? { command: '' }, config)
        return { tasks: effective.tasks.map((entry) => entry.task), fromConfig: effective.fromConfig }
      },
      start: async (projectId, projectPath, task) => {
        const service = options.getRunTaskService()
        return service ? await service.start(projectId, projectPath, task) : false
      },
      stop: async (projectId, taskId) => {
        const service = options.getRunTaskService()
        return service ? await service.stop(projectId, taskId) : false
      },
      getState: (projectId) => options.getRunTaskService()?.getState(projectId) ?? null,
      getTaskOutput: (projectId, taskId) => options.getRunTaskService()?.getTaskOutput(projectId, taskId) ?? '',
    },
  })
  const learningService = createLearningService({
    repository: createLearningRepository(),
    getLocale: () => options.resolveLocale(options.loadConfig().locale),
  })
  const skillService = createSkillService({ repository: createSkillRepository() })
  const browserAiService = createBrowserAiService({
    repository: createDefaultBrowserAiRepository({
      loadConfig: () => options.loadConfig().browserAi,
      saveConfig: async (config) => {
        const saved = await options.updateConfig({ browserAi: config })
        if (!saved.browserAi) throw new Error('Browser AI configuration was not persisted.')
        return saved.browserAi
      },
      getRecordsRootPath: () => path.join(options.getUserDataPath(), 'browser-ai'),
    }),
    getUserDataPath: options.getUserDataPath,
    launchConfig: (config) => ({ ...config, headless: config.learningHeadless }),
    learningService,
    emitProgress: (event) => {
      options.getMainWindow()?.webContents.send(IPC.BROWSER_AI_PROGRESS, event)
    },
    emitSnapshot: (snapshot) => sendToAllWindows(IPC.BROWSER_AI_SNAPSHOT_CHANGED, snapshot),
  })
  const browserScreenshotAiService = createBrowserAiService({
    repository: createDefaultBrowserAiRepository({
      loadConfig: () => options.loadConfig().browserAi,
      saveConfig: async (config) => config,
      getRecordsRootPath: () => path.join(options.getUserDataPath(), 'browser-ai'),
    }),
    getUserDataPath: options.getUserDataPath,
    profileName: 'screenshot-edge-profile',
    launchConfig: (config) => config,
    learningService,
    emitProgress: () => undefined,
  })
  const browserScreenshotService = createBrowserScreenshotService({
    browserAiService: browserScreenshotAiService,
    openViewer: options.openBrowserScreenshotViewer,
    openCaptureWindow: options.openBrowserScreenshotWindow,
    getCaptureControlLabels: () => ({
      triggerLabel: translateMain(options.getLocale(), 'browserScreenshot.triggerLabel'),
      fixedPolicy: translateMain(options.getLocale(), 'browserScreenshot.fixedPolicy'),
      keepFixed: translateMain(options.getLocale(), 'browserScreenshot.keepFixed'),
      hideFixed: translateMain(options.getLocale(), 'browserScreenshot.hideFixed'),
      chooseContainer: translateMain(options.getLocale(), 'browserScreenshot.chooseContainer'),
      chooseElements: translateMain(options.getLocale(), 'browserScreenshot.chooseElements'),
      markElement: translateMain(options.getLocale(), 'browserScreenshot.markElement'),
      cancelMark: translateMain(options.getLocale(), 'browserScreenshot.cancelMark'),
      cancelAction: translateMain(options.getLocale(), 'browserScreenshot.cancelAction'),
      viewMarked: translateMain(options.getLocale(), 'browserScreenshot.viewMarked'),
      editMarked: translateMain(options.getLocale(), 'browserScreenshot.editMarked'),
      lastAppearance: translateMain(options.getLocale(), 'browserScreenshot.lastAppearance'),
      firstAppearance: translateMain(options.getLocale(), 'browserScreenshot.firstAppearance'),
      alwaysHide: translateMain(options.getLocale(), 'browserScreenshot.alwaysHide'),
      confirmElements: translateMain(options.getLocale(), 'browserScreenshot.confirmElements'),
      cancelSelection: translateMain(options.getLocale(), 'browserScreenshot.cancelSelection'),
      markedSummary: translateMain(options.getLocale(), 'browserScreenshot.markedSummary'),
      fullPage: translateMain(options.getLocale(), 'browserScreenshot.fullPage'),
      selectArea: translateMain(options.getLocale(), 'browserScreenshot.selectArea'),
    }),
    emitProgress: (event) => {
      options.getMainWindow()?.webContents.send(IPC.BROWSER_SCREENSHOT_PROGRESS, event)
      options.getBrowserScreenshotWindow()?.webContents.send(IPC.BROWSER_SCREENSHOT_PROGRESS, event)
    },
    emitTargetsChanged: (targets) => {
      options.getMainWindow()?.webContents.send(IPC.BROWSER_SCREENSHOT_TARGETS_CHANGED, targets)
      options.getBrowserScreenshotWindow()?.webContents.send(IPC.BROWSER_SCREENSHOT_TARGETS_CHANGED, targets)
    },
    setCaptureWindowVisible: (visible) => {
      const window = options.getBrowserScreenshotWindow()
      if (!window || window.isDestroyed()) return
      if (visible) {
        // Keep the captured browser page in the foreground. Some pages defer
        // scroll-driven painting while their window is blurred or occluded.
        window.showInactive()
      } else {
        window.hide()
      }
    },
    saveFile: async (pngBase64, suggestedName) => {
      const saveOptions = {
        defaultPath: suggestedName,
        filters: [{ name: 'PNG image', extensions: ['png'] }],
      }
      const window = options.getMainWindow()
      const result = window ? await dialog.showSaveDialog(window, saveOptions) : await dialog.showSaveDialog(saveOptions)
      if (result.canceled || !result.filePath) return false
      await writeFile(result.filePath, Buffer.from(pngBase64, 'base64'))
      return true
    },
    openFile: async (pngBase64, suggestedName) => {
      const directory = join(app.getPath('temp'), 'ide-electron-browser-screenshots')
      await mkdir(directory, { recursive: true })
      const filePath = join(directory, `${Date.now()}-${suggestedName.replace(/[\\/:*?"<>|]+/g, '_')}`)
      await writeFile(filePath, Buffer.from(pngBase64, 'base64'))
      const error = await shell.openPath(filePath)
      if (error) throw new Error(error)
      setTimeout(
        () => {
          void import('node:fs/promises').then(({ unlink }) => unlink(filePath).catch(() => undefined))
        },
        24 * 60 * 60 * 1_000,
      )
      return true
    },
  })
  // 本地整页截图：对预览 webview 的 guest WebContents 执行，不依赖外部浏览器。
  const previewPageCaptureService = createPreviewPageCaptureService({
    emitProgress: (event) => {
      options.getMainWindow()?.webContents.send(IPC.BROWSER_SCREENSHOT_PROGRESS, event)
    },
  })
  const aiGatewayService = createAiGatewayService({
    getCapability: options.getCapability,
    isLogCaptureEnabled: () => options.loadConfig().agentLogs?.enabled !== false,
    onStatusChanged: (status) => sendToAllWindows(IPC.AI_GATEWAY_STATUS_CHANGED, status),
    onLogsChanged: () => sendToAllWindows(IPC.AGENT_LOGS_CHANGED),
  })
  const agentHookGateway = new AgentHookGateway({
    getConfig: () => options.loadConfig().agentHooks,
    isLogCaptureEnabled: () => options.loadConfig().agentLogs?.enabled !== false,
    onLogsChanged: () => sendToAllWindows(IPC.AGENT_LOGS_CHANGED),
    onEvent: (event) => {
      options.getMainWindow()?.webContents.send(IPC.AGENT_HOOK_EVENT, event)
      cliTranscriptService.handleHookEvent(event)
      void feishuNotifier.notifyIfNeeded(event).catch(() => undefined)
      desktopNotifier.notifyIfNeeded(event)
    },
    listProjects: () => listTranscriptImportProjects(),
    onTranscriptImport: async (payload) => {
      const imported = await transcriptService.importExternalTranscript(payload)
      options.emitTranscriptImported(imported)
      return imported
    },
    // dev 读仓库根 skills/...，packaged 读 resources/skills/...（随 extraResources 打包），读取失败时网关用内置兜底指令。
    transcriptSkillFileProvider: () => readTranscriptImportSkillFile([resolveAppResourcePath('skills', 'transcript-import', 'SKILL.md')]),
  })
  localAgentHookSink = (event) => {
    const spec = mapLocalAgentLifecycleEvent(event)
    if (spec) agentHookGateway.emitLocalEvent(spec)
  }
  const agentLogService = createAgentLogService({
    getAiGatewayLogs: () => aiGatewayService.getRecentLogDetails(),
    getAgentHookLogs: () => agentHookGateway.getRecentLogDetails(),
    clearAiGatewayLogs: () => aiGatewayService.clearRecentLogs(),
    clearAgentHookLogs: () => agentHookGateway.clearRecentLogs(),
  })
  // 日历基础服务：同步查询 + 内置回退；不知道 Updater 的存在，任何网络状态下行为一致。
  const calendarService = createCalendarService({
    getUserDataDir: () => app.getPath('userData'),
    now: () => new Date(),
    readBuiltin: readBuiltinYearCalendar,
  })
  const quickActionService = createQuickActionService({
    loadConfig: options.loadConfig,
    updateConfig: options.updateConfig,
    getRunTaskService: options.getRunTaskService,
    validateProjectPath: (projectPath) => {
      const target = path.resolve(projectPath)
      return options.loadConfig().projects.some((project) => path.resolve(project.path) === target) && existsSync(target)
    },
    navigateMainWindow: options.navigateMainWindow,
    ensureWindowVisible: options.ensureWindowVisible,
    hasMainWindow: () => {
      const window = options.getMainWindow()
      return Boolean(window && !window.isDestroyed())
    },
    openPath: (target) => shell.openPath(target),
    openExternal: (url) => shell.openExternal(url),
    randomUUID: () => randomUUID(),
    isWorkday: (date) => calendarService.isWorkday(date),
    now: () => new Date(),
    desktopShortcuts: process.platform === 'win32' ? createQuickActionDesktopShortcuts() : undefined,
  })
  // 定时执行结果通知（D9）：成功与重试耗尽失败均发系统通知；点击聚焦主窗口。
  // Windows packaged 已设 appUserModelId（index.ts）；不支持时静默跳过。
  const notifyQuickActionRun = (event: QuickActionScheduleNotifyEvent) => {
    if (!Notification.isSupported()) return
    const locale = options.getLocale()
    const title = translateMain(locale, event.kind === 'success' ? 'quickActions.notification.runTitle' : 'quickActions.notification.failedTitle')
    const body = translateMain(locale, event.kind === 'success' ? 'quickActions.notification.runBody' : 'quickActions.notification.failedBody', { name: event.actionName, time: event.time, error: event.error ?? '' })
    const notification = new Notification({ title, body })
    notification.on('click', () => options.getMainWindow()?.focus())
    notification.show()
  }
  const quickActionScheduler = createQuickActionScheduler({
    getScheduledActions: () => quickActionService.readActions(),
    execute: (id) => quickActionService.execute({ id }, { silent: true }),
    setScheduleRunStamp: (id, stamp) => quickActionService.setScheduleRunStamp(id, stamp),
    isWorkday: (date) => calendarService.isWorkday(date),
    notify: notifyQuickActionRun,
    now: () => new Date(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle),
  })
  // 日历数据低频更新（§7）：持久化限频 + 一次性本地定时器 + 失败退避 + 原子替换。
  // HTTP/文件/定时器一律经 deps 注入封装；更新失败不影响日期查询与定时任务。
  const calendarUpdater = createCalendarUpdater({
    getStatePath: () => join(app.getPath('userData'), 'calendar', 'update-state.json'),
    getCacheDir: () => join(app.getPath('userData'), 'calendar', 'CN'),
    now: () => new Date(),
    fetchYear: async (url) => {
      // 固定 HTTPS 地址；15s 超时；响应体上限 1MB（超限按 error 处理）。
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
      const text = await response.text()
      if (Buffer.byteLength(text, 'utf8') > 1024 * 1024) {
        throw new Error('Upstream year payload exceeds the 1MB response limit.')
      }
      return { status: response.status, text }
    },
    readTextFile: async (target) => {
      try {
        return await readFile(target, 'utf8')
      } catch {
        return null
      }
    },
    // 同目录 tmp + rename；失败保留旧文件，不会出现半截年度文件。
    writeFileAtomic: async (target, text) => {
      await mkdir(dirname(target), { recursive: true })
      const temporary = `${target}.tmp`
      await writeFile(temporary, text, 'utf8')
      await rename(temporary, target)
    },
    getLocalYearDays: (year) => calendarService.getYearCalendar(year)?.days ?? null,
    onYearApplied: (year) => calendarService.reload(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle),
  })

  return {
    aiEnvironmentController,
    gitService,
    runtimeService,
    processPortService,
    aiCommitService,
    aiConnectionService,
    approvalService,
    remoteGatewayService,
    browserPanelService,
    browserRuntimeHost,
    browserRuntimeShutdown,
    shellPool,
    localAgentService,
    agentRuntimeService,
    customAcpAgentsStore,
    browserAgentService,
    transcriptService,
    requirementService,
    codeSnapshotService,
    feishuNotifier,
    transcriptShareService,
    learningService,
    skillService,
    browserAiService,
    browserScreenshotAiService,
    browserScreenshotService,
    previewPageCaptureService,
    aiGatewayService,
    agentHookGateway,
    cliTranscriptService,
    agentLogService,
    quickActionService,
    quickActionScheduler,
    calendarService,
    calendarUpdater,
    agentHistoryService: (agentHistoryServiceRef = (() => {
      const bundle = createAgentHistoryServiceBundle({
        loadConfig: options.loadConfig,
        getCacheDbPath: () => join(app.getPath('userData'), 'agent-history', 'cache.db'),
      })
      // Stage 8: declarative providers from userData (validated strictly; no code execution).
      const dynamic = loadDynamicProviders(app.getPath('userData'), {
        getHomeDir: () => homedir(),
        getWslHomeDir: async () => null,
      })
      for (const provider of dynamic.providers) bundle.providers.registerDynamic(provider)
      return bundle
    })()).service,
    agentHistoryFulltext: createFulltextSearchService({
      loadConfig: options.loadConfig,
      cache: agentHistoryServiceRef.cache,
      dataSourceRegistry: agentHistoryServiceRef.dataSourceRegistry,
      getDefaultWslDistro: () => 'Ubuntu',
    }),
    agentHistoryHandoff: createAgentHistoryHandoffService({
      loadConfig: options.loadConfig,
      cache: agentHistoryServiceRef.cache,
      // 原始诉求（源会话第一条用户消息）从全文读取链路拿，provider 不支持时返回 null 由摘要层降级。
      readOpeningUserMessage: (input) => agentHistoryServiceRef.service.readOpeningUserMessage(input),
      // 「完整版」复制包：同一道 provider 全文读取闸，读不到时由 handoff 层退回摘要并写明。
      readFullTranscript: (input) => agentHistoryServiceRef.service.readAllMessages(input),
      getStorageDir: () => app.getPath('userData'),
      // 目标能不能自动拉起由 provider 自己声明（仅桌面端 = 无命令行入口），避免盲试 spawn。
      canAutoLaunch: (agent) => isAgentLaunchable(agent, agentHistoryServiceRef.providers),
      startTargetRuntime: async (input) => {
        // Prompt-injection: structured args array (position prompt), through
        // the same AI Runtime chain as resume — WSL targets degrade upstream.
        const target = options.loadConfig().projects.find((candidate) => {
          try {
            return projectIdFromPath(candidate.path) === input.projectId
          } catch {
            return false
          }
        })
        if (!target) return false
        const meta = { id: 'agent-history-handoff-' + input.agent, name: `${agentHistoryAgentLabel(input.agent)} Handoff` }
        // provider 自带的拉起模板优先（动态 provider 也能声明），免确认参数仅在勾选时注入；
        // 没有模板才退回「agent 名即命令」，三家内置 CLI 仍回填 cli。
        const template = resolveAgentLaunchTemplate(input.agent, agentHistoryServiceRef.providers)
        const cli = template ? agentLaunchCli(template) : isCliTool(input.agent) ? input.agent : undefined
        const profile: AiRuntimeProfile = template
          ? buildAgentLaunchProfile(template, { prompt: input.initialPrompt, autoApprove: input.autoApprove }, meta)
          : {
              ...meta,
              kind: 'native',
              mode: 'inherit',
              ...(cli ? { cli } : {}),
              command: input.agent,
              args: [input.initialPrompt],
              env: {},
              passProjectPath: false,
            }
        return runtimeService.startRuntime(input.projectId, target.path, profile, cli)
      },
      canTargetRead: (targetProjectId, filePath) => {
        // WSL targets reach Windows paths through /mnt/<drive>; Windows targets
        // reach \\wsl$ UNC. v1 conservatively allows same-namespace only.
        const targetPath =
          options.loadConfig().projects.find((candidate) => {
            try {
              return projectIdFromPath(candidate.path) === targetProjectId
            } catch {
              return false
            }
          })?.path ?? ''
        const targetIsWsl = targetPath.startsWith('\\\\wsl') || /^\//.test(targetPath.trim())
        const sourceIsWsl = filePath.startsWith('\\\\wsl') || filePath.includes('/mnt/')
        return targetIsWsl === sourceIsWsl
      },
    }),
    agentHistoryResume: createAgentHistoryResumeService({
      loadConfig: options.loadConfig,
      cache: agentHistoryServiceRef.cache,
      providers: agentHistoryServiceRef.providers,
      runtimeService: { startRuntime: (projectId, projectPath, profile, cli, resumeSessionId) => runtimeService.startRuntime(projectId, projectPath, profile, cli, resumeSessionId) },
    }),
    agentHistoryDispatch: createAgentHistoryDispatchMatchService({
      loadConfig: options.loadConfig,
      cache: agentHistoryServiceRef.cache,
      // 刚派发完的会话通常还没进缓存，未命中时由匹配服务强制扫一次。
      refresh: (projectId) => agentHistoryServiceRef.service.refresh(projectId),
    }),
    agentHistoryWatch: createAgentHistoryWatchServiceFor({
      loadConfig: options.loadConfig,
      service: agentHistoryServiceRef.service,
      bundle: agentHistoryServiceRef,
      notifyChanged: (hint) => {
        // Broadcast to all windows; pages not showing sessions ignore the event.
        for (const window of BrowserWindow.getAllWindows()) {
          window.webContents.send(IPC.AGENT_HISTORY_CHANGED, hint)
        }
      },
    }),
    agentHistoryProviders: createAgentHistoryProviderAdmin({
      storageDir: () => app.getPath('userData'),
      registry: agentHistoryServiceRef.providers,
      loaderDeps: {
        getHomeDir: () => homedir(),
        getWslHomeDir: async () => null,
      },
    }),
  }
}

export type AppServices = ReturnType<typeof createAppServices>
