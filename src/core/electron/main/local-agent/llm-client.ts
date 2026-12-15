import type { LocalAgentTokenUsage } from '../../../shared/localAgent/types'
import { resolveLocalAgentReasoningReplay } from '../../../shared/localAgent/types'
import { requestAnthropicCompletion } from './providers/anthropicMessages'
import { requestOpenAiResponses } from './providers/openaiResponses'
import {
  asRecord,
  type ChatCompletionInput,
  type ChatStreamToolCall,
  createSseDataReader,
  isRetryableStatus,
  type LlmChatMessage,
  type LlmChatResult,
  LlmRequestError,
  type LlmStreamSnapshot,
  type LlmToolCall,
  logBodyExcerpt,
  type ParsedChatResult,
  parseMaybeJson,
  parseTokenField,
  readErrorMessage,
  resolveApiKey,
  resolveRetryPolicy,
  sleep,
  streamToolCallSnapshot,
} from './providers/shared'

export type { ChatCompletionInput, ChatStreamToolCall, LlmChatMessage, LlmChatResult, LlmRequestFailureKind, LlmStreamSnapshot, LlmToolCall, ParsedChatResult } from './providers/shared'
export { asRecord, createSseDataReader, LlmRequestError, logBodyExcerpt, parseMaybeJson, parseTokenField, readErrorMessage, resolveApiKey } from './providers/shared'

const DEFAULT_TIMEOUT_MS = 180_000

/**
 * auto 模式的降级记忆（进程级）：同一个「端点 + 模型」被拒过一次就固定走合并，
 * 不再让每个请求都先吃一次 400。键不含 apiKey：换 Key 不改变端点的校验规则。
 */
const reasoningReplayDowngrades = new Set<string>()

export function createChatStreamState() {
  return {
    content: '',
    reasoning: '',
    toolCalls: new Map<number, ChatStreamToolCall>(),
    finishReason: null as string | null,
    usage: undefined as LocalAgentTokenUsage | undefined,
    responseId: undefined as string | undefined,
    responseModel: undefined as string | undefined,
    responseCreated: undefined as number | undefined,
    systemFingerprint: undefined as string | undefined,
    rawUsage: undefined as Record<string, unknown> | undefined,
  }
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

function applyToolCallDelta(state: ReturnType<typeof createChatStreamState>, rawCalls: unknown): void {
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
export function applyChatStreamPayload(state: ReturnType<typeof createChatStreamState>, payload: string): boolean {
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

function streamStateToResult(state: ReturnType<typeof createChatStreamState>): ParsedChatResult {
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

/** 流式预览的工具进度：参数只给字符数，外加能从半成品参数里解析出的摘要。 */
function streamToolSnapshot(state: ReturnType<typeof createChatStreamState>): LlmStreamSnapshot['toolCalls'] {
  return [...state.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => streamToolCallSnapshot(call))
}

/**
 * 按模型配置的方式构建 wire messages：
 * - field：思考留在 reasoning_content 字段里单独回传（默认）。上游普遍支持这条；模型看得到自己的推理，正文也不被绞死。
 * - merge：思考并进正文（老网关不认字段时的降级出口），正文里会多出“先说一遍再回答”的草稿。
 * - drop：历史里完全不带思考，最省 token，但模型会把已经想过的结论重新推一遍。
 */
export function buildWireMessages(messages: LlmChatMessage[], replay: 'field' | 'merge' | 'drop' = 'field'): Array<Record<string, unknown>> {
  return messages.map((message) => {
    const { reasoning, thinkingBlocks: _thinkingBlocks, images: _images, imageData, synthetic: _synthetic, ...rest } = message
    const reasoningText = replay === 'drop' ? '' : (reasoning?.trim() ?? '')
    const merged = replay === 'merge' && reasoningText ? (rest.content.trim() ? `${reasoningText}\n\n${rest.content}` : reasoningText) : rest.content
    const base = merged === rest.content ? rest : { ...rest, content: merged }
    // 带图消息用 content blocks：文本 + image_url；纯文本仍是字符串。
    if (imageData?.length) {
      return {
        ...base,
        content: [{ type: 'text', text: merged.trim() || ' ' }, ...imageData.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } }))],
      }
    }
    // 思考只随 assistant 自己的回合回传；其它角色带这个字段上游会直接 400。
    if (replay === 'field' && reasoningText && rest.role === 'assistant') return { ...base, reasoning_content: reasoningText }
    return base
  })
}

export async function requestChatCompletion(input: ChatCompletionInput): Promise<LlmChatResult> {
  if (input.model.protocol === 'anthropic_messages') return await requestAnthropicCompletion(input)
  if (input.model.protocol === 'openai_responses') return await requestOpenAiResponses(input)
  return await requestOpenAiChat(input)
}

