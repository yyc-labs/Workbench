import type { ApprovalRequest } from '../approval/types'
import { DEFAULT_LOCAL_AGENT_BROWSER_CONFIG, type LocalAgentBrowserConfig, normalizeLocalAgentBrowserConfig } from '../browserAgent/types'
import type { AiGatewayProviderConfig } from '../types/gateway'
import type { LocalAgentCommandRule, LocalAgentCommandSuggestion } from './commandRules'
import { type LocalAgentModelPricing, normalizeLocalAgentModelPricing } from './pricing'

export type { LocalAgentCommandRule, LocalAgentCommandSuggestion } from './commandRules'

/** 本地 Agent 模型协议：OpenAI Chat 兼容、OpenAI Responses 兼容与 Anthropic Messages。 */
export type LocalAgentModelProtocol = 'openai_chat' | 'openai_responses' | 'anthropic_messages'

export type LocalAgentModelSource = 'manual' | 'import-gateway' | 'import-ai-commit'

/**
 * 历史思考内容（reasoning）怎么回传给上游：
 * - field=按 reasoning_content 字段单独回传（默认）；正文保持干净，模型看得到自己的推理路径。
 * - merge=并进正文一起发（老网关不认字段时的旧做法）。
 * - auto=先按 field 发，被端点拒收就自动改成 merge，并把结果写回这份配置（一次定死）。
 * - drop=历史里不带思考，最省 token，但模型看不到自己之前怎么推的。
 * anthropic_messages 走 thinking blocks，不受这里影响。
 */
export type LocalAgentReasoningReplay = 'field' | 'merge' | 'auto' | 'drop'

/** 未配置时的缺省值：按真实字段回传。 */
export const DEFAULT_LOCAL_AGENT_REASONING_REPLAY: LocalAgentReasoningReplay = 'field'

export interface LocalAgentModelConfig {
  id: string
  name: string
  protocol: LocalAgentModelProtocol
  baseUrl: string
  apiKey?: string
  apiKeyEnv?: string
  model: string
  temperature?: number
  /** 单次回复的最大 token 数（anthropic 协议必填；openai 兼容端点可选透传）。 */
  maxTokens?: number
  /** anthropic extended thinking（默认 off；openai 兼容端点忽略）。 */
  extendedThinking?: 'off' | 'enabled'
  /** 历史思考内容的回传方式（缺省 field）；anthropic_messages 忽略此项。 */
  reasoningReplay?: LocalAgentReasoningReplay
  /** 模型上下文窗口（tokens）；缺省用 DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW。 */
  contextWindow?: number
  /** 是否支持视觉输入（可读图片）；默认 false，按具体模型手动勾选，不按协议推断。 */
  supportsVision?: boolean
  /**
   * 是否启用上游服务端工具（联网搜索 / 网页抓取等）；仅 anthropic_messages 与 openai_responses 生效。
   * anthropic_messages 附带 web_search / web_fetch；openai_responses 附带 web_search / web_extractor / code_interpreter。
   */
  upstreamTools?: boolean
  /**
   * 计费单价与峰谷时段：只用于界面上的花费估算，不影响请求。
   * 不填 = 这个模型不计费（界面上不显示金额，它的 token 也不进总账）。
   */
  pricing?: LocalAgentModelPricing
  source?: LocalAgentModelSource
  importedFrom?: string
  enabled?: boolean
}

/**
 * 命令策略：
 * - full=完全访问：除 critical 外不再询问（critical 仍硬拒）；用户 deny 规则可拽回审批。
 * - auto=自动审批：safe 与常见项目命令（npm test/build、git add 等）直接执行；未知可执行文件、解析不了的命令、dangerous 审批标红；critical 拒绝。
 * - ask=每次询问：除 critical 外一律审批（用户 allow 规则仍可提升明确解析的 safe/mutating）。
 * - disabled=禁用 run_command。
 */
export type LocalAgentCommandPolicy = 'full' | 'auto' | 'ask' | 'disabled'

/** 运行中再次发送的处理方式：queue=等当前 run 结束后自动发送；interject=立即并入下一轮。 */
export type LocalAgentSendWhileRunning = 'queue' | 'interject'

/**
 * 运行任务工具的暴露方式：
 * - merged=只下发 app_manage_run_task（默认，一个入口按 action 分发）；
 * - split=下发 list/start/stop/output 四个独立工具（实调发现模型混用 action 时的退路）。
 * 只影响新会话：会话创建时冻结进 prompt.json，切换不改运行中的工具面。
 */
export type LocalAgentRunTaskToolMode = 'merged' | 'split'

export const DEFAULT_LOCAL_AGENT_RUN_TASK_TOOL_MODE: LocalAgentRunTaskToolMode = 'merged'

/** 运行期可热更新的命令策略快照（已发起的命令仍按发起时的快照执行）。 */
export interface LocalAgentCommandPolicySnapshot {
  commandPolicy: LocalAgentCommandPolicy
  commandAllowPatterns: string[]
  commandDenyPatterns: string[]
  /**
   * 项目级信任规则（`.yworkbench/local-agent/command-rules.json`）：
   * 只在 auto 档把 parsed 的 dangerous 命令提升为自动执行；全局设置热更新时缺省表示「沿用 run 当前规则」。
   */
  commandProjectRules?: LocalAgentCommandRule[]
}

/** Agent 工具摘要等文案使用的语言（主进程已解析 system）。 */
export type LocalAgentLocale = 'zh-CN' | 'en-US'

export interface LocalAgentCompressionConfig {
  enabled: boolean
  /** 最近一次真实 inputTokens 占可用预算（窗口 × 70%）的百分比达到该值时触发自动压缩。 */
  thresholdPercent: number
  /** 摘要请求使用的模型；为空时沿用本轮对话模型。 */
  modelId?: string
}

/** 请求级自动重连：固定间隔；429/5xx 仍优先服务端 Retry-After。 */
export interface LocalAgentRetryConfig {
  maxRetries: number
  intervalMs: number
}

/** 运行中可热更新的子 Agent 设置：按“启动时当前设置”生效，不影响主对话冻结前缀。 */
export interface LocalAgentRuntimeSettings {
  browserEnabled: boolean
  /** 页面脚本（browser_evaluate）开关；子 Agent 启动时读取当前设置。 */
  pageScript: boolean
  maxSubagentDepth: number
  /** 单个子 Agent 的墙钟预算（毫秒）；到点中止它自己，父 run 继续。 */
  subagentTimeoutMs: number
  /** 单个子 Agent 的轮次上限（0 = 不限）；到顶后不再给工具，逼它交报告。 */
  subagentMaxSteps: number
  /** 运行任务工具暴露方式：随 run 启动冻结，切换只影响新会话。 */
  runTaskToolMode: LocalAgentRunTaskToolMode
  /** 已解析的子 Agent 模型；缺省跟随父 run 的模型。 */
  subagentModel?: LocalAgentModelConfig
}

