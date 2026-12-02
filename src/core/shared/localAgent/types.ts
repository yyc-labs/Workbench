import type { ApprovalRequest } from '../approval/types'
import type { AiGatewayProviderConfig } from '../types/gateway'

/** 本地 Agent 模型协议：Phase 1 只接通 OpenAI Chat（DeepSeek 等兼容端点）。 */
export type LocalAgentModelProtocol = 'openai_chat' | 'anthropic_messages'

export type LocalAgentModelSource = 'manual' | 'import-gateway' | 'import-ai-commit'

export interface LocalAgentModelConfig {
  id: string
  name: string
  protocol: LocalAgentModelProtocol
  baseUrl: string
  apiKey?: string
  apiKeyEnv?: string
  model: string
  temperature?: number
  /** 模型上下文窗口（tokens）；缺省用 DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW。 */
  contextWindow?: number
  source?: LocalAgentModelSource
  importedFrom?: string
  enabled?: boolean
}

export type LocalAgentCommandPolicy = 'ask' | 'disabled'

/** Agent 工具摘要等文案使用的语言（主进程已解析 system）。 */
export type LocalAgentLocale = 'zh-CN' | 'en-US'

export interface LocalAgentCompressionConfig {
  enabled: boolean
  /** 最近一次真实 inputTokens 占窗口的百分比达到该值时触发自动压缩。 */
  thresholdPercent: number
  /** 压缩时按窗口比例保留最近上下文，至少保留最近一轮。 */
  keepPercent: number
  /** 摘要请求使用的模型；为空时沿用本轮对话模型。 */
  modelId?: string
}

export interface LocalAgentConfig {
  enabled: boolean
  /** 独立维护的 Agent 模型清单；导入只复制凭据，不与网关配置联动。 */
  models: LocalAgentModelConfig[]
  activeModelId?: string
  maxSteps: number
  commandPolicy: LocalAgentCommandPolicy
  maxFileWriteBytes: number
  compression: LocalAgentCompressionConfig
}

export type LocalAgentRunStatus = 'running' | 'waiting-approval' | 'success' | 'failed' | 'cancelled' | 'undone' | 'max-steps'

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

export type LocalAgentToolStatus = 'running' | 'success' | 'failed' | 'rejected' | 'waiting-approval'

export interface LocalAgentToolDescriptor {
  name: string
  source: LocalAgentToolSource
  available: boolean
  requiresApproval?: boolean
  /** 只读工具：同一轮全是只读调用时可并发执行。 */
  parallelizable?: boolean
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
  durationMs?: number
  exitCode?: number | null
  errorCode?: string
}

export type LocalAgentMessageRole = 'user' | 'assistant' | 'tool' | 'system'

/** 续聊回放用的模型消息（含工具调用/结果）。 */
export interface LocalAgentChatMessage {
  role: LocalAgentMessageRole
  content: string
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
}

export interface LocalAgentMessage {
  id: string
  role: LocalAgentMessageRole
  content: string
  at: number
  tool?: LocalAgentToolInfo
  /** 模型思考内容（reasoning）；随最终消息落盘，可在历史里回看。 */
  reasoning?: string
  /** 仅界面状态：该消息仍在流式生成，记录当前正在生成参数的工具。 */
  stream?: LocalAgentToolStreamProgress
  /** 仅界面状态：系统分隔消息仍在处理中（例如演示里的压缩动画）。 */
  pending?: boolean
  /** 压缩分隔消息附带的摘要正文，展开后可查看；旧记录没有该字段。 */
  compressSummary?: string
}

