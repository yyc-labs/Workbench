import { contextBridge } from 'electron'
import type { ElectronApi } from '../../shared/electronApi'
import { createAgentCapabilityInvokeApi } from './invokeApi.agentCapability'
import { createAgentHistoryInvokeApi } from './invokeApi.agentHistory'
import { createAgentLogsInvokeApi } from './invokeApi.agentLogs'
import { createAgentRuntimeInvokeApi } from './invokeApi.agentRuntime'
import { createAiConnectionInvokeApi } from './invokeApi.aiConnection'
import { createAiGatewayInvokeApi } from './invokeApi.aiGateway'
import { createApprovalInvokeApi } from './invokeApi.approval'
import { createBrowserAgentInvokeApi } from './invokeApi.browserAgent'
import { createBrowserAiInvokeApi } from './invokeApi.browserAi'
import { createBrowserPanelInvokeApi } from './invokeApi.browserPanel'
import { createBrowserScreenshotInvokeApi } from './invokeApi.browserScreenshot'
import { createCalendarInvokeApi } from './invokeApi.calendar'
import { createCodeSnapshotInvokeApi } from './invokeApi.codeSnapshot'
import { createCoreInvokeApi } from './invokeApi.core'
import { createDiagnosticsInvokeApi } from './invokeApi.diagnostics'
import { createDocLinkLibraryInvokeApi } from './invokeApi.docLinkLibrary'
import { createFilePreviewInvokeApi } from './invokeApi.filePreview'
import { createGitInvokeApi } from './invokeApi.git'
import { createLearningInvokeApi } from './invokeApi.learning'
import { createLocalAgentInvokeApi } from './invokeApi.localAgent'
import { createMarkdownDocumentInvokeApi } from './invokeApi.markdownDocument'
import { createProcessPortsInvokeApi } from './invokeApi.processPorts'
import { createProjectFileInvokeApi } from './invokeApi.projectFiles'
import { createQuickActionsInvokeApi } from './invokeApi.quickActions'
import { createRemoteGatewayInvokeApi } from './invokeApi.remoteGateway'
import { createRequirementInvokeApi } from './invokeApi.requirement'
import { createRunTaskInvokeApi } from './invokeApi.runTasks'
import { createRuntimeInvokeApi } from './invokeApi.runtime'
import { createSceneInvokeApi } from './invokeApi.scene'
import { createSkillInvokeApi } from './invokeApi.skill'
import { createTranscriptInvokeApi } from './invokeApi.transcript'
import { createSubscriptionApi } from './subscriptions'

const api = {
  ...createCoreInvokeApi(),
  ...createDiagnosticsInvokeApi(),
  ...createAgentLogsInvokeApi(),
  ...createAiGatewayInvokeApi(),
  ...createRemoteGatewayInvokeApi(),
  ...createAiConnectionInvokeApi(),
  ...createLocalAgentInvokeApi(),
  ...createAgentRuntimeInvokeApi(),
  ...createApprovalInvokeApi(),
  ...createBrowserAgentInvokeApi(),
  ...createBrowserPanelInvokeApi(),
  ...createBrowserAiInvokeApi(),
  ...createBrowserScreenshotInvokeApi(),
  ...createGitInvokeApi(),
  ...createProjectFileInvokeApi(),
  ...createQuickActionsInvokeApi(),
  ...createCalendarInvokeApi(),
  ...createAgentHistoryInvokeApi(),
  ...createProcessPortsInvokeApi(),
  ...createRunTaskInvokeApi(),
  ...createTranscriptInvokeApi(),
  ...createCodeSnapshotInvokeApi(),
  ...createRequirementInvokeApi(),
  ...createLearningInvokeApi(),
  ...createAgentCapabilityInvokeApi(),
  ...createSceneInvokeApi(),
  ...createSkillInvokeApi(),
  ...createRuntimeInvokeApi(),
  ...createSubscriptionApi(),
  ...createMarkdownDocumentInvokeApi(),
  ...createDocLinkLibraryInvokeApi(),
  ...createFilePreviewInvokeApi(),
} satisfies ElectronApi

contextBridge.exposeInMainWorld('electronAPI', api)

export type ElectronAPI = ElectronApi
