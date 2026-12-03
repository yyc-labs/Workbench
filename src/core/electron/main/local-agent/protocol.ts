import type { ApprovalRequest } from '../../../shared/approval/types'
import type { LocalAgentChatMessage, LocalAgentCommandPolicy, LocalAgentCommandPolicySnapshot, LocalAgentFileAttachment, LocalAgentImageAttachment, LocalAgentLocale, LocalAgentModelConfig, LocalAgentRetryConfig, LocalAgentRunEvent } from '../../../shared/localAgent/types'
import type { AgentExclusions } from './file-ops'

export interface LocalAgentWorkerInit {
  userDataPath: string
  projectId: string
  projectPath: string
  /** 随包 skills 根目录；开发/打包都可能缺失，缺失时技能工具不可用。 */
  skillsRoot: string | null
}

export interface LocalAgentWorkerStartRequest {
  model: LocalAgentModelConfig
  /** 请求级失败（未产生部分流）时的回退模型；与主模型相同或为空时禁用。 */
  fallback?: LocalAgentModelConfig
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  commandAllowPatterns: string[]
  commandDenyPatterns: string[]
  exclusions: AgentExclusions
  /** 浏览器总开关：关闭时不向模型下发 browser_* 工具。 */
  browserEnabled?: boolean
  prompt: string
  /** 已落盘的图片附件（只带路径引用）。 */
  attachments?: LocalAgentImageAttachment[]
  /** 用户附带引用的文件；项目外文件对本次运行只读放行。 */
  files?: LocalAgentFileAttachment[]
  /** 单张图片在本地上下文估算中的 token 数。 */
  imageTokenEstimate?: number
  threadId?: string
  priorMessages?: LocalAgentChatMessage[]
  wslDistro: string
  preferredShell?: string
  /** 已由主进程解析的语言，用于工具结果摘要文案。 */
  locale?: LocalAgentLocale
  /** 自动上下文压缩；未启用时省略。 */
  compression?: { thresholdPercent: number; keepPercent: number; model: LocalAgentModelConfig }
  /** 主进程预分配的 runId（排队项调度时沿用记录 id）；为空时 worker 自行生成。 */
  runId?: string
  /** 请求级自动重连次数/间隔；缺省用默认值。 */
  retry?: LocalAgentRetryConfig
}

export type LocalAgentMainToWorker =
  | { type: 'init'; init: LocalAgentWorkerInit }
  | { type: 'start'; request: LocalAgentWorkerStartRequest }
  | { type: 'cancel'; runId?: string }
  | { type: 'steer'; requestId: string; runId?: string; messageId: string; text: string; attachments: LocalAgentImageAttachment[]; files: LocalAgentFileAttachment[] }
  /** 运行中热更新命令策略/重连配置：只作用于之后发起的命令与请求。 */
  | { type: 'policy-update'; runId?: string; policy: LocalAgentCommandPolicySnapshot; retry?: LocalAgentRetryConfig }
  | { type: 'approval-response'; approvalId: string; approved: boolean; remember?: boolean; answers?: string[][] }
  | { type: 'app-tool-result'; callId: string; result: LocalAgentAppToolResult }
  | { type: 'run-command-result'; callId: string; result: LocalAgentRunCommandResult }
  | { type: 'shutdown' }

export interface LocalAgentAppToolInput {
  projectId: string
  projectPath: string
  runId: string
  /** 会话 id：浏览器标签页归属等需要跨轮次保持的资源按它划分。 */
  threadId?: string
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
  /** app 工具产生的图片（例如浏览器截图）：由 worker 落盘并注入上下文。 */
  image?: {
    dataUrl: string
    mimeType: string
    width: number
    height: number
    label?: string
  }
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
  | { type: 'steer-result'; requestId: string; accepted: boolean; reason?: string }
  | { type: 'fatal'; error: string }
