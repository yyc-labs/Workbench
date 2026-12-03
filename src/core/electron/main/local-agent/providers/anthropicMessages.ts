import type { LocalAgentModelConfig, LocalAgentTokenUsage } from '../../../../shared/localAgent/types'
import { type ChatCompletionInput, type ChatStreamToolCall, createSseDataReader, isRetryableStatus, type LlmChatResult, LlmRequestError, type LlmStreamSnapshot, logBodyExcerpt, type ParsedChatResult, parseMaybeJson, readErrorMessage, resolveApiKey, resolveRetryPolicy, sleep } from './shared'

/**
 * Anthropic Messages 适配器（独立模块，主循环零协议分支）：
 * chat 形消息 → messages 协议映射 + SSE 事件解析，产出与 llm-client 相同的 LlmChatResult。
 * 参考 ai-gateway/adapters/chat-to-anthropic.ts 的字段经验，但不依赖网关运行时。
 */

const ANTHROPIC_VERSION = '2023-06-01'
const DEFAULT_MAX_TOKENS = 8_192
const THINKING_BUDGET_TOKENS = 4_096

type ContentBlock = Record<string, unknown>

function toMessagesUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (/\/v1\/messages$/i.test(trimmed)) return trimmed
  if (/\/messages$/i.test(trimmed)) return trimmed
  if (/\/v1$/i.test(trimmed)) return `${trimmed}/messages`
  return `${trimmed}/v1/messages`
}

/** chat 形消息 → anthropic：system 提到顶层；tool 结果合并进同一条 user turn；相邻同角色合并。 */
export function buildAnthropicRequest(input: ChatCompletionInput): { system: string; messages: Array<{ role: 'user' | 'assistant'; content: ContentBlock[] }> } {
  const systemParts: string[] = []
  const messages: Array<{ role: 'user' | 'assistant'; content: ContentBlock[] }> = []
  for (const message of input.messages) {
    if (message.role === 'system') {
      if (message.content.trim()) systemParts.push(message.content)
      continue
    }
    if (message.role === 'tool' && message.tool_call_id) {
      const last = messages[messages.length - 1]
      const block: ContentBlock = { type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content }
      if (last && last.role === 'user' && last.content.some((item) => item.type === 'tool_result')) last.content.push(block)
      else messages.push({ role: 'user', content: [block] })
      continue
    }
    if (message.role === 'assistant') {
      const content: ContentBlock[] = []
      // 带 signature 的 thinking 块必须原样回传，否则后续请求被上游拒绝；无 signature 只作为文本提示。
      for (const thinking of message.thinkingBlocks ?? []) {
        if (thinking.signature) content.push({ type: 'thinking', thinking: thinking.thinking, signature: thinking.signature })
      }
      const text = message.content.trim() || (message.reasoning?.trim() && !(message.thinkingBlocks?.length && message.thinkingBlocks.every((block) => block.signature)) ? message.reasoning.trim() : '')
      if (text) content.push({ type: 'text', text })
      for (const call of message.tool_calls ?? []) {
        let parsed: unknown = {}
        try {
          parsed = JSON.parse(call.function.arguments || '{}')
        } catch {
          parsed = { _raw: call.function.arguments }
        }
        content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: parsed })
      }
      if (content.length === 0) content.push({ type: 'text', text: '…' })
      messages.push({ role: 'assistant', content })
      continue
    }
    // user（含 steering 注入与中间 system 提醒的降级）——与上一条 user 合并，anthropic 不接受相邻同角色；
    // tool_result 之后可以继续追加 text 块，同属一条 user turn。图片按 base64 原样转 image 块。
    const content: ContentBlock[] = []
    for (const image of message.imageData ?? []) {
      const match = /^data:([^;]+);base64,(.+)$/.exec(image.dataUrl)
      if (match) content.push({ type: 'image', source: { type: 'base64', media_type: image.mimeType || match[1], data: match[2] } })
    }
    if (content.length > 0) {
      if (message.content.trim()) content.push({ type: 'text', text: message.content })
    } else {
      content.push({ type: 'text', text: message.content || ' ' })
    }
    const last = messages[messages.length - 1]
    if (last && last.role === 'user') last.content.push(...content)
    else messages.push({ role: 'user', content })
  }
  // anthropic 要求首条是 user、末条不是悬挂的 assistant——保守兜底：开头补占位 user 不必要，缺 user 直接裁剪。
  const sanitized = messages.filter((message, index) => index === 0 || message.role !== 'user' || messages[index - 1].role !== 'user')
  return { system: systemParts.join('\n\n'), messages: sanitized }
}

