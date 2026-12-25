import type { BrowserWindow } from 'electron'
import http from 'http'
import type { RunTaskProgressEvent } from '../../../shared/runTasks'
import type { BrowserScreenshotViewerPayload, Capability, TranscriptCaptureInitialText, TranscriptGatewayImportPayload, TranscriptImportedEvent } from '../../../shared/types'
import type { AgentHistoryDispatchMatchResult, AgentHistoryResumeResult, AgentHistorySearchArgs, AgentHistorySearchResult } from '../../../shared/types/agentHistory'
import type { AgentHistoryScanService } from '../agent-history/scan-service'
import type { AgentHistoryWatchService } from '../agent-history/watch-service'
import type { AgentLogService } from '../agent-logs/agent-log-service'
import type { AgentRuntimeService } from '../agent-runtime/agent-runtime-service'
import type { CustomAcpAgentsStore } from '../agent-runtime/custom-agents-store'
import type { AiCommitService } from '../ai-commit/ai-commit-service'
import type { AiConnectionService } from '../ai-connection/ai-connection-service'
import type { AiGatewayService } from '../ai-gateway/gateway-service'
import type { ApprovalService } from '../approval/approval-service'
import type { BrowserAgentService } from '../browser-agent/browser-agent-service'
import type { BrowserAiService } from '../browser-ai/browserAiService'
import type { BrowserPanelService } from '../browser-panel/browser-panel-service'
import type { CalendarService } from '../calendar/calendar-service'
import type { CalendarUpdater } from '../calendar/calendar-updater'
import type { CodeSnapshotService } from '../code-snapshot/codeSnapshotService'
import { loadConfig } from '../config'
import type { DocLinkLibraryService } from '../doc-link-library/docLinkLibraryService'
import type { FilePreviewOpenRequestStore } from '../file-preview/filePreviewOpenRequest'
import type { FilePreviewService } from '../file-preview/filePreviewService'
import type { GitService } from '../git/git-service'
import type { AgentHookGateway } from '../hooks/agent-hook-gateway'
import type { LearningService } from '../learning/learningService'
import type { LocalAgentService } from '../local-agent/agent-service'
import type { MarkdownDocumentService } from '../markdown-document/markdownDocumentService'
import type { ProcessPortService } from '../process-ports/process-port-service'
import type { ProjectTreeWatcher } from '../project-file/tree-watcher'
import { toProjectFileServiceErrorMessage } from '../project-file-service'
import type { QuickActionService } from '../quick-actions/quickActionService'
import type { RemoteGatewayService } from '../remote-gateway/remote-gateway-service'
import type { RequirementFilesWatcher } from '../requirement/requirementFilesWatcher'
import type { RequirementService } from '../requirement/requirementService'
import type { RunTaskService } from '../run-tasks/run-task-service'
import type { ProcessManager } from '../runner'
import type { RuntimeService } from '../runtime/runtime-service'
import type { PreviewPageCaptureService } from '../screenshot/previewCaptureService'
import type { BrowserScreenshotService } from '../screenshot/screenshotService'
import type { ShellPoolManager } from '../shell-pool/shell-pool-manager'
import type { SkillService } from '../skill/skillService'
import type { TranscriptFilesWatcher } from '../transcript/transcriptFilesWatcher'
import type { TranscriptService } from '../transcript/transcriptService'
import type { TranscriptShareService } from '../transcript/transcriptShareService'

export type RuntimeStateChangedPayload = {
  reason: string
  projectId?: string
  sessionName?: string
}