export interface LocalAgentRunChange {
  /** 写入时的日志序号，撤销时用它定位备份。 */
  seq: number
  path: string
  kind: 'create' | 'overwrite'
  beforeSha: string | null
  afterSha: string
  added: number
  removed: number
  at: number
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
  maxSteps: number
  startedAt: number
  endedAt: number | null
  error: string | null
  changeCount: number
  commandCount: number
  /** 最近一次模型调用的上下文占用（input+output tokens）；未上报时为空。 */
  contextTokens?: number | null
  /** 本次运行累计的 token 用量（含缓存/推理 token 与调用次数）；旧记录为空。 */
  usage?: LocalAgentUsageSummary
  /** 最近一次模型调用的上下文构成；上游未返回 usage 时为空。 */
  contextBreakdown?: LocalAgentContextBreakdown | null
  /** 本次运行触发过多少次上下文压缩。 */
  compressionCount?: number
  undoneAt?: number | null
  /** 等待用户确认的命令；页面刷新后据此恢复审批卡。 */
  pendingApproval?: ApprovalRequest
}

export interface LocalAgentRunDetail {
  summary: LocalAgentRunSummary
  messages: LocalAgentMessage[]
  changes: LocalAgentRunChange[]
  journal: LocalAgentJournalEntry[]
}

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
  modelId: string
  modelName: string
  model: string
  error: string | null
  contextTokens: number | null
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
      status: LocalAgentRunStatus
      step?: number
      maxSteps?: number
      error?: string | null
      changeCount?: number
      contextTokens?: number | null
      contextBreakdown?: LocalAgentContextBreakdown | null
    }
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
  /** 手动压缩的摘要流式进度：只用于界面预览，不落盘。 */
  | { kind: 'compress-progress'; projectId: string; threadId: string; content: string }

export interface LocalAgentStartRunRequest {
  projectId: string
  /** 续聊时传入；为空表示新聊天，第一轮 runId 即聊天 id。 */
  threadId?: string
  modelId: string
  prompt: string
}

export type LocalAgentStartRunResult = { ok: true; runId: string; threadId: string } | { ok: false; error: string }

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

export type LocalAgentImportSource = 'gateway' | 'ai-commit'

export interface LocalAgentImportResult {
  config: LocalAgentConfig
  imported: string[]
  skipped: string[]
}

export const DEFAULT_LOCAL_AGENT_MAX_STEPS = 24
export const MIN_LOCAL_AGENT_MAX_STEPS = 1
export const MAX_LOCAL_AGENT_MAX_STEPS = 100
export const DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES = 2 * 1024 * 1024
export const MIN_LOCAL_AGENT_MAX_FILE_WRITE_BYTES = 64 * 1024
export const MAX_LOCAL_AGENT_MAX_FILE_WRITE_BYTES = 8 * 1024 * 1024
export const DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW = 200_000
export const MIN_LOCAL_AGENT_CONTEXT_WINDOW = 1_000
export const MAX_LOCAL_AGENT_CONTEXT_WINDOW = 10_000_000
export const DEFAULT_LOCAL_AGENT_COMPRESSION_THRESHOLD = 80
export const MIN_LOCAL_AGENT_COMPRESSION_THRESHOLD = 50
export const MAX_LOCAL_AGENT_COMPRESSION_THRESHOLD = 95
export const DEFAULT_LOCAL_AGENT_COMPRESSION_KEEP = 20
export const MIN_LOCAL_AGENT_COMPRESSION_KEEP = 5
export const MAX_LOCAL_AGENT_COMPRESSION_KEEP = 50

export const DEFAULT_LOCAL_AGENT_COMPRESSION_CONFIG: LocalAgentCompressionConfig = {
  enabled: true,
  thresholdPercent: DEFAULT_LOCAL_AGENT_COMPRESSION_THRESHOLD,
  keepPercent: DEFAULT_LOCAL_AGENT_COMPRESSION_KEEP,
  modelId: undefined,
}

export const DEFAULT_LOCAL_AGENT_CONFIG: LocalAgentConfig = {
  enabled: true,
  models: [],
  activeModelId: undefined,
  maxSteps: DEFAULT_LOCAL_AGENT_MAX_STEPS,
  commandPolicy: 'ask',
  maxFileWriteBytes: DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES,
  compression: DEFAULT_LOCAL_AGENT_COMPRESSION_CONFIG,
}