function mapStopReason(reason: string | null | undefined): string | null {
  if (!reason) return null
  if (reason === 'tool_use') return 'tool_calls'
  if (reason === 'max_tokens') return 'length'
  if (reason === 'end_turn' || reason === 'stop_sequence') return 'stop'
  return reason
}

interface AnthropicStreamState {
  content: string
  reasoning: string
  thinkingBlocks: Array<{ thinking: string; signature?: string }>
  toolCalls: Map<number, ChatStreamToolCall>
  blockTypes: Map<number, string>
  finishReason: string | null
  usage?: LocalAgentTokenUsage
  inputJson: Map<number, string>
  responseId?: string
  responseModel?: string
}

function applyAnthropicEvent(state: AnthropicStreamState, payload: string): void {
  let body: unknown
  try {
    body = JSON.parse(payload)
  } catch {
    return
  }
  const record = (body ?? {}) as Record<string, unknown>
  const type = typeof record.type === 'string' ? record.type : ''
  if (type === 'message_start') {
    const message = (record.message ?? {}) as Record<string, unknown>
    if (typeof message.id === 'string') state.responseId = message.id
    if (typeof message.model === 'string') state.responseModel = message.model
    const usage = (message.usage ?? {}) as Record<string, unknown>
    state.usage = mergeAnthropicUsage(state.usage, usage)
    return
  }
  if (type === 'content_block_start') {
    const index = Number(record.index ?? 0)
    const block = (record.content_block ?? {}) as Record<string, unknown>
    const blockType = typeof block.type === 'string' ? block.type : ''
    state.blockTypes.set(index, blockType)
    if (blockType === 'tool_use') state.toolCalls.set(index, { id: String(block.id ?? `call-${index + 1}`), name: String(block.name ?? ''), arguments: '' })
    if (blockType === 'thinking') state.thinkingBlocks.push({ thinking: '' })
    return
  }
  if (type === 'content_block_delta') {
    const index = Number(record.index ?? 0)
    const delta = (record.delta ?? {}) as Record<string, unknown>
    const deltaType = typeof delta.type === 'string' ? delta.type : ''
    if (deltaType === 'text_delta' && typeof delta.text === 'string') state.content += delta.text
    else if (deltaType === 'thinking_delta' && typeof delta.thinking === 'string') {
      state.reasoning += delta.thinking
      const open = state.thinkingBlocks[state.thinkingBlocks.length - 1]
      if (open && !open.signature) open.thinking += delta.thinking
    } else if (deltaType === 'signature_delta' && typeof delta.signature === 'string') {
      const open = state.thinkingBlocks[state.thinkingBlocks.length - 1]
      if (open) open.signature = (open.signature ?? '') + delta.signature
    } else if (deltaType === 'input_json_delta' && typeof delta.partial_json === 'string') {
      state.inputJson.set(index, (state.inputJson.get(index) ?? '') + delta.partial_json)
      const call = state.toolCalls.get(index)
      if (call) call.arguments += delta.partial_json
    }
    return
  }
  if (type === 'message_delta') {
    const delta = (record.delta ?? {}) as Record<string, unknown>
    if (typeof delta.stop_reason === 'string') state.finishReason = mapStopReason(delta.stop_reason)
    const usage = (record.usage ?? {}) as Record<string, unknown>
    state.usage = mergeAnthropicUsage(state.usage, usage)
    return
  }
}