export interface LocalAgentConfig {
  enabled: boolean
  /** 独立维护的 Agent 模型清单；导入只复制凭据，不与网关配置联动。 */
  models: LocalAgentModelConfig[]
  activeModelId?: string
  /** 主模型请求级失败（未产生部分流）时自动改用的模型；为空不启用。 */
  fallbackModelId?: string
  commandPolicy: LocalAgentCommandPolicy
  /** 用户自定义 allow 正则：仅能把 parsed 的 safe/mutating 审批提升为自动，不可越级。 */
  commandAllowPatterns: string[]
  /** 用户自定义 deny 正则：把自动执行降回审批。 */
  commandDenyPatterns: string[]
  /** 运行中发送的默认方式（输入框里的队列项仍可单独点「立即发送」）。 */
  sendWhileRunning: LocalAgentSendWhileRunning
  maxFileWriteBytes: number
  compression: LocalAgentCompressionConfig
  /** 全局同时占槽（running/waiting-approval/retrying）的 run 上限；项目内恒为 1。 */
  maxGlobalConcurrentRuns: number
  /** 子 Agent 最大递归层数：主 Agent 为 0；0 表示禁用子 Agent。 */
  maxSubagentDepth: number
  /** 单个子 Agent 的墙钟预算（毫秒）：它自己超时就中止并交回已有产出，不拖死父 run。 */
  subagentTimeoutMs: number
  /** 单个子 Agent 的轮次上限（1 轮 = 一次模型调用 + 一批工具回填）；0 表示不限。 */
  subagentMaxSteps: number
  /** 子 Agent 使用的模型；为空时跟随父 run 的模型。 */
  subagentModelId?: string
  /** 单张图片在上下文估算中的 token 数（视觉模型按像素计费，这里只用于本地预算）。 */
  imageTokenEstimate: number
  /** 用户单条消息最多可附带的图片数。 */
  maxImagesPerMessage: number
  /** 每个 run 内 read_image 注入上下文的图片上限（用户附带的图片同样占额度）；0 = 不限张数。 */
  maxImagesPerRun: number
  /** 每个会话保留的上下文快照份数（-1 = 不限）；更老的快照只在压实时回收。 */
  maxContextsPerThread: number
  /** 网络请求级失败（未产生部分流）的自动重连次数与间隔。 */
  retry: LocalAgentRetryConfig
  /** 内置浏览器（外部 Edge + CDP）能力配置。 */
  browser: LocalAgentBrowserConfig
  /** 运行任务工具暴露方式（merged=app_manage_run_task，split=四个独立工具）；只影响新会话。 */
  runTaskTools: LocalAgentRunTaskToolMode
}

export type LocalAgentRunStatus = 'queued' | 'running' | 'waiting-approval' | 'retrying' | 'success' | 'failed' | 'cancelled' | 'undone' | 'stalled'

/** 运行失败分类：只用于界面文案与重连提示，未知错误仍展示原文。 */
export type LocalAgentErrorCode = 'network' | 'timeout' | 'auth' | 'endpoint-unavailable' | 'rate-limit' | 'server' | 'http' | 'unknown'

/** 单次模型调用返回的 token 用量（不同协议字段已归一）。 */
export interface LocalAgentTokenUsage {
  inputTokens: number
  outputTokens: number
  /** 命中缓存的输入 token（OpenAI prompt_tokens_details / DeepSeek cache hit）。 */
  cachedInputTokens?: number
  /** 推理 token（o 系列或部分网关的 completion_tokens_details）。 */
  reasoningTokens?: number
  /** 写入缓存的输入 token（Kimi cache_write_tokens / DashScope cache_creation_input_tokens）。 */
  cacheWriteInputTokens?: number
}

/** 一次运行内所有模型调用的累计用量。 */
export interface LocalAgentUsageSummary {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  cacheWriteInputTokens: number
  calls: number
}

/** 最近一次模型调用的上下文构成（按真实 inputTokens 归一；分类为估算）。 */
export interface LocalAgentContextBreakdown {
  inputTokens: number
  systemPrompt: number
  tools: number
  messages: number
  currentInput: number
  other: number
}

export function accumulateLocalAgentUsage(current: LocalAgentUsageSummary | undefined, usage: LocalAgentTokenUsage): LocalAgentUsageSummary {
  return {
    inputTokens: (current?.inputTokens ?? 0) + usage.inputTokens,
    outputTokens: (current?.outputTokens ?? 0) + usage.outputTokens,
    cachedInputTokens: (current?.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0),
    reasoningTokens: (current?.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0),
    cacheWriteInputTokens: (current?.cacheWriteInputTokens ?? 0) + (usage.cacheWriteInputTokens ?? 0),
    calls: (current?.calls ?? 0) + 1,
  }
}

export type LocalAgentToolSource = 'builtin' | 'app' | 'external'

export type LocalAgentToolStatus = 'running' | 'success' | 'failed' | 'rejected' | 'waiting-approval' | 'interrupted'

export interface LocalAgentToolDescriptor {
  name: string
  source: LocalAgentToolSource
  available: boolean
  requiresApproval?: boolean
  /** 只读工具：同一轮全是只读调用时可并发执行。 */
  parallelizable?: boolean
  /** 需要模型支持视觉才能使用（例如 read_image）。 */
  requiresVision?: boolean
  /** 经典工具：旧会话冻结的工具面里仍可执行，新会话不再下发（已由 edit_file / app_manage_run_task 替代）。 */
  classic?: boolean
  /** 运行任务工具只在对应的 runTaskTools 模式下下发；其他工具不填。 */
  runTaskMode?: LocalAgentRunTaskToolMode
  /** 需要浏览器受信模式（trustedMode）开启后才真正可用，例如 browser_run。 */
  requiresBrowserTrust?: boolean
  /** 需要页面脚本开关（browser.pageScript）开启后才下发，例如 browser_evaluate。 */
  requiresPageScript?: boolean
}

/** 工具调用的关键参数摘要：第一条即目标，时间线用一行小字展示（运行中也能看见）。 */
export interface LocalAgentToolParam {
  /** 参数名，原样展示：技术标识，不参与翻译。 */
  name: string
  /** 已压成单行的参数值；超长按字符截断。 */
  value: string
}

export interface LocalAgentToolInfo {
  callId: string
  name: string
  source: LocalAgentToolSource
  status: LocalAgentToolStatus
  /** 一句话结果，时间线收起态展示。 */
  summary?: string
  /** 展开态内容：diff、命令输出或读取摘录（已截断）。 */
  detail?: string
  /** 目标文件相对路径或命令文本。 */
  target?: string
  /** 关键参数摘要（第一条即目标）：工具还没结束时也有内容，不必只看状态和耗时。 */
  params?: LocalAgentToolParam[]
  durationMs?: number
  exitCode?: number | null
  errorCode?: string
  /** 命令实际执行的 shell（pwsh / bash (WSL)）；仅 run_command 记录。 */
  shell?: string
  /** update_plan 工具卡的结构化计划快照（渲染成清单，而不是 JSON detail）。 */
  plan?: LocalAgentPlanItem[]
  /** 工具产出的图片（read_image / browser_screenshot）：落盘路径与尺寸，供卡片缩略图查看。 */
  imagePath?: string
  imageMimeType?: string
  imageWidth?: number
  imageHeight?: number
  imageLabel?: string
  /** run_subagent：子 Agent 的目标、进度与最终报告。 */
  subagent?: LocalAgentSubagentInfo
}

/** 子 Agent 在父工具卡上的运行摘要。 */
export interface LocalAgentSubagentInfo {
  callId: string
  goal: string
  /** 子 Agent 深度：主 Agent 为 0。 */
  depth: number
  steps: number
  /** 子 Agent 当前/最近使用的工具，运行中卡片展示。 */
  currentTool?: string
  status: 'running' | 'success' | 'failed' | 'cancelled' | 'stalled' | 'timeout'
  /** 子 Agent 本次调用累计的 token 用量。 */
  usage?: LocalAgentUsageSummary
  /** 完整轨迹落盘位置；界面按需读取，不进入父上下文。 */
  transcriptPath?: string
}

