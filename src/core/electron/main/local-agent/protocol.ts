import type { ApprovalRequest } from '../../../shared/approval/types'
import type { LocalAgentCommandRule } from '../../../shared/localAgent/commandRules'
import type {
  LocalAgentChatMessage,
  LocalAgentCommandPolicy,
  LocalAgentCommandPolicySnapshot,
  LocalAgentContextNote,
  LocalAgentFileAttachment,
  LocalAgentImageAttachment,
  LocalAgentLocale,
  LocalAgentModelConfig,
  LocalAgentRetryConfig,
  LocalAgentRunEvent,
  LocalAgentRuntimeSettings,
} from '../../../shared/localAgent/types'
import type { AgentExclusions } from './file-ops'

export interface LocalAgentWorkerInit {
  userDataPath: string
  /** 会话数据根（home 下）：worker 的 repository 与文件工具只读闸都以它为基准。 */
  localAgentDataRoot: string
  projectId: string
  projectPath: string
  /** 随包 skills 根目录；开发/打包都可能缺失，缺失时技能工具不可用。 */
  skillsRoot: string | null
}

export interface LocalAgentPromptPlan {
  mode: 'reuse' | 'rebuild'
  /** mode=reuse：会话创建时冻结的完整 system prompt。 */
  systemPrompt?: string
  /** mode=reuse：会话创建时冻结的工具定义 JSON。 */
  toolsJson?: string
  /** mode=reuse：会话创建时冻结的项目上下文；作为独立 user 消息插在 system 之后，不占 system 前缀。 */
  projectContext?: string
  /** mode=rebuild：嵌入新 system prompt 的线程初始 AGENTS.md 快照；null 表示没有规则。 */
  agentsMdContent?: string | null
}

export interface LocalAgentAgentsMdDelivery {
  hash: string
  /** 有值表示本次运行确实交付了这份内容（更新块或重建后的 system）。 */
  content?: string
}

/** 运行中可热更新的图片预算。 */
export interface LocalAgentImageLimitUpdate {
  maxPerRun: number
}

export interface LocalAgentWorkerStartRequest {
  model: LocalAgentModelConfig
  /** 请求级失败（未产生部分流）时的回退模型；与主模型相同或为空时禁用。 */
  fallback?: LocalAgentModelConfig
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  commandAllowPatterns: string[]
  commandDenyPatterns: string[]
  /** 项目排除目录：文件读写工具的默认黑名单，主进程按当前配置解析。 */
  exclusions: AgentExclusions
  /** 浏览器工具开关：设置里关掉时 worker 不注册浏览器工具。 */
  browserEnabled?: boolean
  /** 页面脚本（browser_evaluate）开关：与 trustedMode 解耦。 */
  browserPageScript?: boolean
  /** 项目级信任规则：本轮启动时从项目文件读入，运行中不随全局设置变化。 */
  commandProjectRules?: LocalAgentCommandRule[]
  runtimeSettings?: LocalAgentRuntimeSettings
  prompt: string
  /** 已落盘的图片附件（只带路径引用）。 */
  attachments?: LocalAgentImageAttachment[]
  /** 用户附带引用的文件；项目外文件对本次运行只读放行。 */
  files?: LocalAgentFileAttachment[]
  /** 浏览器标签 / 网页标注等上下文备注：只进模型提示，不落盘正文。 */
  contextNotes?: LocalAgentContextNote[]
  /** 单张图片在本地上下文估算中的 token 数。 */
  imageTokenEstimate?: number
  /** read_image 每 run 的注入图片上限；缺省用默认值。 */
  maxImagesPerRun?: number
  /** 会话上下文快照保留份数（-1 = 不限）；缺省用默认值。 */
  maxContextsPerThread?: number
  threadId?: string
  priorMessages?: LocalAgentChatMessage[]
  /** 撤销 / checkpoint 恢复提示：拼进本轮 user 消息，避免改动 system 前缀破坏提示缓存。 */
  revertNotice?: string
  /** system prompt 冻结计划：复用线程快照，或按当前内容重建。 */
  systemPromptPlan?: LocalAgentPromptPlan
  /** 本 run 送达模型后记录的 AGENTS.md 版本基线。 */
  agentsMdDelivered?: LocalAgentAgentsMdDelivery
  wslDistro: string
  preferredShell?: string
  /** 已由主进程解析的语言，用于工具结果摘要文案。 */
  locale?: LocalAgentLocale
  /** 自动上下文压缩；未启用时省略。 */
  compression?: { thresholdPercent: number; model: LocalAgentModelConfig }
  /** 主进程预分配的 runId（排队项调度时沿用记录 id）；为空时 worker 自行生成。 */
  runId?: string
  /** 请求级自动重连次数/间隔；缺省用默认值。 */
  retry?: LocalAgentRetryConfig
}