function mergeAnthropicUsage(current: LocalAgentTokenUsage | undefined, raw: Record<string, unknown>): LocalAgentTokenUsage {
  const num = (value: unknown) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.trunc(Number(value)) : undefined)
  return {
    inputTokens: num(raw.input_tokens) ?? current?.inputTokens ?? 0,
    outputTokens: num(raw.output_tokens) ?? current?.outputTokens ?? 0,
    cachedInputTokens: num(raw.cache_read_input_tokens) ?? current?.cachedInputTokens,
    cacheWriteInputTokens: num(raw.cache_creation_input_tokens) ?? current?.cacheWriteInputTokens,
    reasoningTokens: current?.reasoningTokens,
  }
}

function anthropicStateToResult(state: AnthropicStreamState): ParsedChatResult {
  const toolCalls = [...state.toolCalls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => call)
    .filter((call) => call.name)
  return {
    content: state.content,
    ...(state.reasoning ? { reasoning: state.reasoning } : {}),
    ...(state.thinkingBlocks.length ? { thinkingBlocks: state.thinkingBlocks.filter((block) => block.thinking || block.signature) } : {}),
    toolCalls,
    finishReason: state.finishReason,
    usage: state.usage,
    responseId: state.responseId,
    responseModel: state.responseModel,
  }
}

/** 非流式 JSON 体解析（部分代理不透传 SSE 时兜底）。 */
function parseAnthropicBody(body: unknown, status: number): ParsedChatResult {
  const record = (body ?? {}) as Record<string, unknown>
  if (record.type === 'error') throw new Error(readErrorMessage(body, status))
  const state: AnthropicStreamState = { content: '', reasoning: '', thinkingBlocks: [], toolCalls: new Map(), blockTypes: new Map(), finishReason: null, inputJson: new Map() }
  const blocks = Array.isArray(record.content) ? (record.content as ContentBlock[]) : []
  blocks.forEach((block, index) => {
    const blockType = String(block.type ?? '')
    if (blockType === 'text') state.content += String(block.text ?? '')
    else if (blockType === 'thinking') state.thinkingBlocks.push({ thinking: String(block.thinking ?? ''), ...(block.signature ? { signature: String(block.signature) } : {}) })
    else if (blockType === 'tool_use') state.toolCalls.set(index, { id: String(block.id ?? `call-${index + 1}`), name: String(block.name ?? ''), arguments: JSON.stringify(block.input ?? {}) })
  })
  state.reasoning = state.thinkingBlocks
    .map((block) => block.thinking)
    .filter(Boolean)
    .join('\n\n')
  state.finishReason = mapStopReason(typeof record.stop_reason === 'string' ? record.stop_reason : null)
  state.usage = mergeAnthropicUsage(undefined, (record.usage ?? {}) as Record<string, unknown>)
  if (typeof record.id === 'string') state.responseId = record.id
  if (typeof record.model === 'string') state.responseModel = record.model
  return anthropicStateToResult(state)
}

function buildBody(input: ChatCompletionInput, model: LocalAgentModelConfig): Record<string, unknown> {
  const { system, messages } = buildAnthropicRequest(input)
  const thinkingEnabled = model.extendedThinking === 'enabled'
  const tools = (input.tools as Array<{ function?: { name: string; description?: string; parameters?: Record<string, unknown> } }>)
    .map((tool) => tool.function)
    .filter((fn): fn is NonNullable<typeof fn> => Boolean(fn?.name))
    .map((fn) => ({ name: fn.name, ...(fn.description ? { description: fn.description } : {}), input_schema: fn.parameters ?? { type: 'object', properties: {} } }))
  return {
    model: model.model,
    max_tokens: model.maxTokens && model.maxTokens > 0 ? model.maxTokens : DEFAULT_MAX_TOKENS,
    ...(system ? { system } : {}),
    messages,
    ...(tools.length > 0 ? { tools, tool_choice: { type: 'auto' } } : {}),
    // extended thinking 要求 temperature=1；未开启时不发送 thinking 字段。
    ...(thinkingEnabled ? { thinking: { type: 'enabled', budget_tokens: THINKING_BUDGET_TOKENS }, temperature: 1 } : model.temperature !== undefined ? { temperature: model.temperature } : {}),
    stream: true,
  }
}