/** 子 Agent 完整轨迹（只读回看，不进入任何模型上下文）。 */
export interface LocalAgentSubagentTranscript {
  callId: string
  goal: string
  context?: string
  depth: number
  model: string
  startedAt: number
  endedAt?: number
  status: 'running' | 'success' | 'failed' | 'cancelled' | 'stalled' | 'timeout'
  messages: LocalAgentMessage[]
}

/** 当前会话冻结的工具/提示词状态：设置变化只影响新对话，界面据此提示。 */
export interface LocalAgentThreadPromptStatus {
  projectId: string
  threadId: string
  frozen: boolean
  frozenBrowserEnabled?: boolean
  currentBrowserEnabled: boolean
  frozenSubagentEnabled?: boolean
  currentSubagentEnabled: boolean
  frozenPageScript?: boolean
  currentPageScript?: boolean
  /** 主对话的工具/技能设置与当前设置不一致，将在新对话生效。 */
  changed: boolean
}

export type LocalAgentPlanStatus = 'pending' | 'in_progress' | 'done'

export interface LocalAgentPlanItem {
  content: string
  status: LocalAgentPlanStatus
}

export type LocalAgentMessageRole = 'user' | 'assistant' | 'tool' | 'system'

/** 续聊回放用的模型消息（含工具调用/结果）。 */
export interface LocalAgentChatMessage {
  role: LocalAgentMessageRole
  content: string
  /**
   * 模型本轮的思考内容。存进上下文是为了让它下一轮看得见自己的推理（否则只会读文件的那类模型会反复重查），
   * 但如何回传上游由模型配置的 reasoningReplay 决定（默认 reasoning_content 字段，界面正文不受影响）。
   */
  reasoning?: string
  /** anthropic extended thinking 原样块（带 signature 才回传；无 signature 仅界面展示）。 */
  thinkingBlocks?: Array<{ thinking: string; signature?: string }>
  /** 用户消息附带的图片引用：落盘路径，发请求前按需转成 data URL（上下文里不存 base64）。 */
  images?: Array<{ path: string; mimeType: string; width?: number; height?: number }>
  /** 仅请求瞬间存在的图片数据（由路径读取生成）；落盘上下文前必须移除。 */
  imageData?: Array<{ mimeType: string; dataUrl: string }>
  /** 合成消息来源标记（read_image 补的图片消息 / 交接式压缩后补的续接提示），用于与真实用户输入区分。 */
  synthetic?: 'read_image' | 'handoff'
  tool_call_id?: string
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
}

/** 流式生成中的工具参数进度：仅界面预览，不落盘。 */
export interface LocalAgentToolStreamProgress {
  name: string
  /** 已生成的参数字符数。 */
  arguments: number
  /** 工具调用 id（上游首个增量里给出，用于和真实工具卡对齐）。 */
  callId?: string
  /** 从已生成的参数里尽力解析出的目标（文件路径 / 命令），解析不到为空。 */
  target?: string
  /** 从半成品参数里已能解析出的关键参数：参数还在生成时卡片就不空。 */
  params?: LocalAgentToolParam[]
}

/** 图片附件：渲染层粘贴后预压缩；dataUrl 只在发送瞬间存在，落盘只保留 path。 */
export interface LocalAgentImageAttachment {
  id: string
  name: string
  mimeType: string
  width: number
  height: number
  /** 落盘后的绝对路径（startRun 之后填充）。 */
  path?: string
  /** 发送前的 data URL；落盘/分发前必须移除。 */
  dataUrl?: string
}

/** 文件附件：项目内文件用相对路径，项目外文件只记绝对路径（本次运行只读放行）。 */
export interface LocalAgentFileAttachment {
  id: string
  name: string
  /** 绝对路径；项目外文件靠它放行读取。 */
  path: string
  /** 项目内相对 POSIX 路径；项目外文件为 null。 */
  relativePath: string | null
  size?: number
  /** 目录引用：只作为路径提示，模型用 list_files 浏览；缺省 = 文件。 */
  kind?: 'file' | 'directory'
}

/**
 * 随消息附带的上下文备注（浏览器标签、网页标注等）。
 * 只进模型侧提示，不写进落盘的消息正文——和文件引用一样，避免把机器格式塞进用户消息。
 */
export interface LocalAgentContextNote {
  id: string
  kind: 'browser-tab' | 'browser-annotation' | 'other'
  /** 一句话标题：界面 chip 与提示小标题共用。 */
  title: string
  /** 交给模型的正文（多行，已由渲染层拼好）。 */
  text: string
}

/** 单条消息最多携带的上下文备注数量与单条正文上限。 */
export const MAX_AGENT_CONTEXT_NOTES = 20
export const MAX_AGENT_CONTEXT_NOTE_TEXT = 4_000

export interface LocalAgentMessage {
  id: string
  role: LocalAgentMessageRole
  content: string
  at: number
  /** 用户消息附带的图片（已落盘，按路径展示）。 */
  attachments?: LocalAgentImageAttachment[]
  /** 用户消息附带引用的文件（不复制，只记路径）。 */
  files?: LocalAgentFileAttachment[]
  /**
   * 用户消息附带的上下文引用（浏览器标签 / 网页标注）：只为界面回看保留 ——
   * 模型侧在发送那一刻已把它们拼进提示，续聊与上下文重建都不会再取这里的正文。
   */
  contextNotes?: LocalAgentContextNote[]
  tool?: LocalAgentToolInfo
  /** 模型思考内容（reasoning）；随最终消息落盘，可在历史里回看。 */
  reasoning?: string
  /** 仅界面状态：该消息仍在流式生成，记录当前正在生成参数的工具。 */
  stream?: LocalAgentToolStreamProgress
  /** 仅界面状态：系统分隔消息仍在处理中（例如演示里的压缩动画）。 */
  pending?: boolean
  /** 压缩分隔消息附带的摘要正文，展开后可查看；旧记录没有该字段。 */
  compressSummary?: string
  /** 记录来源：通过 steering 在运行中注入的用户补充（界面不再单独标注）。 */
  interjection?: boolean
}

/** 右栏审阅：单个会话产出文件的「首次写入前 vs 当前磁盘」diff 数据。 */
export interface LocalAgentChangeDiffResult {
  ok: boolean
  error?: string
  path: string
  kind: 'create' | 'overwrite' | 'delete'
  /** Agent 首次写入前的内容；create 时为空串。 */
  original: string
  /** overwrite 但备份文件缺失（老 run / 清理过 userData）。 */
  backupMissing: boolean
  /** 当前磁盘文本内容；文件缺失、过大或非文本时为 null。 */
  modified: string | null
  /** 磁盘内容与最后一次写入的 afterSha 不一致（Agent 之后被外部修改，或已撤销回滚）。 */
  drifted: boolean
}

/** renderer → main：插话载荷；图片 dataUrl 只在传输瞬间存在。 */
export interface LocalAgentSteerInput {
  text: string
  attachments?: LocalAgentImageAttachment[]
  /** 文件引用（不复制）；主进程按 startRun 同一规则归一化后再下发。 */
  files?: LocalAgentFileAttachment[]
  /** 浏览器标签 / 网页标注等上下文备注。 */
  contextNotes?: LocalAgentContextNote[]
}

/** worker 内部：已受理、等待在模型请求前消费的插话。 */
export interface LocalAgentInterjectionInput {
  messageId: string
  text: string
  attachments: LocalAgentImageAttachment[]
  files: LocalAgentFileAttachment[]
  /** 插话附带的上下文备注（浏览器标签 / 网页标注）。 */
  contextNotes?: LocalAgentContextNote[]
}

