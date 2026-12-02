import type { LocalAgentChatMessage, LocalAgentModelConfig, LocalAgentTokenUsage } from '../../../shared/localAgent/types'

export type LlmChatMessage = LocalAgentChatMessage

export interface LlmToolCall {
  id: string
  name: string
  arguments: string
}

export interface LlmChatResult {
  content: string
  /** 模型思考内容（DeepSeek reasoning_content 等）；不支持推理的模型为空。 */
  reasoning?: string
  toolCalls: LlmToolCall[]
  finishReason: string | null
  usage?: LocalAgentTokenUsage
  /** 上游返回的响应 id / 实际模型名，便于以后排查与统计。 */
  responseId?: string
  responseModel?: string
  responseCreated?: number
  systemFingerprint?: string
  /** 上游原始 usage 对象（含各家自定义字段，如 cost / safety_tokens），原样留存备查。 */
  rawUsage?: Record<string, unknown>
  /** 本次请求总耗时与首块到达时间（流式下近似首 token 时延）。 */
  durationMs: number
  firstTokenMs: number | null
  /** 首个非空正文增量的时延；推理模型可据此区分「首块」和「真正出字」。 */
  firstContentMs?: number | null
  /** 首个非空思考增量的时延。 */
  firstReasoningMs?: number | null
  /** 流式读取到的网络块数量与最大块间隔，用于诊断是网关分批还是渲染掉帧。 */
  streamChunks?: number
  streamMaxGapMs?: number
}

const DEFAULT_TIMEOUT_MS = 180_000
const MAX_LOG_BODY_CHARS = 2_000

export type LlmRequestFailureKind = 'http' | 'timeout' | 'network' | 'aborted'

/** 模型调用失败的结构化信息，供 journal 落盘后排查（不改变原错误语义）。 */
export class LlmRequestError extends Error {
  readonly kind: LlmRequestFailureKind
  readonly status?: number
  readonly retried: boolean
  readonly bodyExcerpt?: string
  readonly durationMs: number

  constructor(message: string, info: { kind: LlmRequestFailureKind; status?: number; retried?: boolean; bodyExcerpt?: string; durationMs: number }) {
    super(message)
    this.name = 'LlmRequestError'
    this.kind = info.kind
    this.status = info.status
    this.retried = info.retried ?? false
    this.bodyExcerpt = info.bodyExcerpt
    this.durationMs = info.durationMs
  }
}

function logBodyExcerpt(raw: string): string | undefined {
  const text = raw.trim()
  if (!text) return undefined
  return text.length > MAX_LOG_BODY_CHARS ? `${text.slice(0, MAX_LOG_BODY_CHARS)}…` : text
}

function parseTokenField(value: unknown): number | undefined {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

/** openai_chat 用 prompt/completion_tokens，兼容 input/output_tokens、缓存与推理 token 的常见字段。 */
function parseUsage(raw: unknown): LocalAgentTokenUsage | undefined {
  const record = asRecord(raw)
  if (!record) return undefined
  const inputTokens = parseTokenField(record.prompt_tokens ?? record.input_tokens)
  const outputTokens = parseTokenField(record.completion_tokens ?? record.output_tokens)
  const promptDetails = asRecord(record.prompt_tokens_details) ?? asRecord(record.input_tokens_details)
  const completionDetails = asRecord(record.completion_tokens_details)
  const cachedInputTokens = parseTokenField(promptDetails?.cached_tokens ?? record.prompt_cache_hit_tokens)
  const reasoningTokens = parseTokenField(completionDetails?.reasoning_tokens ?? record.reasoning_tokens)
  const cacheWriteInputTokens = parseTokenField(promptDetails?.cache_write_tokens ?? promptDetails?.cache_creation_input_tokens)
  if (inputTokens === undefined && outputTokens === undefined && cachedInputTokens === undefined && reasoningTokens === undefined && cacheWriteInputTokens === undefined) return undefined
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheWriteInputTokens !== undefined ? { cacheWriteInputTokens } : {}),
  }
}

function toChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  return /\/chat\/completions$/i.test(trimmed) ? trimmed : `${trimmed}/chat/completions`
}

function resolveApiKey(model: LocalAgentModelConfig): string {
  return model.apiKey?.trim() || (model.apiKeyEnv ? (process.env[model.apiKeyEnv] ?? '').trim() : '')
}

