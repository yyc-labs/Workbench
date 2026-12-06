import { formatLocalAgentToolParamValue, localAgentToolParamKeys } from '../../../../shared/localAgent/tool-params'
import type { LocalAgentChatMessage, LocalAgentModelConfig, LocalAgentRetryConfig, LocalAgentTokenUsage, LocalAgentToolParam } from '../../../../shared/localAgent/types'

/** Provider 适配层共享件：类型、错误与 SSE 工具。llm-client 与各协议适配器都从这里取，避免模块环。 */

export type LlmChatMessage = LocalAgentChatMessage

export interface LlmToolCall {
  id: string
  name: string
  arguments: string
}

export interface LlmChatResult {
  content: string
  /** 模型思考内容（DeepSeek reasoning_content / anthropic thinking）；不支持推理的模型为空。 */
  reasoning?: string
  /** openai 路径本次实际的历史思考回传方式：field/merge/drop（响应体里看不出来，专为排查留痕）。 */
  reasoningWire?: 'field' | 'merge' | 'drop'
  /** anthropic thinking 原块（带 signature 时下一轮回传）；openai 路径为空。 */
  thinkingBlocks?: Array<{ thinking: string; signature?: string }>
  toolCalls: LlmToolCall[]
  finishReason: string | null
  usage?: LocalAgentTokenUsage
  responseId?: string
  responseModel?: string
  responseCreated?: number
  systemFingerprint?: string
  /** 上游原始 usage 对象（含各家自定义字段），原样留存备查。 */
  rawUsage?: Record<string, unknown>
  durationMs: number
  firstTokenMs: number | null
  firstContentMs?: number | null
  firstReasoningMs?: number | null
  streamChunks?: number
  streamMaxGapMs?: number
}

export type LlmRequestFailureKind = 'http' | 'timeout' | 'network' | 'aborted'

const MAX_LOG_BODY_CHARS = 2_000

/** 模型调用失败的结构化信息，供 journal 落盘后排查（不改变原错误语义）。 */
export class LlmRequestError extends Error {
  readonly kind: LlmRequestFailureKind
  readonly status?: number
  readonly retried: boolean
  /** 实际发生过的重试次数（不含首次请求）。 */
  readonly retries: number
  readonly bodyExcerpt?: string
  readonly durationMs: number
  /** 已经产生了部分流式内容（正文/思考）后中断：不可安全重发，调用方按「保留部分结果」处理。 */
  readonly partialStream: boolean

  constructor(message: string, info: { kind: LlmRequestFailureKind; status?: number; retried?: boolean; retries?: number; bodyExcerpt?: string; durationMs: number; partialStream?: boolean }) {
    super(message)
    this.name = 'LlmRequestError'
    this.kind = info.kind
    this.status = info.status
    this.retried = info.retried ?? false
    this.retries = info.retries ?? 0
    this.bodyExcerpt = info.bodyExcerpt
    this.durationMs = info.durationMs
    this.partialStream = info.partialStream ?? false
  }
}

export function logBodyExcerpt(raw: string): string | undefined {
  const text = raw.trim()
  if (!text) return undefined
  return text.length > MAX_LOG_BODY_CHARS ? `${text.slice(0, MAX_LOG_BODY_CHARS)}…` : text
}

export function resolveApiKey(model: LocalAgentModelConfig): string {
  return model.apiKey?.trim() || (model.apiKeyEnv ? (process.env[model.apiKeyEnv] ?? '').trim() : '')
}

export function readErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as { error?: unknown }).error
    if (typeof error === 'string') return error
    if (error && typeof error === 'object' && 'message' in error) {
      const message = (error as { message?: unknown }).message
      if (typeof message === 'string') return message
    }
  }
  return `Upstream request failed with status ${status}`
}

export function parseMaybeJson(raw: string): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

export interface ChatStreamToolCall {
  id: string
  name: string
  arguments: string
}

/** 流式快照：正文/思考为完整累计值，工具参数只给进度与已能解析出的关键参数。 */
export interface LlmStreamSnapshot {
  content: string
  reasoning: string
  toolCalls: ReadonlyArray<{ id: string; name: string; arguments: number; target?: string; params?: LocalAgentToolParam[] }>
}