async function requestOpenAiChat(input: ChatCompletionInput): Promise<LlmChatResult> {
  const endpoint = toChatCompletionsUrl(input.model.baseUrl)
  const apiKey = resolveApiKey(input.model)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  const wireReplay = resolveLocalAgentReasoningReplay(input.model)
  const downgradeKey = `${endpoint}|${input.model.model}`
  // auto：先试字段，本进程内已降级过的端点直接走合并。
  let replay: 'field' | 'merge' | 'drop' = wireReplay === 'auto' ? (reasoningReplayDowngrades.has(downgradeKey) ? 'merge' : 'field') : wireReplay
  let wireMessages = buildWireMessages(input.messages, replay)

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal.aborted) controller.abort()
  else input.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const startedAt = Date.now()
  const { maxRetries, intervalMs } = resolveRetryPolicy(input.retry)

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
        max_tokens: input.model.maxTokens && input.model.maxTokens > 0 ? input.model.maxTokens : undefined,
        stream: true,
        stream_options: includeUsageOption ? { include_usage: true } : undefined,
      }),
    })

  let retried = false
  let retries = 0
  try {
    // 请求级重试只发生在「连接/状态」阶段；一旦进入流式（可能已有内容）就不再重发，避免内容拼接与工具歧义。
    let response: Response | null = null
    for (let attempt = 0; ; attempt += 1) {
      let attemptResponse: Response
      try {
        attemptResponse = await send(true)
      } catch (error) {
        if (input.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (attempt < maxRetries) {
          const delayMs = intervalMs
          input.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs })
          if ((await sleep(delayMs, input.signal)) === 'aborted') throw error
          // 等待结束、真正发出下一次请求：通知界面从「Xs 后重连」切到「正在重连」。
          input.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs: 0 })
          retried = true
          retries += 1
          continue
        }
        throw error
      }
      if (attemptResponse.ok) {
        response = attemptResponse
        break
      }
      let raw = await attemptResponse.text()
      if (attemptResponse.status === 400 && /stream_options/i.test(raw)) {
        retried = true
        attemptResponse = await send(false)
        if (attemptResponse.ok) {
          response = attemptResponse
          break
        }
        raw = await attemptResponse.text()
      }
      // 400 兜底（auto）：端点不认 reasoning_content，退回把思考并进正文重发一次，并记住这个端点。
      // 显式选了 field 的端点不自动改写：用户要的是「被拒就报错」，见设置里的说明。
      if (attemptResponse.status === 400 && wireReplay === 'auto' && replay === 'field' && /reasoning/i.test(raw)) {
        reasoningReplayDowngrades.add(downgradeKey)
        replay = 'merge'
        wireMessages = buildWireMessages(input.messages, 'merge')
        input.onReasoningReplayDowngrade?.({ modelId: input.model.id })
        retried = true
        attemptResponse = await send(true)
        if (attemptResponse.ok) {
          response = attemptResponse
          break
        }
        raw = await attemptResponse.text()
      }
      if (isRetryableStatus(attemptResponse.status) && attempt < maxRetries) {
        const retryAfter = Number(attemptResponse.headers.get('retry-after'))
        const delayMs = attemptResponse.headers.get('retry-after') && Number.isFinite(retryAfter) && retryAfter >= 0 ? Math.min(10_000, Math.round(retryAfter * 1000)) : intervalMs
        input.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs, status: attemptResponse.status })
        if ((await sleep(delayMs, input.signal)) === 'aborted') {
          throw new LlmRequestError(readErrorMessage(parseMaybeJson(raw), attemptResponse.status), { kind: 'http', status: attemptResponse.status, retried, retries, bodyExcerpt: logBodyExcerpt(raw), durationMs: Date.now() - startedAt })
        }
        input.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs: 0, status: attemptResponse.status })
        retried = true
        retries += 1
        continue
      }
      throw new LlmRequestError(readErrorMessage(parseMaybeJson(raw), attemptResponse.status), { kind: 'http', status: attemptResponse.status, retried, retries, bodyExcerpt: logBodyExcerpt(raw), durationMs: Date.now() - startedAt })
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (!response.body || !contentType.includes('text/event-stream')) {
      const parsed = parseChatCompletionBody(parseMaybeJson(await response.text()), 200)
      const durationMs = Date.now() - startedAt
      if (parsed.content || parsed.reasoning) {
        input.onStreamSnapshot?.({
          content: parsed.content,
          reasoning: parsed.reasoning ?? '',
          toolCalls: parsed.toolCalls.map(streamToolCallSnapshot),
        })
      }
      return { ...parsed, reasoningWire: replay, durationMs, firstTokenMs: durationMs, firstContentMs: parsed.content ? durationMs : null, firstReasoningMs: null, streamChunks: 0, streamMaxGapMs: 0 }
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
    try {
      for (;;) {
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
    } catch (error) {
      const streamedSomething = Boolean(state.content || state.reasoning || state.toolCalls.size)
      if (input.signal.aborted) throw new LlmRequestError('cancelled', { kind: 'aborted', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
      throw new LlmRequestError(error instanceof Error ? error.message : String(error), { kind: 'network', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
    }
    // 收尾：补上流末尾没有换行的最后一行 data。
    feed('\n')
    if (input.onStreamSnapshot && (state.content || state.reasoning)) {
      const toolCalls = streamToolSnapshot(state)
      input.onStreamSnapshot({ content: state.content, reasoning: state.reasoning, toolCalls })
    }
    return {
      ...streamStateToResult(state),
      reasoningWire: replay,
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
    if (input.signal.aborted) throw new LlmRequestError('cancelled', { kind: 'aborted', retried, retries, durationMs })
    if (error instanceof Error && error.name === 'AbortError') throw new LlmRequestError(`model request timed out after ${Math.round((input.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s`, { kind: 'timeout', retried, retries, durationMs })
    throw new LlmRequestError(error instanceof Error ? error.message : String(error), { kind: 'network', retried, retries, durationMs })
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', onAbort)
  }
}
