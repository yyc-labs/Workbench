import { registerAgentCapabilityIpcHandlers } from './registerAgentCapabilityIpcHandlers'
import { registerAgentHistoryIpcHandlers } from './registerAgentHistoryIpcHandlers'
import { registerAgentLogsIpcHandlers } from './registerAgentLogsIpcHandlers'
import { registerAgentRuntimeIpcHandlers } from './registerAgentRuntimeIpcHandlers'
import { registerAiConnectionIpcHandlers } from './registerAiConnectionIpcHandlers'
import { registerAiGatewayIpcHandlers } from './registerAiGatewayIpcHandlers'
import { registerApprovalIpcHandlers } from './registerApprovalIpcHandlers'
import { registerBrowserAgentIpcHandlers } from './registerBrowserAgentIpcHandlers'
import { registerBrowserAiIpcHandlers } from './registerBrowserAiIpcHandlers'
import { registerBrowserPanelIpcHandlers } from './registerBrowserPanelIpcHandlers'
import { registerBrowserScreenshotIpcHandlers } from './registerBrowserScreenshotIpcHandlers'
import { registerCalendarIpcHandlers } from './registerCalendarIpcHandlers'
import { registerCodeSnapshotIpcHandlers } from './registerCodeSnapshotIpcHandlers'
import { registerCoreIpcHandlers } from './registerCoreIpcHandlers'
import { registerDiagnosticsIpcHandlers } from './registerDiagnosticsIpcHandlers'
import { registerDocLinkLibraryIpcHandlers } from './registerDocLinkLibraryIpcHandlers'
import { registerFilePreviewIpcHandlers } from './registerFilePreviewIpcHandlers'
import { registerGitIpcHandlers } from './registerGitIpcHandlers'
import type { RegisterIpcHandlersDependencies, RuntimeStateChangedPayload } from './registerIpcHandlers.shared'
import { registerLearningIpcHandlers } from './registerLearningIpcHandlers'
import { registerLocalAgentIpcHandlers } from './registerLocalAgentIpcHandlers'
import { registerMarkdownDocumentIpcHandlers } from './registerMarkdownDocumentIpcHandlers'
import { registerProcessPortsIpcHandlers } from './registerProcessPortsIpcHandlers'
import { registerProjectFileIpcHandlers } from './registerProjectFileIpcHandlers'
import { registerQuickActionIpcHandlers } from './registerQuickActionIpcHandlers'
import { registerRemoteGatewayIpcHandlers } from './registerRemoteGatewayIpcHandlers'
import { registerRequirementIpcHandlers } from './registerRequirementIpcHandlers'
import { registerRunTaskIpcHandlers } from './registerRunTaskIpcHandlers'
import { registerRuntimeIpcHandlers } from './registerRuntimeIpcHandlers'
import { registerSceneIpcHandlers } from './registerSceneIpcHandlers'
import { registerSkillIpcHandlers } from './registerSkillIpcHandlers'
import { registerTranscriptIpcHandlers } from './registerTranscriptIpcHandlers'

let ipcHandlersRegistered = false

export type {
  RegisterIpcHandlersDependencies,
  RuntimeStateChangedPayload,
} from './registerIpcHandlers.shared'

export function registerIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  if (ipcHandlersRegistered) return
  ipcHandlersRegistered = true

  registerCoreIpcHandlers(deps)
  registerDiagnosticsIpcHandlers()
  registerAgentLogsIpcHandlers(deps)
  registerGitIpcHandlers(deps)
  registerProjectFileIpcHandlers(deps.projectTreeWatcher)
  registerTranscriptIpcHandlers(deps)
  registerRequirementIpcHandlers(deps)
  registerCodeSnapshotIpcHandlers(deps)
  registerLearningIpcHandlers(deps)
  registerLocalAgentIpcHandlers(deps)
  registerAgentRuntimeIpcHandlers(deps)
  registerApprovalIpcHandlers(deps)
  registerSkillIpcHandlers(deps)
  registerSceneIpcHandlers(deps)
  registerAgentCapabilityIpcHandlers()
  registerRuntimeIpcHandlers(deps)
  registerProcessPortsIpcHandlers(deps)
  registerRunTaskIpcHandlers(deps)
  registerAiGatewayIpcHandlers(deps)
  registerRemoteGatewayIpcHandlers(deps)
  registerAiConnectionIpcHandlers(deps)
  registerBrowserAiIpcHandlers(deps)
  registerBrowserAgentIpcHandlers(deps)
  registerBrowserPanelIpcHandlers(deps)
  registerBrowserScreenshotIpcHandlers(deps)
  registerMarkdownDocumentIpcHandlers(deps.markdownDocumentService)
  registerFilePreviewIpcHandlers(deps.filePreviewService, deps.filePreviewOpenRequestStore, deps.routeFilePreviewOpen)
  registerDocLinkLibraryIpcHandlers(deps.docLinkLibraryService)
  registerQuickActionIpcHandlers(deps)
  registerCalendarIpcHandlers(deps)
  registerAgentHistoryIpcHandlers(deps)
}
