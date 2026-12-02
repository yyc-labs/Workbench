import type { ApprovalRequest } from '../../../shared/approval/types'
import type { LocalAgentChatMessage, LocalAgentCommandPolicy, LocalAgentLocale, LocalAgentModelConfig, LocalAgentRunEvent } from '../../../shared/localAgent/types'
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
  /** 已由主进程解析的语言，用于工具结果摘要文案。 */
  locale?: LocalAgentLocale
  /** 自动上下文压缩；未启用时省略。 */
  compression?: { thresholdPercent: number; keepPercent: number; model: LocalAgentModelConfig }
}

export type LocalAgentMainToWorker =
  | { type: 'init'; init: LocalAgentWorkerInit }
  | { type: 'start'; request: LocalAgentWorkerStartRequest }
  | { type: 'cancel' }
  | { type: 'approval-response'; approvalId: string; approved: boolean; remember?: boolean }
  | { type: 'app-tool-result'; callId: string; result: LocalAgentAppToolResult }
  | { type: 'run-command-result'; callId: string; result: LocalAgentRunCommandResult }
  | { type: 'config-update'; maxSteps: number }
  | { type: 'shutdown' }

export interface LocalAgentAppToolInput {
  projectId: string
  projectPath: string
  runId: string
  name: string
  args: Record<string, unknown>
}

export interface LocalAgentAppToolResult {
  ok: boolean
  summary: string
  detail?: string
  data?: Record<string, unknown>
  error?: string
  code?: string
}

export interface LocalAgentAppToolExecutor {
  execute: (input: LocalAgentAppToolInput) => Promise<LocalAgentAppToolResult>
}

export interface LocalAgentRunCommandRequest {
  projectId: string
  projectPath: string
  runId: string
  command: string
  cwdAbsolute: string
  timeoutSec: number
  wslDistro: string
  preferredShell?: string
}

export interface LocalAgentRunCommandResult {
  exitCode: number | null
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  cancelled: boolean
  durationMs: number
}

export interface LocalAgentRunCommandExecutor {
  run: (request: LocalAgentRunCommandRequest) => Promise<LocalAgentRunCommandResult>
}

export type LocalAgentWorkerToMain =
  | { type: 'ready' }
  | { type: 'event'; event: LocalAgentRunEvent }
  | { type: 'start-result'; ok: true; runId: string; threadId: string }
  | { type: 'start-result'; ok: false; error: string }
  | { type: 'approval-request'; approval: ApprovalRequest }
  | { type: 'app-tool-call'; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'run-command'; callId: string; request: LocalAgentRunCommandRequest }
  | { type: 'run-command-cancel'; callId: string }
  | { type: 'fatal'; error: string }