/** steering 注入的回执：accepted=false 时界面回填草稿并提示原因。 */
export interface LocalAgentSteerResult {
  accepted: boolean
  reason?: 'no-active-run' | 'finalizing' | 'invalid' | 'timeout' | 'no-worker'
  /** 受理时返回注入消息 id，渲染层按它确认送达。 */
  messageId?: string
}

/** 改动归属：project=项目内相对路径；absolute=项目外绝对路径。 */
export type LocalAgentChangeScope = 'project' | 'absolute'

export interface LocalAgentRunChange {
  /** 写入时的日志序号，撤销时用它定位备份。 */
  seq: number
  /** 旧记录缺省视为 project。 */
  scope?: LocalAgentChangeScope
  /** project 为相对路径；absolute 为绝对路径。 */
  path: string
  kind: 'create' | 'overwrite' | 'delete'
  /** delete 时的条目类型：目录撤销时重建，链接无法恢复。 */
  entryKind?: 'file' | 'directory' | 'link'
  beforeSha: string | null
  /** delete 时为描述删除后不存在的空串。 */
  afterSha: string
  added: number
  removed: number
  at: number
  /** 该改动由子 Agent 发起时记录来源；主 Agent 的改动没有该字段。 */
  subagent?: { callId: string; goal: string; depth: number }
}

export interface LocalAgentRunSummary {
  id: string
  /** 聊天 id；旧运行记录没有该字段时，按 run.id 视为单轮聊天。 */
  threadId?: string
  projectId: string
  projectPath: string
  title: string
  status: LocalAgentRunStatus
  modelId: string
  modelName: string
  model: string
  step: number
  startedAt: number
  endedAt: number | null
  error: string | null
  /** 失败分类；旧记录为空。 */
  errorCode?: LocalAgentErrorCode
  /** 终态前自动重连实际发生的次数。 */
  retryAttempts?: number
  changeCount: number
  commandCount: number
  /** 最近一次模型调用的上下文占用（input+output tokens）；未上报时为空。 */
  contextTokens?: number | null
  /** 本次运行累计的 token 用量（含缓存/推理 token 与调用次数）；旧记录为空。 */
  usage?: LocalAgentUsageSummary
  /** 本次运行启动的子 Agent 调用次数（含嵌套）。 */
  subagentCount?: number
  /** 最近一次模型调用的上下文构成；上游未返回 usage 时为空。 */
  contextBreakdown?: LocalAgentContextBreakdown | null
  /** 最近一次请求实际送出的消息条数；被裁剪时小于 totalMessages。 */
  sentMessages?: number
  /** 本次运行到最近一次请求为止的消息总条数。 */
  totalMessages?: number
  /** 本次运行触发过多少次上下文压缩。 */
  compressionCount?: number
  undoneAt?: number | null
  /** 撤销时实际恢复的文件；下一轮派发时据此提醒模型工作区已回退。 */
  undoReverted?: string[]
  /** 撤销时无法恢复的文件及原因。 */
  undoSkipped?: Array<{ path: string; reason: string }>
  /** 该 run 送达模型时，模型已知的 AGENTS.md 版本（冻结 prompt 的增量更新基线）。 */
  agentsMdDeliveredHash?: string
  /** 仅在该 run 交付了新内容（更新块或重建 system）时记录。 */
  agentsMdDeliveredContent?: string
  /** 最近一次 Git checkpoint 恢复的时间与结果；下一轮派发时提醒模型。 */
  checkpointRestoredAt?: number | null
  checkpointRestoredPaths?: string[]
  checkpointRemovedUntracked?: string[]
  checkpointRestoreSkipped?: Array<{ path: string; reason: string }>
  /** 等待用户确认的命令；页面刷新后据此恢复审批卡。 */
  pendingApproval?: ApprovalRequest
  /** 排队序号（仅 queued 期间有意义）；重启恢复队列按它排序。 */
  queuePosition?: number
  /** 派发失败但保留队列位的原因：非空时 pump 跳过它，等用户点「重试」或撤回。 */
  queueError?: string | null
  /** 命令侧副作用的 git 快照 ref（refs/local-agent/checkpoints/<runId>）；非 git 项目为空。 */
  checkpointRef?: string
  /** run 启动时的 HEAD sha。 */
  baselineHead?: string
  /** 启动时的未跟踪文件清单（恢复时据此算差集）。 */
  untrackedAtStart?: string[]
  untrackedTruncated?: boolean
  checkpointSkipped?: 'not-a-git-repo' | 'capture-failed'
  /** checkpoint 捕获失败原因（git 输出），仅 capture-failed 时有值。 */
  checkpointError?: string
  /** 用户手动命名过会话标题：自动标题逻辑不得再覆盖。 */
  titleLocked?: boolean
}

/**
 * 排队 run 的正文与附件摘要：队列卡要显示用户写的原文和附件本体，
 * 而 run.json 摘要里只有截断标题，正文只在 queued 快照里存在（派发后即删除）。
 */
export interface LocalAgentQueuedRunDetail {
  runId: string
  prompt: string
  /** 已落盘的图片附件（路径引用，渲染层按需读回 dataUrl）。 */
  attachments: LocalAgentImageAttachment[]
  files: LocalAgentFileAttachment[]
  contextNotes: LocalAgentContextNote[]
}

/** checkpoint 恢复预览：只列工作区将发生变化的文件。 */
export interface LocalAgentCheckpointPreview {
  ok: boolean
  error?: string
  files: Array<{ path: string; userModifiedAfterRun: boolean }>
  /** run 期间新增的未跟踪文件（仅列出，恢复=可选逐个删除）。 */
  newUntracked: string[]
  truncated?: boolean
}

export interface LocalAgentCheckpointRestoreResult {
  ok: boolean
  restored: string[]
  removed: string[]
  skipped: Array<{ path: string; reason: string }>
  error?: string
}

export interface LocalAgentRunDetail {
  summary: LocalAgentRunSummary
  messages: LocalAgentMessage[]
  changes: LocalAgentRunChange[]
  journal: LocalAgentJournalEntry[]
}

/**
 * 桌面窗口上报的「待发送队列」条目：渲染进程里排着、还没进主进程 run 队列的消息。
 * 只用于展示（会话卡片的排队图标与手机端的只读展示），不参与任何调度。
 */
export interface LocalAgentPendingSendEntry {
  projectId: string
  threadId: string
  /** 该会话在这个窗口里待发送的条数。 */
  count: number
}

/** 一个窗口的整份快照：`[]` 表示这个窗口已经没有待发送消息。 */
export type LocalAgentPendingSendSnapshot = LocalAgentPendingSendEntry[]

export interface LocalAgentThreadSummary {
  id: string
  projectId: string
  projectPath: string
  title: string
  status: LocalAgentRunStatus
  createdAt: number
  updatedAt: number
  lastRunId: string
  runCount: number
  changeCount: number
  /** 当前活跃 run 的开始时间；没有活跃 run 时为 null。远程设备据此本地计时，不必等目录刷新。 */
  activeRunStartedAt: number | null
  modelId: string
  modelName: string
  model: string
  error: string | null
  contextTokens: number | null
  /** 会话标题由用户手动设定，不再随自动生成变化。 */
  titleLocked?: boolean
  /** 归档时间戳：非空即已归档（侧栏隐藏，只在设置页可查看/恢复）。 */
  archivedAt?: number | null
  /** 估算花费（两种币种各一份）：桌面按模型单价算好随目录下发，手机列表直接展示。 */
  spend?: { CNY?: number; USD?: number }
}