export type RegisterIpcHandlersDependencies = {
  getMainWindow: () => BrowserWindow | null
  getProcessManager: () => ProcessManager | null
  getCapability: () => Capability | null
  emitRuntimeStateChanged: (payload: RuntimeStateChangedPayload) => void
  emitTranscriptImported: (payload: TranscriptImportedEvent) => void
  consumeTranscriptCaptureInitialText: () => Promise<TranscriptCaptureInitialText>
  agentLogService: AgentLogService
  aiCommitService: AiCommitService
  aiConnectionService: AiConnectionService
  aiGatewayService: AiGatewayService
  remoteGatewayService: RemoteGatewayService
  browserAiService: BrowserAiService
  browserScreenshotService: BrowserScreenshotService
  previewPageCaptureService: PreviewPageCaptureService
  openBrowserScreenshotViewer: (payload: BrowserScreenshotViewerPayload) => Promise<boolean>
  getBrowserScreenshotViewerData: () => BrowserScreenshotViewerPayload | null
  toggleBrowserScreenshotWindow: () => Promise<boolean>
  markBrowserScreenshotViewerReady: (senderId: number) => Promise<boolean>
  openAppViewWindow: (viewPath: string) => Promise<boolean>
  hasAppViewWindow: (viewPath: string) => Promise<boolean>
  navigateMainWindow: (pathname: string) => void
  agentHookGateway: AgentHookGateway
  gitService: GitService
  runtimeService: RuntimeService
  processPortService: ProcessPortService
  runTaskService: RunTaskService
  emitRunTaskProgress: (event: RunTaskProgressEvent) => void
  learningService: LearningService
  localAgentService: LocalAgentService
  agentRuntimeService: AgentRuntimeService
  /** 自定义 ACP Agent 文件（agent_servers.json）读写入口。 */
  customAcpAgentsStore: CustomAcpAgentsStore
  browserAgentService: BrowserAgentService
  browserPanelService: BrowserPanelService
  /** 打开顶层浏览器卡片窗（可按 Agent 视口 1:1 定尺寸；pinned 缺省沿用当前档位）。 */
  openBrowserCard: (options?: { pinned?: boolean; width?: number; height?: number }) => void
  /** 网页视图在卡片窗真正可见后揭开窗口，避免露出空窗口再填页面。 */
  revealBrowserCard: () => void
  /** 收起顶层浏览器卡片窗（restoreVisible：顺手在主窗口展开应用内面板）。 */
  closeBrowserCard: (options?: { restoreVisible?: boolean }) => void
  isBrowserCardOpen: () => boolean
  /** 卡片窗当前是否置顶档。 */
  isBrowserCardPinned: () => boolean
  /** 卡片窗切置顶档/普通窗口档（头部图钉与全局快捷键共用）。 */
  setBrowserCardPinned: (pinned: boolean) => void
  /** 卡片窗置顶档持久化回灌（renderer localStorage → 主进程内存）。 */
  setBrowserCardStoredPinned: (pinned: boolean) => void
  /** 卡片窗矩形持久化回灌（renderer localStorage → 主进程内存）。 */
  setBrowserCardStoredBounds: (bounds: import('../../../shared/browserPanel/types').BrowserPanelGuestRect | null) => void
  /** 卡片窗复位到鼠标所在显示器的默认居中位置。 */
  resetBrowserCardPosition: () => void
  /** 卡片窗「只看网页」档上报（会话内记忆）。 */
  setBrowserCardImmersive: (immersive: boolean) => void
  /** 卡片窗当前会话显示档（全屏查看 / 只看网页）。 */
  getBrowserCardViewState: () => { fullscreen: boolean; immersive: boolean }
  /** 卡片窗最大化/还原（全屏时只切「退出全屏后是否最大化」，不离开全屏）。 */
  toggleBrowserCardMaximize: () => boolean
  /** 卡片窗逻辑最大化状态（全屏下反映退出全屏后的目标状态）。 */
  isBrowserCardMaximized: () => boolean
  /** 卡片窗全屏切换：非卡片窗返回 undefined，交由通用窗口全屏处理。 */
  setBrowserCardFullscreen: (win: BrowserWindow, next: boolean) => boolean | undefined
  /** 卡片窗显示状态持久化回灌（最大化 / 全屏 / 只看网页）。 */
  setBrowserCardStoredDisplayState: (state: import('../../../shared/browserPanel/types').BrowserPanelCardDisplayState) => void
  shellPool: ShellPoolManager
  approvalService: ApprovalService
  /** 审批/提问的跳转：已开独立 Agents 窗口就送过去，否则导航主窗口。 */
  openApprovalTarget: (target: import('../../../shared/localAgent/types').LocalAgentOpenThreadRequest) => void
  skillService: SkillService
  transcriptService: TranscriptService
  requirementService: RequirementService
  requirementFilesWatcher: RequirementFilesWatcher
  codeSnapshotService: CodeSnapshotService
  transcriptFilesWatcher: TranscriptFilesWatcher
  projectTreeWatcher: ProjectTreeWatcher
  transcriptShareService: TranscriptShareService
  markdownDocumentService: MarkdownDocumentService
  filePreviewService: FilePreviewService
  filePreviewOpenRequestStore: FilePreviewOpenRequestStore
  routeFilePreviewOpen: (filePath: string, options?: { allowUnsupported?: boolean }) => void
  docLinkLibraryService: DocLinkLibraryService
  quickActionService: QuickActionService
  calendarService: CalendarService
  calendarUpdater: CalendarUpdater
  agentHistoryService: AgentHistoryScanService
  agentHistoryWatch: AgentHistoryWatchService
  agentHistoryFulltext: { search(args: AgentHistorySearchArgs): Promise<AgentHistorySearchResult> }
  agentHistoryResume: { resume(args: { projectId: string; sessionKey: string }): Promise<AgentHistoryResumeResult> }
  agentHistoryDispatch: { match(args: { projectId: string; dispatchId: string }): Promise<AgentHistoryDispatchMatchResult> }
  agentHistoryHandoff: {
    create(args: import('../../../shared/types/agentHistoryHandoff').AgentHistoryHandoffCreateArgs): Promise<{ ok: true; record: import('../../../shared/types/agentHistoryHandoff').AgentHistoryHandoffRecord } | { ok: false; reason: string }>
    list(): import('../../../shared/types/agentHistoryHandoff').AgentHistoryHandoffRecord[]
    confirm(id: string, loaded: boolean): import('../../../shared/types/agentHistoryHandoff').AgentHistoryHandoffRecord | null
    readPackage(id: string): Promise<import('../../../shared/types/agentHistoryHandoff').AgentHistoryHandoffPackageResult>
  }
  agentHistoryProviders: {
    list(): import('../../../shared/types/agentHistoryProviders').AgentHistoryProviderInfo[]
    setEnabled(id: string, enabled: boolean): import('../../../shared/types/agentHistoryProviders').AgentHistoryProviderAdminResult
    remove(id: string): import('../../../shared/types/agentHistoryProviders').AgentHistoryProviderAdminResult
    getDir(): string
  }
}