export type LocalAgentMainToWorker =
  | { type: 'init'; init: LocalAgentWorkerInit }
  | { type: 'start'; request: LocalAgentWorkerStartRequest }
  | { type: 'cancel'; runId: string }
  | { type: 'steer'; requestId: string; runId?: string; messageId: string; text: string; attachments: LocalAgentImageAttachment[]; files: LocalAgentFileAttachment[]; contextNotes?: LocalAgentContextNote[] }
  /** 运行中热更新命令策略/重连配置/子 Agent 设置/图片预算：只作用于之后发起的命令、请求与 read_image。 */
  | { type: 'policy-update'; runId?: string; policy: LocalAgentCommandPolicySnapshot; retry?: LocalAgentRetryConfig; runtime?: LocalAgentRuntimeSettings; images?: LocalAgentImageLimitUpdate }
  | { type: 'approval-response'; approvalId: string; approved: boolean; remember?: boolean; answers?: string[][]; supplement?: string }
  /** 会话重命名同步：运行中的 run 记录会被内存摘要反复落盘，须同步标题防止覆盖。locked=true 表示用户命名（上锁），AI 命名必须传 false，否则自动标题会把标题锁成用户命名。 */
  | { type: 'rename'; runId: string; title: string; locked: boolean }
  | { type: 'app-tool-result'; callId: string; result: LocalAgentAppToolResult }
  | { type: 'run-command-result'; callId: string; result: LocalAgentRunCommandResult }
  | { type: 'shutdown' }

/** ask_user 的结果：按提问顺序回填的答案，外加一句不属于任何一题的补充；用户跳过时为 null。 */
export type LocalAgentAskUserOutcome = { answers: string[][]; supplement: string | null }

export interface LocalAgentAppToolInput {
  projectId: string
  projectPath: string
  runId: string
  /** 会话 id：浏览器标签页归属等需要跨轮次保持的资源按它划分。 */
  threadId?: string
  /** 浏览器标签归属：主 Agent 用会话 id，子 Agent 用独立 scope，避免并行子代理抢同一个标签。 */
  browserScopeId?: string
  /** 子 Agent 发起：会话级命名等主 Agent 专属能力在执行层直接拒绝（工具面被摘掉时的兜底）。 */
  subagent?: boolean
  name: string
  args: Record<string, unknown>
  /** 主进程注入的取消信号（不跨 worker 消息序列化）。 */
  signal?: AbortSignal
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
  | { type: 'app-tool-call'; callId: string; runId: string; threadId: string; browserScopeId?: string; subagent?: boolean; name: string; args: Record<string, unknown> }
  /** worker 侧 run 被取消：让主进程立即停止正在执行的 app 工具（等待/脚本/审批）。 */
  | { type: 'app-tool-cancel'; callId: string }
  | { type: 'run-command'; callId: string; request: LocalAgentRunCommandRequest }
  | { type: 'run-command-cancel'; callId: string }
  /** auto 模式下端点拒收 reasoning_content：主进程据此把该模型改写成合并并把配置落盘。 */
  | { type: 'reasoning-replay-downgrade'; modelId: string }
  | { type: 'steer-result'; requestId: string; accepted: boolean; reason?: string }
  | { type: 'fatal'; error: string }