/**
 * 已归档会话索引项：标题与项目路径是归档那一刻的快照，
 * 设置页据此渲染列表，不必为了看一眼归档项把整份 run 列表读回来。
 */
export interface LocalAgentArchivedThread {
  projectId: string
  threadId: string
  archivedAt: number
  title: string
  projectPath: string
}

/** 归档索引的复合键：跳项目列表里 projectId + threadId 才不会撞车。 */
export function localAgentThreadArchiveKey(projectId: string, threadId: string): string {
  return `${projectId}\u0000${threadId}`
}

/** 删除会话：失败时 error 为稳定错误码（thread-running / thread-not-found）。 */
export interface LocalAgentDeleteThreadResult {
  ok: boolean
  error?: string
}

/** 删除单轮：删到最后一轮时会连会话一起删除，threadDeleted 用于界面回到新建态。 */
export interface LocalAgentDeleteRunResult {
  ok: boolean
  error?: string
  threadId?: string
  threadDeleted?: boolean
}

export interface LocalAgentJournalEntry {
  seq: number
  ts: number
  type: string
  [key: string]: unknown
}

export type LocalAgentRunEvent =
  | {
      kind: 'status'
      projectId: string
      runId: string
      /** 所属会话；角标按会话记未读完成，旧记录回落为 runId。 */
      threadId?: string
      status: LocalAgentRunStatus
      /** 这一轮的开始时间（桌面时钟）：手机端据此本地累计耗时，不依赖目录刷新时机。 */
      startedAt?: number
      step?: number
      error?: string | null
      errorCode?: LocalAgentErrorCode
      retryAttempts?: number
      changeCount?: number
      contextTokens?: number | null
      contextBreakdown?: LocalAgentContextBreakdown | null
      sentMessages?: number
      totalMessages?: number
    }
  /**
   * 新一轮已落盘：广播 run 摘要，让「不是发起方」的窗口（手机通过远程网关发起的 run、另一个 Agent 窗口）
   * 不必等读盘就能立刻把这一轮接进列表与会话（状态环、停止按钮、时间线）；正文后续由
   * message / message-delta 事件按 runId 填入。已看过该轮的窗口重复收到时为幂等更新。
   */
  | { kind: 'run-started'; projectId: string; runId: string; threadId: string; summary: LocalAgentRunSummary }
  | { kind: 'message'; projectId: string; runId: string; message: LocalAgentMessage }
  /**
   * 流式输出期间的临时消息快照：只用于界面渲染，不落盘、不进审计日志。
   * 正文与思考都推完整快照（量级很小），渲染端整条替换，页面中途挂载/事件丢失也不会拼错文本。
   */
  | {
      kind: 'message-delta'
      projectId: string
      runId: string
      messageId: string
      content: string
      reasoning?: string
      tool?: LocalAgentToolStreamProgress
      at: number
    }
  | { kind: 'approval-resolved'; projectId: string; runId: string; approvalId: string; approved: boolean }
  /** 会话重命名：runId 为线程首条 run；title/locked 同步进所有窗口的列表与标题。 */
  | { kind: 'thread-renamed'; projectId: string; runId: string; threadId: string; title: string; locked: boolean }
  /** 请求级自动重连：第 attempt 次重试前推送，界面据此展示「k/N 次、Xs 后重连」。 */
  | { kind: 'retry'; projectId: string; runId: string /** 所属会话：界面按会话收敛重连提示。 */; threadId?: string; attempt: number; maxRetries: number; delayMs: number; errorCode: LocalAgentErrorCode }
  /** 手动压缩的摘要流式进度：只用于界面预览，不落盘。 */
  | { kind: 'compress-progress'; projectId: string; threadId: string; content: string }
  /**
   * 危险命令批准后的「以后不再询问」候选：先只推给界面攒着，等该 run 结束才在对话末尾提示保存，
   * 这样选择出现在「对话结束后」，也不会打断正在跑的一轮。
   */
  | { kind: 'command-rules-suggested'; projectId: string; runId: string; threadId?: string; item: LocalAgentCommandSuggestion }

/**
 * 内置 Agent 生命周期钩子事件：主进程侧（supervisor）在挂起审批与运行终态时发出，
 * 由装配层映射为 AgentHookEnvelope 注入 Hook 网关，供 Agent 日志与飞书通知复用同一条链路。
 */
export type LocalAgentLifecycleHookEvent =
  | { kind: 'ask-user'; projectId: string; projectPath: string; approval: ApprovalRequest }
  | { kind: 'approval'; projectId: string; projectPath: string; approval: ApprovalRequest }
  | { kind: 'run-finished'; projectId: string; projectPath: string; runId: string; threadId?: string; status: LocalAgentRunStatus; error?: string | null }

export interface LocalAgentStartRunRequest {
  projectId: string
  /** 续聊时传入；为空表示新聊天，第一轮 runId 即聊天 id。 */
  threadId?: string
  modelId: string
  prompt: string
  /** 粘贴的图片（已由渲染层压缩）；文本与图片至少有一项。 */
  attachments?: LocalAgentImageAttachment[]
  /** 粘贴/拖入的文件（只记路径，不复制）；项目外文件对本次运行只读放行。 */
  files?: LocalAgentFileAttachment[]
  /** 浏览器标签 / 网页标注等上下文备注；只进模型提示，不写落盘正文。 */
  contextNotes?: LocalAgentContextNote[]
}

export type LocalAgentStartRunResult = { ok: true; runId: string; threadId: string } | { ok: false; error: string }

/** 审批/提问 toast 的目标会话：项目为空表示全局（demo/无项目）入口。 */
export interface LocalAgentOpenThreadRequest {
  projectId?: string
  threadId?: string
}

export type LocalAgentCompressErrorCode = 'active-run' | 'run-not-found' | 'no-context' | 'no-model' | 'nothing-to-compress' | 'empty-summary' | 'failed'

export interface LocalAgentCompressResult {
  ok: boolean
  beforeMessages?: number
  afterMessages?: number
  summary?: string
  /** 已知失败原因的代码，界面按 i18n 渲染；未知失败只有 error 原文。 */
  errorCode?: LocalAgentCompressErrorCode
  error?: string
}

export interface LocalAgentUndoResult {
  ok: boolean
  reverted: string[]
  skipped: Array<{ path: string; reason: string }>
  error?: string
}

/** 会话落盘位置（排查用）：一个会话一套目录，消息/审计/上下文/备份都在里面。 */
export interface LocalAgentStoragePaths {
  threadDir: string | null
  /** 旧布局的轮次目录；新布局下为 null。 */
  runDir: string | null
}

/** 会话数据落点总览：设置页展示与迁移结果共用。 */
export interface LocalAgentStorageInfo {
  /** 新位置：用户 home 下，不随应用安装位置/版本迁移。 */
  dataRoot: string
  /** 旧位置：userData 下，仅作为搬迁来源保留。 */
  legacyRoot: string
  /** 旧位置是否还存在（存在才值得搬迁）。 */
  legacyExists: boolean
  /** 新位置已有的会话数。 */
  threadCount: number
  /** 旧位置待搬迁的会话数。 */
  legacyThreadCount: number
  /** 上次搬迁完成时间；从未搬迁时缺省。 */
  lastRelocatedAt?: number
  /** 上次“备份并清除旧目录”的备份位置；从未清除时缺省。 */
  lastBackupPath?: string
  /** 上次清除旧目录的时间；从未清除时缺省。 */
  lastClearedAt?: number
}