function readErrorMessage(body: unknown, status: number): string {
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

function parseMaybeJson(raw: string): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export interface ChatStreamToolCall {
  id: string
  name: string
  arguments: string
}

export interface ChatStreamState {
  content: string
  reasoning: string
  toolCalls: Map<number, ChatStreamToolCall>
  finishReason: string | null
  usage?: LocalAgentTokenUsage
  responseId?: string
  responseModel?: string
  responseCreated?: number
  systemFingerprint?: string
  rawUsage?: Record<string, unknown>
}

export function createChatStreamState(): ChatStreamState {
  return { content: '', reasoning: '', toolCalls: new Map(), finishReason: null }
}

function applyToolCallDelta(state: ChatStreamState, rawCalls: unknown): void {
  if (!Array.isArray(rawCalls)) return
  rawCalls.forEach((raw, fallbackIndex) => {
    if (!raw || typeof raw !== 'object') return
    const record = raw as Record<string, unknown>
    const index = typeof record.index === 'number' ? record.index : fallbackIndex
    const fn = (record.function ?? {}) as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    const name = typeof fn.name === 'string' ? fn.name : ''
    const args = typeof fn.arguments === 'string' ? fn.arguments : ''
    const existing = state.toolCalls.get(index) ?? { id: '', name: '', arguments: '' }
    state.toolCalls.set(index, {
      id: existing.id || id || `call-${index + 1}`,
      name: existing.name || name,
      arguments: existing.arguments + args,
    })
  })
}

/** 处理一条 SSE data 负载（已去掉 data: 前缀）；返回 false 表示收到 [DONE]。 */
export function applyChatStreamPayload(state: ChatStreamState, payload: string): boolean {
  if (payload === '[DONE]') return false
  let body: unknown
  try {
    body = JSON.parse(payload)
  } catch {
    return true
  }
  const record = (body ?? {}) as Record<string, unknown>
  if (typeof record.id === 'string' && !state.responseId) state.responseId = record.id
  if (typeof record.model === 'string' && !state.responseModel) state.responseModel = record.model
  if (typeof record.created === 'number' && state.responseCreated === undefined) state.responseCreated = record.created
  if (typeof record.system_fingerprint === 'string' && !state.systemFingerprint) state.systemFingerprint = record.system_fingerprint
  const rawUsage = asRecord(record.usage)
  if (rawUsage) state.rawUsage = rawUsage
  const choice = (record.choices as Array<Record<string, unknown>> | undefined)?.[0]
  const delta = (choice?.delta ?? {}) as Record<string, unknown>
  if (typeof delta.content === 'string' && delta.content) state.content += delta.content
  // DeepSeek 系网关用 reasoning_content，部分兼容网关用 reasoning；两者都归到思考内容。
  const reasoningDelta = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : ''
  if (reasoningDelta) state.reasoning += reasoningDelta
  applyToolCallDelta(state, delta.tool_calls)
  if (typeof choice?.finish_reason === 'string') state.finishReason = choice.finish_reason
  const usage = parseUsage(record.usage)
  if (usage) state.usage = usage
  return true
}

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

/** 解析结果（不含耗时字段，由调用方补 timing）。 */
type ParsedChatResult = Omit<LlmChatResult, 'durationMs' | 'firstTokenMs'>

function streamStateToResult(state: ChatStreamState): ParsedChatResult {
  const toolCalls: LlmToolCall[] = [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => ({ id: call.id, name: call.name, arguments: call.arguments }))
    .filter((call) => call.name)
  return {
    content: state.content,
    ...(state.reasoning ? { reasoning: state.reasoning } : {}),
    toolCalls,
    finishReason: state.finishReason,
    usage: state.usage,
    responseId: state.responseId,
    responseModel: state.responseModel,
    responseCreated: state.responseCreated,
    systemFingerprint: state.systemFingerprint,
    rawUsage: state.rawUsage,
  }
}

/** 部分兼容网关会忽略 stream 参数直接回整包 JSON，按非流式结果解析。 */
function parseChatCompletionBody(body: unknown, status: number): ParsedChatResult {
  const record = (body ?? {}) as Record<string, unknown>
  const choice = (record.choices as Array<Record<string, unknown>> | undefined)?.[0]
  if (!choice) throw new Error(readErrorMessage(body, status))
  const message = (choice.message ?? {}) as Record<string, unknown>
  const content = typeof message.content === 'string' ? message.content : ''
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : typeof message.reasoning === 'string' ? message.reasoning : ''
  const rawToolCalls = Array.isArray(message.tool_calls) ? (message.tool_calls as Array<Record<string, unknown>>) : []
  const toolCalls: LlmToolCall[] = rawToolCalls
    .map((call, index) => {
      const fn = (call.function ?? {}) as Record<string, unknown>
      const name = typeof fn.name === 'string' ? fn.name : ''
      if (!name) return null
      return {
        id: typeof call.id === 'string' && call.id ? call.id : `call-${index + 1}`,
        name,
        arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      }
    })
    .filter((call): call is LlmToolCall => Boolean(call))
  return {
    content,
    ...(reasoning ? { reasoning } : {}),
    toolCalls,
    finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    usage: parseUsage(record.usage),
    responseId: typeof record.id === 'string' ? record.id : undefined,
    responseModel: typeof record.model === 'string' ? record.model : undefined,
    responseCreated: typeof record.created === 'number' ? record.created : undefined,
    systemFingerprint: typeof record.system_fingerprint === 'string' ? record.system_fingerprint : undefined,
    rawUsage: asRecord(record.usage),
  }
}

/** 流式快照：正文/思考为完整累计值，工具参数只给进度（参数本身不预览）。 */
export interface LlmStreamSnapshot {
  content: string
  reasoning: string
  toolCalls: ReadonlyArray<{ id: string; name: string; arguments: number; target?: string }>
}

/** 参数是尚未闭合的 JSON，用正则尽力抠出首个目标字段；抠不到就等下一块。 */
function extractStreamToolTarget(name: string, args: string): string | undefined {
  const keys = name === 'run_command' ? ['command'] : name === 'search_text' ? ['path', 'query'] : ['path']
  for (const key of keys) {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(args)
    if (!match) continue
    try {
      return JSON.parse(`"${match[1]}"`) as string
    } catch {
      return match[1]
    }
  }
  return undefined
}

function streamToolSnapshot(state: ChatStreamState): LlmStreamSnapshot['toolCalls'] {
  return [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => ({
      id: call.id,
      name: call.name,
      arguments: call.arguments.length,
      target: extractStreamToolTarget(call.name, call.arguments),
    }))
}

export interface ChatCompletionInput {
  model: LocalAgentModelConfig
  messages: LlmChatMessage[]
  tools: readonly unknown[]
  signal: AbortSignal
  timeoutMs?: number
  /** 流式增量回调：每次网络块后按实际变化推送完整快照，由调用方节流渲染。 */
  onStreamSnapshot?: (snapshot: LlmStreamSnapshot) => void
}

/**
 * 思考内容只在构建请求时并入正文位：上游兼容端点普遍不认识 reasoning 字段，直接发会被拒；
 * 而模型若看不到自己的推理，就会反复重查同一批文件来重建结论。
 */
export function buildWireMessages(messages: LlmChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    const { reasoning, ...rest } = message
    if (!reasoning?.trim()) return rest
    return { ...rest, content: rest.content.trim() ? `${reasoning}\n\n${rest.content}` : reasoning }
  })
}