type GitRequestWithRepoRoot = {
  repoRoot?: unknown
}

export type TranscriptGatewayImportResult = {
  ok: boolean
  projectId: string
  sessionId: string
  title: string
  sourceType: string
  openViewer: boolean
}

export function getBootDistro(deps: RegisterIpcHandlersDependencies): string {
  return deps.getCapability()?.wslDistro || 'Ubuntu'
}

export async function withProjectFileErrors<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    throw new Error(toProjectFileServiceErrorMessage(error))
  }
}

export function normalizeGitRequest<T extends GitRequestWithRepoRoot>(request: T): T {
  return {
    ...request,
    repoRoot: typeof request?.repoRoot === 'string' ? request.repoRoot : '',
  }
}

export async function requestTranscriptImportViaGateway(payload: TranscriptGatewayImportPayload): Promise<TranscriptGatewayImportResult> {
  const agentHooks = loadConfig().agentHooks || {}
  const transcriptImport = agentHooks.transcriptImport || {}
  const enabled = transcriptImport.enabled ?? true
  if (!enabled) {
    throw new Error('Transcript import API is disabled.')
  }

  const configuredHost = agentHooks.host && agentHooks.host !== '127.0.0.1' ? agentHooks.host : '127.0.0.1'
  // 通配监听（0.0.0.0 / ::）只用于绑定，内部出站连接用 127.0.0.1。
  const host = configuredHost === '0.0.0.0' || configuredHost === '::' || configuredHost === '[::]' ? '127.0.0.1' : configuredHost
  const port = Number.isFinite(agentHooks.port) ? Number(agentHooks.port) : 17373
  const body = JSON.stringify({
    projectId: payload.projectId,
    rawText: payload.rawText,
    title: payload.title,
    sourceType: payload.sourceType ?? 'manual-markdown',
    sourceLabel: payload.sourceLabel,
    processId: payload.processId,
    capturedAt: payload.capturedAt,
    openViewer: payload.openViewer,
  })

  return new Promise<TranscriptGatewayImportResult>((resolve, reject) => {
    const req = http.request(
      {
        host,
        port,
        path: '/transcripts/import',
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body),
          ...(transcriptImport.token ? { 'x-workbench-transcript-token': transcriptImport.token } : {}),
        },
      },
      (res) => {
        let responseBody = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          responseBody += chunk
        })
        res.on('end', () => {
          const statusCode = res.statusCode ?? 500
          try {
            const parsed = responseBody.trim() ? JSON.parse(responseBody) : {}
            if (statusCode >= 200 && statusCode < 300) {
              resolve(parsed as TranscriptGatewayImportResult)
              return
            }
            reject(new Error(typeof parsed?.error === 'string' ? parsed.error : `Transcript import API request failed with status ${statusCode}.`))
          } catch {
            reject(new Error(`Transcript import API request failed with status ${statusCode}.`))
          }
        })
      },
    )

    req.on('error', (error) => {
      reject(error)
    })

    req.write(body)
    req.end()
  })
}
