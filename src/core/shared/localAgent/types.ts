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

export interface LocalAgentConfig {
  enabled: boolean
  /** 独立维护的 Agent 模型清单；导入只复制凭据，不与网关配置联动。 */
  models: LocalAgentModelConfig[]
  activeModelId?: string
  maxSteps: number
  commandPolicy: LocalAgentCommandPolicy
  maxFileWriteBytes: number
}

export type LocalAgentRunStatus = 'running' | 'waiting-approval' | 'success' | 'failed' | 'cancelled' | 'undone'

/** 单次模型调用返回的 token 用量（不同协议字段已归一）。 */
export interface LocalAgentTokenUsage {
  inputTokens: number
  outputTokens: number
}

export type LocalAgentToolSource = 'builtin' | 'app' | 'external'

export type LocalAgentToolStatus = 'running' | 'success' | 'failed' | 'rejected' | 'waiting-approval'

export interface LocalAgentToolDescriptor {
  name: string
  source: LocalAgentToolSource
  available: boolean
  requiresApproval?: boolean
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

export interface LocalAgentMessage {
  id: string
  role: LocalAgentMessageRole
  content: string
  at: number
  tool?: LocalAgentToolInfo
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
  undoneAt?: number | null
  /** 等待用户确认的命令；页面刷新后据此恢复审批卡。 */
  pendingApproval?: LocalAgentApprovalRequest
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

export interface LocalAgentApprovalRequest {
  approvalId: string
  runId: string
  projectId: string
  command: string
  cwd: string
  timeoutSec: number
  createdAt: number
}

export type LocalAgentRunEvent =
  | { kind: 'status'; projectId: string; runId: string; status: LocalAgentRunStatus; step?: number; error?: string | null; changeCount?: number; contextTokens?: number | null }
  | { kind: 'message'; projectId: string; runId: string; message: LocalAgentMessage }
  | { kind: 'approval'; projectId: string; runId: string; approval: LocalAgentApprovalRequest }
  | { kind: 'approval-resolved'; projectId: string; runId: string; approvalId: string; approved: boolean }

export interface LocalAgentStartRunRequest {
  projectId: string
  /** 续聊时传入；为空表示新聊天，第一轮 runId 即聊天 id。 */
  threadId?: string
  modelId: string
  prompt: string
}

export type LocalAgentStartRunResult = { ok: true; runId: string; threadId: string } | { ok: false; error: string }

export interface LocalAgentRespondApprovalRequest {
  projectId: string
  runId: string
  approvalId: string
  approved: boolean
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

export const DEFAULT_LOCAL_AGENT_CONFIG: LocalAgentConfig = {
  enabled: true,
  models: [],
  activeModelId: undefined,
  maxSteps: DEFAULT_LOCAL_AGENT_MAX_STEPS,
  commandPolicy: 'ask',
  maxFileWriteBytes: DEFAULT_LOCAL_AGENT_MAX_FILE_WRITE_BYTES,
}

/** Phase 1 可用工具：文件读写/搜索 + 终端命令（命令默认逐次审批）。 */
export const LOCAL_AGENT_TOOL_DESCRIPTORS: readonly LocalAgentToolDescriptor[] = [
  { name: 'list_files', source: 'builtin', available: true },
  { name: 'read_file', source: 'builtin', available: true },
  { name: 'search_text', source: 'builtin', available: true },
  { name: 'write_file', source: 'builtin', available: true },
  { name: 'replace_in_file', source: 'builtin', available: true },
  { name: 'run_command', source: 'builtin', available: true, requiresApproval: true },
  { name: 'app_read_requirement', source: 'app', available: false },
  { name: 'app_search_transcripts', source: 'app', available: false },
  { name: 'app_git_diff', source: 'app', available: false },
  { name: 'app_run_task', source: 'app', available: false },
  { name: 'app_capture_snapshot', source: 'app', available: false },
  { name: 'ext_mcp_tool', source: 'external', available: false },
  { name: 'ext_http_request', source: 'external', available: false },
]

export const LOCAL_AGENT_BUILTIN_TOOL_NAMES: readonly string[] = LOCAL_AGENT_TOOL_DESCRIPTORS.filter((tool) => tool.source === 'builtin' && tool.available).map((tool) => tool.name)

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