/** 一次性搬迁结果：只复制不删除，可重复执行。 */
export interface LocalAgentStorageRelocationResult {
  ok: boolean
  copied: number
  skipped: number
  failed: Array<{ path: string; error: string }>
  info: LocalAgentStorageInfo
}

/** 清除旧目录的结果：先备份、备份完整才删除。 */
export interface LocalAgentStorageCleanupResult {
  ok: boolean
  /** 备份目录；没有旧目录可清时为 null。 */
  backupPath: string | null
  backedUpFiles: number
  /** 旧目录是否已被删除；false 表示备份失败或删除失败而保留了下来。 */
  cleared: boolean
  failed: Array<{ path: string; error: string }>
  error?: string
  info: LocalAgentStorageInfo
}

/** 存储占用分类：让设置页能说清“到底谁在占盘”。 */
export type LocalAgentStorageUsageCategoryKey = 'contexts' | 'backups' | 'logs' | 'attachments' | 'subagents' | 'threads' | 'migrationBackups'

export interface LocalAgentStorageUsageCategory {
  key: LocalAgentStorageUsageCategoryKey
  bytes: number
  fileCount: number
}

/** 会话目录占用明细：与会话数据同一套扫描口径，另附旧位置清除时留下的整份备份。 */
export interface LocalAgentStorageUsage {
  dataRoot: string
  /** 会话目录总占用（不含旧位置备份）。 */
  totalBytes: number
  fileCount: number
  categories: LocalAgentStorageUsageCategory[]
  /** 旧位置清除时留下的整份备份目录。 */
  migrationBackupPath: string
  migrationBackupBytes: number
  migrationBackupFiles: number
}

/** 压实结果：重写了多少追加日志、省下多少字节、回收了多少旧上下文、转换了多少旧备份。 */
export interface LocalAgentStorageCompactResult {
  ok: boolean
  threads: number
  compactedFiles: number
  bytesBefore: number
  bytesAfter: number
  prunedContexts: number
  /** 旧版内联备份改成「指针 + 内容仓库」的条数。 */
  convertedBackups: number
  error?: string
}

/** 上下文查看结果：delivered=false 表示该轮请求没有送达模型，展示的是当时组装、准备发送的内容。 */
export interface LocalAgentRunContextView {
  messages: LocalAgentChatMessage[]
  delivered: boolean
  /**
   * 快照实际来自哪一轮：本轮自己的快照在首个请求前就会预写（收尾时覆盖为最终版），
   * 预写也会缺（排队中、worker 未启动、首个请求前就失败），这时退回同一会话最近一份可用快照，由本字段标出来源，界面据此显示「上一次」的标识。
   */
  sourceRunId?: string | null
  /** 退回快照所属轮次的结束（未结束则为启动）时间，用于说明「上一次」是什么时候的。 */
  sourceAt?: number | null
}

export type LocalAgentImportSource = 'gateway' | 'ai-commit'

export interface LocalAgentImportResult {
  config: LocalAgentConfig
  imported: string[]
  skipped: string[]
}

export const DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES = 2 * 1024 * 1024
export const MIN_LOCAL_AGENT_MAX_FILE_WRITE_BYTES = 64 * 1024
export const MAX_LOCAL_AGENT_MAX_FILE_WRITE_BYTES = 8 * 1024 * 1024
export const DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW = 200_000
export const MIN_LOCAL_AGENT_CONTEXT_WINDOW = 1_000
export const MAX_LOCAL_AGENT_CONTEXT_WINDOW = 10_000_000
export const DEFAULT_LOCAL_AGENT_COMPRESSION_THRESHOLD = 80
export const MIN_LOCAL_AGENT_COMPRESSION_THRESHOLD = 50
export const MAX_LOCAL_AGENT_COMPRESSION_THRESHOLD = 95
export const DEFAULT_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS = 4
export const MIN_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS = 1
export const MAX_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS = 12
export const DEFAULT_LOCAL_AGENT_MAX_SUBAGENT_DEPTH = 2
export const MIN_LOCAL_AGENT_MAX_SUBAGENT_DEPTH = 0
export const MAX_LOCAL_AGENT_MAX_SUBAGENT_DEPTH = 6
/** 单个子 Agent 的墙钟预算：到点只中止它自己，并把已有产出交回父 run。 */
export const DEFAULT_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS = 10 * 60_000
export const MIN_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS = 60_000
export const MAX_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS = 60 * 60_000
/**
 * 子 Agent 轮次上限：到顶后不再给工具，强制它把已有结论写成最终报告。
 * 主 run 不受此限，只靠无进展护栏提醒，不主动截断。0 表示不设上限。
 */
export const DEFAULT_LOCAL_AGENT_SUBAGENT_MAX_STEPS = 60
export const MIN_LOCAL_AGENT_SUBAGENT_MAX_STEPS = 0
export const MAX_LOCAL_AGENT_SUBAGENT_MAX_STEPS = 200
export const DEFAULT_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD = 12
/** -1 表示不得回收（不限）：0 在本仓库其它配置里普遍表示“禁用”，用负数避免歧义。 */
export const MIN_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD = -1
export const MAX_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD = 200
export const DEFAULT_LOCAL_AGENT_RETRY_MAX_RETRIES = 2
export const MIN_LOCAL_AGENT_RETRY_MAX_RETRIES = 0
export const MAX_LOCAL_AGENT_RETRY_MAX_RETRIES = 10
export const DEFAULT_LOCAL_AGENT_RETRY_INTERVAL_MS = 3_000
export const MIN_LOCAL_AGENT_RETRY_INTERVAL_MS = 1_000
export const MAX_LOCAL_AGENT_RETRY_INTERVAL_MS = 30_000
export const DEFAULT_LOCAL_AGENT_RETRY_CONFIG: LocalAgentRetryConfig = {
  maxRetries: DEFAULT_LOCAL_AGENT_RETRY_MAX_RETRIES,
  intervalMs: DEFAULT_LOCAL_AGENT_RETRY_INTERVAL_MS,
}

/** 单张图片的本地上下文估算（≈1568px 视觉块的经验值）；仅用于预算与压缩触发，不影响上游计费。 */
export const DEFAULT_LOCAL_AGENT_IMAGE_TOKENS = 1_105
export const MIN_LOCAL_AGENT_IMAGE_TOKENS = 100
export const MAX_LOCAL_AGENT_IMAGE_TOKENS = 8_000

export const DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE = 4
export const MIN_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE = 1
export const MAX_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE = 10
export const DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN = 6
/** 0 = 不限张数（与本仓库 subagentMaxSteps 的 0 语义一致）：此时只剩每 run 的图片字节预算兜底。 */
export const MIN_LOCAL_AGENT_MAX_IMAGES_PER_RUN = 0
export const MAX_LOCAL_AGENT_MAX_IMAGES_PER_RUN = 100

export const DEFAULT_LOCAL_AGENT_COMPRESSION_CONFIG: LocalAgentCompressionConfig = {
  enabled: true,
  thresholdPercent: DEFAULT_LOCAL_AGENT_COMPRESSION_THRESHOLD,
  modelId: undefined,
}