export async function requestAnthropicCompletion(input: ChatCompletionInput): Promise<LlmChatResult> {
  const endpoint = toMessagesUrl(input.model.baseUrl)
  const apiKey = resolveApiKey(input.model)
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal.aborted) controller.abort()
  else input.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 180_000)
  const startedAt = Date.now()
  const { maxRetries, intervalMs } = resolveRetryPolicy(input.retry)
  let retried = false
  let retries = 0
  try {
    const send = (): Promise<Response> =>
      fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'anthropic-version': ANTHROPIC_VERSION,
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
        },
        signal: controller.signal,
        body: JSON.stringify(buildBody(input, input.model)),
      })
    // 与 openai 路径同策略：连接失败/429/5xx 且未进入流式时才退避重试。
    let response: Response | null = null
    for (let attempt = 0; ; attempt += 1) {
      let attemptResponse: Response
      try {
        attemptResponse = await send()
      } catch (error) {
        if (input.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (attempt < maxRetries) {
          input.onRetry?.({ attempt: attempt + 1, maxRetries, delayMs: intervalMs })
          if ((await sleep(intervalMs, input.signal)) === 'aborted') throw error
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
      const raw = await attemptResponse.text()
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
      const parsed = parseAnthropicBody(parseMaybeJson(await response.text()), 200)
      const durationMs = Date.now() - startedAt
      if (parsed.content || parsed.reasoning) {
        input.onStreamSnapshot?.({ content: parsed.content, reasoning: parsed.reasoning ?? '', toolCalls: parsed.toolCalls.map((call, index) => ({ id: call.id, name: call.name, arguments: call.arguments.length, target: undefined })) })
      }
      return { ...parsed, durationMs, firstTokenMs: durationMs, firstContentMs: parsed.content ? durationMs : null, firstReasoningMs: null, streamChunks: 0, streamMaxGapMs: 0 }
    }
    const state: AnthropicStreamState = { content: '', reasoning: '', thinkingBlocks: [], toolCalls: new Map(), blockTypes: new Map(), finishReason: null, inputJson: new Map() }
    let firstChunkAt: number | null = null
    let firstContentAt: number | null = null
    let firstReasoningAt: number | null = null
    let chunks = 0
    let maxGapMs = 0
    let lastChunkAt: number | null = null
    let notifiedSignature = ''
    const feed = createSseDataReader((payload) => {
      applyAnthropicEvent(state, payload)
      return true
    })
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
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
          const toolCalls = [...state.toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => ({ id: call.id, name: call.name, arguments: call.arguments.length, target: undefined }))
          const signature = `${state.content.length}|${state.reasoning.length}|${toolCalls.map((call) => `${call.name}:${call.arguments}`).join(',')}`
          if (signature !== notifiedSignature) {
            notifiedSignature = signature
            input.onStreamSnapshot({ content: state.content, reasoning: state.reasoning, toolCalls })
          }
        }
      }
    } catch (error) {
      // 部分流已产生：不重试、不拼接，由调用方决定保留还是丢弃。
      const streamedSomething = Boolean(state.content || state.reasoning || state.toolCalls.size)
      if (input.signal.aborted) throw new LlmRequestError('cancelled', { kind: 'aborted', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
      throw new LlmRequestError(error instanceof Error ? error.message : String(error), { kind: 'network', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
    }
    feed('\n')
    if (input.onStreamSnapshot && (state.content || state.reasoning)) {
      const snapshot: LlmStreamSnapshot = { content: state.content, reasoning: state.reasoning, toolCalls: [...state.toolCalls.values()].map((call) => ({ id: call.id, name: call.name, arguments: call.arguments.length })) }
      input.onStreamSnapshot(snapshot)
    }
    return {
      ...anthropicStateToResult(state),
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
    if (error instanceof Error && error.name === 'AbortError') throw new LlmRequestError(`model request timed out after ${Math.round((input.timeoutMs ?? 180_000) / 1000)}s`, { kind: 'timeout', retried, retries, durationMs })
    throw new LlmRequestError(error instanceof Error ? error.message : String(error), { kind: 'network', retried, retries, durationMs })
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', onAbort)
  }
}