/** 流式预览最多亮几个参数：够看出「在读哪个文件 / 跑什么命令」即可。 */
const STREAM_PARAM_LIMIT = 2

/** 参数是尚未闭合的 JSON：按摘要顺序用正则尽力抠出标量值，抠不到的等下一块。 */
export function extractStreamToolParams(name: string, args: string): LocalAgentToolParam[] {
  const params: LocalAgentToolParam[] = []
  if (!args) return params
  for (const key of localAgentToolParamKeys(name)) {
    if (params.length >= STREAM_PARAM_LIMIT) break
    const match = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|true|false|-?\\d+(?:\\.\\d+)?)`).exec(args)
    if (!match) continue
    const literal = match[1]
    let raw: unknown = literal
    if (literal.startsWith('"')) {
      try {
        raw = JSON.parse(literal)
      } catch {
        raw = literal.slice(1)
      }
    } else if (literal === 'true' || literal === 'false') {
      raw = literal === 'true'
    } else {
      raw = Number(literal)
    }
    const value = formatLocalAgentToolParamValue(key, raw)
    if (value) params.push({ name: key, value })
  }
  return params
}

/** 流式快照里的单条工具调用：参数只给字符数，外加能从半成品参数里解析出的摘要。 */
export function streamToolCallSnapshot(call: ChatStreamToolCall): LlmStreamSnapshot['toolCalls'][number] {
  const params = extractStreamToolParams(call.name, call.arguments)
  return {
    id: call.id,
    name: call.name,
    arguments: call.arguments.length,
    ...(params.length > 0 ? { target: params[0].value, params } : {}),
  }
}

/** 重试通知：仅在真正等待下一次请求前回调，用于界面「连接波动，Xs 后重连（k/N）」。 */
export type LlmRetryNotice = { attempt: number; maxRetries: number; delayMs: number; status?: number }

export interface ChatCompletionInput {
  model: LocalAgentModelConfig
  messages: LlmChatMessage[]
  tools: readonly unknown[]
  signal: AbortSignal
  timeoutMs?: number
  onStreamSnapshot?: (snapshot: LlmStreamSnapshot) => void
  /** 请求级自动重连配置；缺省用默认 2 次 / 3s。 */
  retry?: LocalAgentRetryConfig
  onRetry?: (notice: LlmRetryNotice) => void
  /** auto 模式下端点拒收 reasoning_content：通知调用方把该模型改写成 merge（落盘一次定死）。 */
  onReasoningReplayDowngrade?: (info: { modelId: string }) => void
}

/** 把配置收敛到合法范围；调用方每次请求前读取，支持运行中热更新。 */
export function resolveRetryPolicy(retry: LocalAgentRetryConfig | undefined): { maxRetries: number; intervalMs: number } {
  return {
    maxRetries: Math.min(10, Math.max(0, Math.trunc(retry?.maxRetries ?? 2))),
    intervalMs: Math.min(30_000, Math.max(1_000, Math.trunc(retry?.intervalMs ?? 3_000))),
  }
}

/** 解析结果（不含耗时字段，由调用方补 timing）。 */
export type ParsedChatResult = Omit<LlmChatResult, 'durationMs' | 'firstTokenMs'>

/** 按行切分 SSE 文本流，把 data: 负载交给回调；chunk 边界可能切断行，内部按需缓存。 */
export function createSseDataReader(onPayload: (payload: string) => boolean): (chunk: string) => void {
  let buffer = ''
  let done = false
  return (chunk) => {
    if (done) return
    buffer += chunk
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (!payload) continue
      if (!onPayload(payload)) {
        done = true
        return
      }
    }
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504
}

export function sleep(ms: number, signal: AbortSignal): Promise<'slept' | 'aborted'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve('slept')
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve('aborted')
    }
    if (signal.aborted) {
      clearTimeout(timer)
      resolve('aborted')
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function parseTokenField(value: unknown): number | undefined {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : undefined
}

export type { LocalAgentTokenUsage }