export const DEFAULT_LOCAL_AGENT_CONFIG: LocalAgentConfig = {
  enabled: false,
  models: [],
  activeModelId: undefined,
  fallbackModelId: undefined,
  commandPolicy: 'auto',
  commandAllowPatterns: [],
  commandDenyPatterns: [],
  sendWhileRunning: 'queue',
  maxFileWriteBytes: DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES,
  compression: DEFAULT_LOCAL_AGENT_COMPRESSION_CONFIG,
  maxGlobalConcurrentRuns: DEFAULT_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS,
  maxSubagentDepth: DEFAULT_LOCAL_AGENT_MAX_SUBAGENT_DEPTH,
  subagentTimeoutMs: DEFAULT_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS,
  subagentMaxSteps: DEFAULT_LOCAL_AGENT_SUBAGENT_MAX_STEPS,
  subagentModelId: undefined,
  imageTokenEstimate: DEFAULT_LOCAL_AGENT_IMAGE_TOKENS,
  maxImagesPerMessage: DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE,
  maxImagesPerRun: DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN,
  maxContextsPerThread: DEFAULT_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD,
  retry: DEFAULT_LOCAL_AGENT_RETRY_CONFIG,
  browser: { ...DEFAULT_LOCAL_AGENT_BROWSER_CONFIG },
  runTaskTools: DEFAULT_LOCAL_AGENT_RUN_TASK_TOOL_MODE,
}

/** Phase 1 可用工具：文件读写/搜索 + 终端命令（命令默认逐次审批）。 */
export const LOCAL_AGENT_TOOL_DESCRIPTORS: readonly LocalAgentToolDescriptor[] = [
  { name: 'list_files', source: 'builtin', available: true, parallelizable: true },
  { name: 'read_file', source: 'builtin', available: true, parallelizable: true },
  /** 读图片：结果只回文本，图片经后续合成 user 消息进入上下文；不可并发。 */
  { name: 'read_image', source: 'builtin', available: true, requiresVision: true },
  { name: 'read_skill', source: 'builtin', available: true, parallelizable: true },
  { name: 'search_text', source: 'builtin', available: true, parallelizable: true },
  { name: 'ask_user', source: 'builtin', available: true },
  { name: 'update_plan', source: 'builtin', available: true },
  { name: 'run_subagent', source: 'builtin', available: true, parallelizable: true },
  { name: 'write_file', source: 'builtin', available: true },
  { name: 'edit_file', source: 'builtin', available: true },
  { name: 'replace_in_file', source: 'builtin', available: true, classic: true },
  { name: 'patch_file', source: 'builtin', available: true, classic: true },
  { name: 'delete_file', source: 'builtin', available: true },
  { name: 'memory_save', source: 'builtin', available: true },
  { name: 'run_command', source: 'builtin', available: true, requiresApproval: true },
  { name: 'app_read_requirement', source: 'app', available: true, parallelizable: true },
  { name: 'app_search_transcripts', source: 'app', available: true, parallelizable: true },
  { name: 'app_git_diff', source: 'app', available: true, parallelizable: true },
  { name: 'app_set_thread_title', source: 'app', available: true },
  { name: 'app_manage_run_task', source: 'app', available: true, runTaskMode: 'merged' },
  { name: 'app_list_run_tasks', source: 'app', available: true, parallelizable: true, runTaskMode: 'split' },
  { name: 'app_start_run_task', source: 'app', available: true, runTaskMode: 'split' },
  { name: 'app_stop_run_task', source: 'app', available: true, runTaskMode: 'split' },
  { name: 'app_get_run_task_output', source: 'app', available: true, parallelizable: true, runTaskMode: 'split' },
  { name: 'app_capture_snapshot', source: 'app', available: false },
  { name: 'browser_navigate', source: 'app', available: true },
  { name: 'browser_open_file', source: 'app', available: true },
  { name: 'browser_snapshot', source: 'app', available: true },
  { name: 'browser_click', source: 'app', available: true, classic: true },
  { name: 'browser_type', source: 'app', available: true, classic: true },
  { name: 'browser_press_key', source: 'app', available: true, classic: true },
  { name: 'browser_select_option', source: 'app', available: true, classic: true },
  { name: 'browser_hover', source: 'app', available: true, classic: true },
  { name: 'browser_scroll', source: 'app', available: true, classic: true },
  /** 等待引擎恢复默认下发：新会话不再截图轮询/sleep。 */
  { name: 'browser_wait_for', source: 'app', available: true },
  { name: 'browser_screenshot', source: 'app', available: true, requiresVision: true, classic: true },
  { name: 'browser_tabs', source: 'app', available: true },
  /** 标签自己的运行视口：页面布局尺寸，与用户面板/窗口尺寸互不影响。 */
  { name: 'browser_set_viewport', source: 'app', available: true },
  { name: 'browser_close', source: 'app', available: true },
  { name: 'browser_steps', source: 'app', available: true },
  { name: 'browser_run', source: 'app', available: true, requiresBrowserTrust: true },
  /** 页面脚本与样式：脚本受 pageScript 开关控制，样式注入不依赖脚本开关。 */
  { name: 'browser_evaluate', source: 'app', available: true, requiresPageScript: true },
  { name: 'browser_inject_css', source: 'app', available: true },
  /** 预留：下载管理不单独下发（下载由页面触发并走审批）。 */
  { name: 'browser_download', source: 'app', available: false },
  { name: 'ext_mcp_tool', source: 'external', available: false },
  { name: 'ext_http_request', source: 'external', available: false },
]

export const LOCAL_AGENT_BUILTIN_TOOL_NAMES: readonly string[] = LOCAL_AGENT_TOOL_DESCRIPTORS.filter((tool) => tool.source === 'builtin' && tool.available).map((tool) => tool.name)

export function normalizeLocalAgentCompressionConfig(value: unknown): LocalAgentCompressionConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_LOCAL_AGENT_COMPRESSION_CONFIG }
  const record = value as Record<string, unknown>
  return {
    enabled: record.enabled === false ? false : true,
    thresholdPercent: clampNumber(record.thresholdPercent, DEFAULT_LOCAL_AGENT_COMPRESSION_THRESHOLD, MIN_LOCAL_AGENT_COMPRESSION_THRESHOLD, MAX_LOCAL_AGENT_COMPRESSION_THRESHOLD),
    modelId: normalizeOptionalString(record.modelId),
  }
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(num)))
}

function normalizeOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeOptionalNumber(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const num = Number(value)
  if (!Number.isFinite(num)) return undefined
  return Math.min(max, Math.max(min, Math.trunc(num)))
}

/** 未知值一律丢弃（缺省按 field 解析），避免配置里留下拼写错误却静默生效。 */
function normalizeLocalAgentReasoningReplay(value: unknown): LocalAgentReasoningReplay | undefined {
  return value === 'field' || value === 'merge' || value === 'auto' || value === 'drop' ? value : undefined
}

/** 模型实际使用的回传方式：auto 交给请求层逐步降级，其余原样返回；anthropic 不走这条路径。 */
export function resolveLocalAgentReasoningReplay(model: Pick<LocalAgentModelConfig, 'reasoningReplay'>): LocalAgentReasoningReplay {
  return model.reasoningReplay ?? DEFAULT_LOCAL_AGENT_REASONING_REPLAY
}