/** Phase 1 可用工具：文件读写/搜索 + 终端命令（命令默认逐次审批）。 */
export const LOCAL_AGENT_TOOL_DESCRIPTORS: readonly LocalAgentToolDescriptor[] = [
  { name: 'list_files', source: 'builtin', available: true, parallelizable: true },
  { name: 'read_file', source: 'builtin', available: true, parallelizable: true },
  { name: 'search_text', source: 'builtin', available: true, parallelizable: true },
  { name: 'write_file', source: 'builtin', available: true },
  { name: 'replace_in_file', source: 'builtin', available: true },
  { name: 'run_command', source: 'builtin', available: true, requiresApproval: true },
  { name: 'app_read_requirement', source: 'app', available: true, parallelizable: true },
  { name: 'app_search_transcripts', source: 'app', available: true, parallelizable: true },
  { name: 'app_git_diff', source: 'app', available: true, parallelizable: true },
  { name: 'app_list_run_tasks', source: 'app', available: true, parallelizable: true },
  { name: 'app_start_run_task', source: 'app', available: true },
  { name: 'app_stop_run_task', source: 'app', available: true },
  { name: 'app_get_run_task_output', source: 'app', available: true, parallelizable: true },
  { name: 'app_capture_snapshot', source: 'app', available: false },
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
    keepPercent: clampNumber(record.keepPercent, DEFAULT_LOCAL_AGENT_COMPRESSION_KEEP, MIN_LOCAL_AGENT_COMPRESSION_KEEP, MAX_LOCAL_AGENT_COMPRESSION_KEEP),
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

export function normalizeLocalAgentModel(value: unknown): LocalAgentModelConfig | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = normalizeOptionalString(record.id)
  if (!id) return null
  const protocol: LocalAgentModelProtocol = record.protocol === 'anthropic_messages' ? 'anthropic_messages' : 'openai_chat'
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
    contextWindow: normalizeOptionalNumber(record.contextWindow, MIN_LOCAL_AGENT_CONTEXT_WINDOW, MAX_LOCAL_AGENT_CONTEXT_WINDOW),
    source,
    importedFrom: normalizeOptionalString(record.importedFrom),
    enabled: record.enabled === false ? false : true,
  }
}

export function normalizeLocalAgentConfig(value: unknown): LocalAgentConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_LOCAL_AGENT_CONFIG, models: [] }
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
  return {
    enabled: record.enabled === false ? false : true,
    models,
    activeModelId,
    maxSteps: clampNumber(record.maxSteps, DEFAULT_LOCAL_AGENT_MAX_STEPS, MIN_LOCAL_AGENT_MAX_STEPS, MAX_LOCAL_AGENT_MAX_STEPS),
    commandPolicy: record.commandPolicy === 'disabled' ? 'disabled' : 'ask',
    maxFileWriteBytes: clampNumber(record.maxFileWriteBytes, DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES, MIN_LOCAL_AGENT_MAX_FILE_WRITE_BYTES, MAX_LOCAL_AGENT_MAX_FILE_WRITE_BYTES),
    compression: normalizeLocalAgentCompressionConfig(record.compression),
  }
}

/** 从 AI 网关 Provider 复制成独立模型配置；仅 OpenAI Chat 可直接用于 Agent 工具调用。 */
export function localAgentModelFromGatewayProvider(provider: AiGatewayProviderConfig): LocalAgentModelConfig | null {
  if (!provider.id || !provider.baseUrl) return null
  const sourceModel = provider.modelMap ? Object.keys(provider.modelMap)[0] : undefined
  return {
    id: `gateway-${provider.id}`,
    name: provider.name || provider.id,
    protocol: provider.protocol === 'anthropic_messages' ? 'anthropic_messages' : 'openai_chat',
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    apiKeyEnv: provider.apiKeyEnv,
    model: sourceModel ?? '',
    source: 'import-gateway',
    importedFrom: `ai-gateway:${provider.id}`,
    enabled: provider.protocol === 'openai_chat',
  }
}