export async function requestChatCompletion(input: ChatCompletionInput): Promise<LlmChatResult> {
  if (input.model.protocol !== 'openai_chat') {
    throw new Error(`Local Agent currently supports openai_chat models only (got ${input.model.protocol}).`)
  }
  const endpoint = toChatCompletionsUrl(input.model.baseUrl)
  const apiKey = resolveApiKey(input.model)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const wireMessages = buildWireMessages(input.messages)

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal.aborted) controller.abort()
  else input.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const startedAt = Date.now()

  const send = (includeUsageOption: boolean): Promise<Response> =>
    fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: input.model.model,
        messages: wireMessages,
        tools: input.tools.length > 0 ? input.tools : undefined,
        tool_choice: input.tools.length > 0 ? 'auto' : undefined,
        temperature: input.model.temperature,
        stream: true,
        stream_options: includeUsageOption ? { include_usage: true } : undefined,
      }),
    })

  let retried = false
  try {
    let response = await send(true)
    if (!response.ok) {
      const raw = await response.text()
      // 部分兼容网关不认 stream_options；仅在明确指向该参数时去掉重试一次。
      if (response.status === 400 && /stream_options/i.test(raw)) {
        retried = true
        response = await send(false)
        if (!response.ok) {
          const retryRaw = await response.text()
          throw new LlmRequestError(readErrorMessage(parseMaybeJson(retryRaw), response.status), { kind: 'http', status: response.status, retried, bodyExcerpt: logBodyExcerpt(retryRaw), durationMs: Date.now() - startedAt })
        }
      } else {
        throw new LlmRequestError(readErrorMessage(parseMaybeJson(raw), response.status), { kind: 'http', status: response.status, retried, bodyExcerpt: logBodyExcerpt(raw), durationMs: Date.now() - startedAt })
      }
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (!response.body || !contentType.includes('text/event-stream')) {
      const parsed = parseChatCompletionBody(parseMaybeJson(await response.text()), 200)
      const durationMs = Date.now() - startedAt
      if (parsed.content || parsed.reasoning) {
        input.onStreamSnapshot?.({
          content: parsed.content,
          reasoning: parsed.reasoning ?? '',
          toolCalls: parsed.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments.length, target: extractStreamToolTarget(call.name, call.arguments) })),
        })
      }
      return { ...parsed, durationMs, firstTokenMs: durationMs, firstContentMs: parsed.content ? durationMs : null, firstReasoningMs: null, streamChunks: 0, streamMaxGapMs: 0 }
    }

    const state = createChatStreamState()
    const feed = createSseDataReader((payload) => applyChatStreamPayload(state, payload))
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let firstChunkAt: number | null = null
    let firstContentAt: number | null = null
    let firstReasoningAt: number | null = null
    let chunks = 0
    let maxGapMs = 0
    let lastChunkAt: number | null = null
    let notifiedSignature = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value?.byteLength) continue
      const now = Date.now()
      if (firstChunkAt === null) firstChunkAt = now
      else if (lastChunkAt !== null) maxGapMs = Math.max(maxGapMs, now - lastChunkAt)
      lastChunkAt = now
      chunks += 1
      feed(decoder.decode(value, { stream: true }))
      if (state.content && firstContentAt === null) firstContentAt = now
      if (state.reasoning && firstReasoningAt === null) firstReasoningAt = now
      if (input.onStreamSnapshot) {
        const toolCalls = streamToolSnapshot(state)
        const signature = `${state.content.length}|${state.reasoning.length}|${toolCalls.map((call) => `${call.name}:${call.arguments}`).join(',')}`
        if (signature !== notifiedSignature) {
          notifiedSignature = signature
          input.onStreamSnapshot({ content: state.content, reasoning: state.reasoning, toolCalls })
        }
      }
    }
    // 收尾：补上流末尾没有换行的最后一行 data。
    feed('\n')
    if (input.onStreamSnapshot && (state.content || state.reasoning)) {
      const toolCalls = streamToolSnapshot(state)
      input.onStreamSnapshot({ content: state.content, reasoning: state.reasoning, toolCalls })
    }
    return {
      ...streamStateToResult(state),
      durationMs: Date.now() - startedAt,
      firstTokenMs: firstChunkAt === null ? null : firstChunkAt - startedAt,
      firstContentMs: firstContentAt === null ? null : firstContentAt - startedAt,
      firstReasoningMs: firstReasoningAt === null ? null : firstReasoningAt - startedAt,
      streamChunks: chunks,
      streamMaxGapMs: maxGapMs,
    }
  } catch (error) {
    if (error instanceof LlmRequestError) throw error
    const durationMs = Date.now() - startedAt
    if (input.signal.aborted) throw new LlmRequestError('cancelled', { kind: 'aborted', retried, durationMs })
    if (error instanceof Error && error.name === 'AbortError') throw new LlmRequestError(`model request timed out after ${Math.round((input.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s`, { kind: 'timeout', retried, durationMs })
    throw new LlmRequestError(error instanceof Error ? error.message : String(error), { kind: 'network', retried, durationMs })
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', onAbort)
  }
}
