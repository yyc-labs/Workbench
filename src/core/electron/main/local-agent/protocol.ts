import type { LocalAgentApprovalRequest, LocalAgentChatMessage, LocalAgentCommandPolicy, LocalAgentModelConfig, LocalAgentRunEvent } from '../../../shared/localAgent/types'
import type { AgentExclusions } from './file-ops'

export interface LocalAgentWorkerInit {
  userDataPath: string
  projectId: string
  projectPath: string
}

export interface LocalAgentWorkerStartRequest {
  model: LocalAgentModelConfig
  maxSteps: number
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  exclusions: AgentExclusions
  prompt: string
  threadId?: string
  priorMessages?: LocalAgentChatMessage[]
  wslDistro: string
  preferredShell?: string
}

export type LocalAgentMainToWorker = { type: 'init'; init: LocalAgentWorkerInit } | { type: 'start'; request: LocalAgentWorkerStartRequest } | { type: 'cancel' } | { type: 'approval-response'; approvalId: string; approved: boolean } | { type: 'shutdown' }

export type LocalAgentWorkerToMain =
  | { type: 'ready' }
  | { type: 'event'; event: LocalAgentRunEvent }
  | { type: 'start-result'; ok: true; runId: string; threadId: string }
  | { type: 'start-result'; ok: false; error: string }
  | { type: 'approval-request'; approval: LocalAgentApprovalRequest }
  | { type: 'fatal'; error: string }