export function normalizeLocalAgentModel(value: unknown): LocalAgentModelConfig | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = normalizeOptionalString(record.id)
  if (!id) return null
  const protocol: LocalAgentModelProtocol = record.protocol === 'anthropic_messages' ? 'anthropic_messages' : record.protocol === 'openai_responses' ? 'openai_responses' : 'openai_chat'
  const source: LocalAgentModelSource = record.source === 'import-gateway' || record.source === 'import-ai-commit' ? record.source : 'manual'
  const temperature = Number(record.temperature)
  return {
    id,
    name: normalizeOptionalString(record.name) ?? id,
    protocol,
    baseUrl: normalizeOptionalString(record.baseUrl) ?? '',
    apiKey: normalizeOptionalString(record.apiKey),
    apiKeyEnv: normalizeOptionalString(record.apiKeyEnv),
    model: normalizeOptionalString(record.model) ?? '',
    temperature: Number.isFinite(temperature) ? Math.min(2, Math.max(0, temperature)) : undefined,
    maxTokens: normalizeOptionalNumber(record.maxTokens, 1, 1_000_000),
    extendedThinking: record.extendedThinking === 'enabled' ? 'enabled' : undefined,
    reasoningReplay: normalizeLocalAgentReasoningReplay(record.reasoningReplay),
    contextWindow: normalizeOptionalNumber(record.contextWindow, MIN_LOCAL_AGENT_CONTEXT_WINDOW, MAX_LOCAL_AGENT_CONTEXT_WINDOW),
    // 老配置没有该字段：按 false 迁移，不因为协议是 openai_chat 就假定支持视觉。
    supportsVision: record.supportsVision === true,
    upstreamTools: record.upstreamTools === true,
    pricing: normalizeLocalAgentModelPricing(record.pricing),
    source,
    importedFrom: normalizeOptionalString(record.importedFrom),
    enabled: record.enabled === false ? false : true,
  }
}

export function normalizeLocalAgentConfig(value: unknown): LocalAgentConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_LOCAL_AGENT_CONFIG, models: [], browser: { ...DEFAULT_LOCAL_AGENT_BROWSER_CONFIG } }
  const record = value as Record<string, unknown>
  const seen = new Set<string>()
  const models: LocalAgentModelConfig[] = []
  if (Array.isArray(record.models)) {
    for (const entry of record.models) {
      const model = normalizeLocalAgentModel(entry)
      if (!model || seen.has(model.id)) continue
      seen.add(model.id)
      models.push(model)
    }
  }
  const requestedActive = normalizeOptionalString(record.activeModelId)
  const activeModelId = requestedActive && models.some((model) => model.id === requestedActive) ? requestedActive : models[0]?.id
  const requestedFallback = normalizeOptionalString(record.fallbackModelId)
  const fallbackModelId = requestedFallback && requestedFallback !== activeModelId && models.some((model) => model.id === requestedFallback) ? requestedFallback : undefined
  const requestedSubagentModel = normalizeOptionalString(record.subagentModelId)
  const subagentModelId = requestedSubagentModel && models.some((model) => model.id === requestedSubagentModel) ? requestedSubagentModel : undefined
  return {
    enabled: record.enabled === true,
    models,
    activeModelId,
    fallbackModelId,
    commandPolicy: record.commandPolicy === 'disabled' ? 'disabled' : record.commandPolicy === 'full' ? 'full' : record.commandPolicy === 'ask' ? 'ask' : 'auto',
    commandAllowPatterns: normalizePatternList(record.commandAllowPatterns),
    commandDenyPatterns: normalizePatternList(record.commandDenyPatterns),
    sendWhileRunning: record.sendWhileRunning === 'interject' ? 'interject' : 'queue',
    maxFileWriteBytes: clampNumber(record.maxFileWriteBytes, DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES, MIN_LOCAL_AGENT_MAX_FILE_WRITE_BYTES, MAX_LOCAL_AGENT_MAX_FILE_WRITE_BYTES),
    compression: normalizeLocalAgentCompressionConfig(record.compression),
    maxGlobalConcurrentRuns: clampNumber(record.maxGlobalConcurrentRuns, DEFAULT_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS, MIN_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS, MAX_LOCAL_AGENT_MAX_GLOBAL_CONCURRENT_RUNS),
    maxSubagentDepth: clampNumber(record.maxSubagentDepth, DEFAULT_LOCAL_AGENT_MAX_SUBAGENT_DEPTH, MIN_LOCAL_AGENT_MAX_SUBAGENT_DEPTH, MAX_LOCAL_AGENT_MAX_SUBAGENT_DEPTH),
    subagentTimeoutMs: clampNumber(record.subagentTimeoutMs, DEFAULT_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS, MIN_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS, MAX_LOCAL_AGENT_SUBAGENT_TIMEOUT_MS),
    subagentMaxSteps: clampNumber(record.subagentMaxSteps, DEFAULT_LOCAL_AGENT_SUBAGENT_MAX_STEPS, MIN_LOCAL_AGENT_SUBAGENT_MAX_STEPS, MAX_LOCAL_AGENT_SUBAGENT_MAX_STEPS),
    subagentModelId,
    imageTokenEstimate: clampNumber(record.imageTokenEstimate, DEFAULT_LOCAL_AGENT_IMAGE_TOKENS, MIN_LOCAL_AGENT_IMAGE_TOKENS, MAX_LOCAL_AGENT_IMAGE_TOKENS),
    maxImagesPerMessage: clampNumber(record.maxImagesPerMessage, DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE, MIN_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE, MAX_LOCAL_AGENT_MAX_IMAGES_PER_MESSAGE),
    maxImagesPerRun: clampNumber(record.maxImagesPerRun, DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN, MIN_LOCAL_AGENT_MAX_IMAGES_PER_RUN, MAX_LOCAL_AGENT_MAX_IMAGES_PER_RUN),
    maxContextsPerThread: clampNumber(record.maxContextsPerThread, DEFAULT_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD, MIN_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD, MAX_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD),
    retry: normalizeLocalAgentRetryConfig(record.retry),
    browser: normalizeLocalAgentBrowserConfig(record.browser),
    runTaskTools: record.runTaskTools === 'split' ? 'split' : DEFAULT_LOCAL_AGENT_RUN_TASK_TOOL_MODE,
  }
}

export function normalizeLocalAgentRetryConfig(value: unknown): LocalAgentRetryConfig {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    maxRetries: clampNumber(record.maxRetries, DEFAULT_LOCAL_AGENT_RETRY_MAX_RETRIES, MIN_LOCAL_AGENT_RETRY_MAX_RETRIES, MAX_LOCAL_AGENT_RETRY_MAX_RETRIES),
    intervalMs: clampNumber(record.intervalMs, DEFAULT_LOCAL_AGENT_RETRY_INTERVAL_MS, MIN_LOCAL_AGENT_RETRY_INTERVAL_MS, MAX_LOCAL_AGENT_RETRY_INTERVAL_MS),
  }
}

function normalizePatternList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim())
    .slice(0, 50)
}

/** 从 AI 网关 Provider 复制成独立模型配置；三种协议都可直接用于 Agent 工具调用。 */
export function localAgentModelFromGatewayProvider(provider: AiGatewayProviderConfig): LocalAgentModelConfig | null {
  if (!provider.id || !provider.baseUrl) return null
  const sourceModel = provider.modelMap ? Object.keys(provider.modelMap)[0] : undefined
  return {
    id: `gateway-${provider.id}`,
    name: provider.name || provider.id,
    protocol: provider.protocol === 'anthropic_messages' ? 'anthropic_messages' : provider.protocol === 'openai_responses' ? 'openai_responses' : 'openai_chat',
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    apiKeyEnv: provider.apiKeyEnv,
    model: sourceModel ?? '',
    source: 'import-gateway',
    importedFrom: `ai-gateway:${provider.id}`,
    enabled: true,
  }
}
