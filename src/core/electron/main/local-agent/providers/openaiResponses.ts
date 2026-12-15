import type { LocalAgentModelConfig, LocalAgentTokenUsage } from '../../../../shared/localAgent/types'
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
  logBodyExcerpt,
  type ParsedChatResult,
  parseMaybeJson,
  parseTokenField,
  readErrorMessage,
  resolveApiKey,
  resolveRetryPolicy,
  sleep,
  streamToolCallSnapshot,
} from './shared'

/**
 * OpenAI Responses API 适配器：chat 形消息/tools → Responses input/tools + SSE 事件解析，
 * 产出与 llm-client 相同的 LlmChatResult。用于 openai_responses 协议（含百炼 web_search / web_extractor / code_interpreter 等上游工具）。
 */

const DEFAULT_TIMEOUT_MS = 180_000

function toResponsesUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (/\/responses$/i.test(trimmed)) return trimmed
  return `${trimmed}/responses`
}

function mapUsage(raw: unknown): LocalAgentTokenUsage | undefined {
  const record = asRecord(raw)
  if (!record) return undefined
  const inputTokens = parseTokenField(record.input_tokens ?? record.prompt_tokens)
  const outputTokens = parseTokenField(record.output_tokens ?? record.completion_tokens)
  const inputDetails = asRecord(record.input_tokens_details ?? record.prompt_tokens_details)
  const outputDetails = asRecord(record.output_tokens_details ?? record.completion_tokens_details)
  const cachedInputTokens = parseTokenField(inputDetails?.cached_tokens)
  const reasoningTokens = parseTokenField(outputDetails?.reasoning_tokens)
  if (inputTokens === undefined && outputTokens === undefined && cachedInputTokens === undefined && reasoningTokens === undefined) return undefined
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  }
}

/** chat 形消息 → Responses input items：开头 system 收进 instructions；中途 system 原位置保留；assistant 工具调用转 function_call；tool 结果转 function_call_output。 */
export function buildResponsesInput(messages: LlmChatMessage[]): { instructions: string; input: Array<Record<string, unknown>> } {
  const instructionParts: string[] = []
  const input: Array<Record<string, unknown>> = []
  let seenConversation = false
  for (const message of messages) {
    if (message.role === 'system') {
      // 开头 system 是会话级指令，放顶层 instructions；中途的提醒/摘要保持在原位置，不能整体搬到最前面。
      if (!seenConversation) {
        if (message.content.trim()) instructionParts.push(message.content)
      } else {
        input.push({ role: 'system', content: message.content || ' ' })
      }
      continue
    }
    seenConversation = true
    if (message.role === 'tool' && message.tool_call_id) {
      input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content })
      continue
    }
    if (message.role === 'assistant') {
      if (message.content.trim()) input.push({ role: 'assistant', content: message.content })
      for (const call of message.tool_calls ?? []) {
        input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments || '{}' })
      }
      continue
    }
    if (message.imageData?.length) {
      const content: Array<Record<string, unknown>> = message.imageData.map((image) => ({ type: 'input_image', image_url: image.dataUrl }))
      content.push({ type: 'input_text', text: message.content || ' ' })
      input.push({ role: 'user', content })
      continue
    }
    input.push({ role: 'user', content: message.content || ' ' })
  }
  return { instructions: instructionParts.join('\n\n'), input }
}

type OpenAiToolDefinition = { function?: { name: string; description?: string; parameters?: Record<string, unknown> } }

const UPSTREAM_RESPONSES_TOOLS: Array<Record<string, unknown>> = [{ type: 'web_search' }, { type: 'web_extractor' }, { type: 'code_interpreter' }]

export function buildResponsesBody(input: ChatCompletionInput, model: LocalAgentModelConfig): Record<string, unknown> {
  const { instructions, input: items } = buildResponsesInput(input.messages)
  const clientTools = (input.tools as OpenAiToolDefinition[])
    .map((tool) => tool.function)
    .filter((fn): fn is NonNullable<typeof fn> => Boolean(fn?.name))
    .map((fn) => ({ type: 'function', name: fn.name, ...(fn.description ? { description: fn.description } : {}), parameters: fn.parameters ?? { type: 'object', properties: {} } }))
  // 摘要、收尾等不带本地工具的请求不加服务端工具，避免辅助调用意外触发联网。
  const upstreamToolsEnabled = model.upstreamTools === true && input.tools.length > 0
  const tools = [...clientTools, ...(upstreamToolsEnabled ? UPSTREAM_RESPONSES_TOOLS : [])]
  return {
    model: model.model,
    ...(instructions ? { instructions } : {}),
    input: items,
    ...(tools.length > 0 ? { tools, ...(clientTools.length > 0 ? { tool_choice: 'auto' } : {}) } : {}),
    ...(model.maxTokens && model.maxTokens > 0 ? { max_output_tokens: model.maxTokens } : {}),
    ...(model.temperature !== undefined ? { temperature: model.temperature } : {}),
    // 百炼 Responses API 的网页抓取/代码解释器等上游工具要求开启思考模式。
    ...(upstreamToolsEnabled ? { enable_thinking: true } : {}),
    stream: true,
  }
}

interface ResponsesToolCallState extends ChatStreamToolCall {
  itemId?: string
  outputIndex?: number
}

interface ResponsesStreamState {
  content: string
  reasoning: string
  toolCalls: ResponsesToolCallState[]
  finishReason: string | null
  usage?: LocalAgentTokenUsage
  rawUsage?: Record<string, unknown>
  responseId?: string
  responseModel?: string
  responseCreated?: number
  error?: string
}

function createResponsesStreamState(): ResponsesStreamState {
  return { content: '', reasoning: '', toolCalls: [], finishReason: null }
}

function findToolCall(state: ResponsesStreamState, itemId?: string, outputIndex?: number): ResponsesToolCallState | undefined {
  if (itemId) {
    const byItem = state.toolCalls.find((call) => call.itemId === itemId)
    if (byItem) return byItem
  }
  if (typeof outputIndex === 'number') {
    const byIndex = state.toolCalls.find((call) => call.outputIndex === outputIndex)
    if (byIndex) return byIndex
  }
  if (state.toolCalls.length === 1) return state.toolCalls[0]
  return undefined
}

function extractMessageText(item: Record<string, unknown>): string {
  const content = Array.isArray(item.content) ? (item.content as Array<Record<string, unknown>>) : []
  return content
    .map((block) => (typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('')
}

function extractReasoningText(item: Record<string, unknown>): string {
  const parts: string[] = []
  for (const key of ['summary', 'content']) {
    const blocks = Array.isArray(item[key]) ? (item[key] as Array<Record<string, unknown>>) : []
    for (const block of blocks) {
      if (typeof block.text === 'string' && block.text) parts.push(block.text)
    }
  }
  return parts.join('\n\n')
}

function captureResponseMeta(state: ResponsesStreamState, response: Record<string, unknown> | undefined): void {
  if (!response) return
  if (typeof response.id === 'string') state.responseId = response.id
  if (typeof response.model === 'string') state.responseModel = response.model
  if (typeof response.created_at === 'number') state.responseCreated = response.created_at
  const usage = mapUsage(response.usage)
  if (usage) state.usage = usage
  const rawUsage = asRecord(response.usage)
  if (rawUsage || response.tool_usage) {
    state.rawUsage = {
      ...(rawUsage ?? {}),
      ...(response.tool_usage ? { tool_usage: response.tool_usage } : {}),
    }
  }
  const output = Array.isArray(response.output) ? (response.output as Array<Record<string, unknown>>) : []
  for (const item of output) captureOutputItem(state, item)
  if (!state.content) {
    const text = typeof response.output_text === 'string' ? response.output_text : ''
    if (text) state.content = text
  }
  if (typeof response.status === 'string') {
    if (response.status === 'incomplete') {
      const details = asRecord(response.incomplete_details)
      state.finishReason = details?.reason === 'max_output_tokens' ? 'length' : 'incomplete'
    } else if (response.status === 'failed') {
      const error = asRecord(response.error)
      if (typeof error?.message === 'string') state.error = error.message
    }
  }
}

function captureOutputItem(state: ResponsesStreamState, item: Record<string, unknown>): void {
  const type = typeof item.type === 'string' ? item.type : ''
  if (type === 'function_call') {
    const itemId = typeof item.id === 'string' ? item.id : undefined
    const callId = typeof item.call_id === 'string' && item.call_id ? item.call_id : itemId
    const outputIndex = typeof item.output_index === 'number' ? item.output_index : undefined
    let call = findToolCall(state, itemId, outputIndex)
    if (!call) {
      call = { id: callId ?? `call-${state.toolCalls.length + 1}`, name: typeof item.name === 'string' ? item.name : '', arguments: '', itemId, outputIndex }
      state.toolCalls.push(call)
    }
    if (typeof item.name === 'string' && item.name && !call.name) call.name = item.name
    if (callId) call.id = callId
    if (typeof item.arguments === 'string' && item.arguments.length >= call.arguments.length) call.arguments = item.arguments
    return
  }
  if (type === 'message' && !state.content) {
    const text = extractMessageText(item)
    if (text) state.content = text
    return
  }
  if (type === 'reasoning' && !state.reasoning) {
    const text = extractReasoningText(item)
    if (text) state.reasoning = text
  }
}

function applyResponsesEvent(state: ResponsesStreamState, payload: string): void {
  let body: unknown
  try {
    body = JSON.parse(payload)
  } catch {
    return
  }
  const record = asRecord(body)
  if (!record) return
  const type = typeof record.type === 'string' ? record.type : ''
  if (type === 'response.created' || type === 'response.in_progress') {
    captureResponseMeta(state, asRecord(record.response))
    return
  }
  if (type === 'response.output_item.added') {
    const item = asRecord(record.item)
    if (!item) return
    const outputIndex = typeof record.output_index === 'number' ? record.output_index : undefined
    if (typeof item.type === 'string' && item.type === 'function_call') {
      const itemId = typeof item.id === 'string' ? item.id : undefined
      let call = findToolCall(state, itemId, outputIndex)
      if (!call) {
        call = {
          id: typeof item.call_id === 'string' && item.call_id ? item.call_id : (itemId ?? `call-${state.toolCalls.length + 1}`),
          name: typeof item.name === 'string' ? item.name : '',
          arguments: '',
          itemId,
          outputIndex,
        }
        state.toolCalls.push(call)
      }
    }
    return
  }
  if (type === 'response.output_text.delta' || type === 'response.refusal.delta') {
    if (typeof record.delta === 'string') state.content += record.delta
    return
  }
  if (type === 'response.output_text.done') {
    if (!state.content && typeof record.text === 'string') state.content = record.text
    return
  }
  if (type === 'response.reasoning_text.delta' || type === 'response.reasoning_summary_text.delta') {
    if (typeof record.delta === 'string') state.reasoning += record.delta
    return
  }
  if (type === 'response.reasoning_text.done') {
    if (!state.reasoning && typeof record.text === 'string') state.reasoning = record.text
    return
  }
  if (type === 'response.function_call_arguments.delta') {
    const itemId = typeof record.item_id === 'string' ? record.item_id : undefined
    const outputIndex = typeof record.output_index === 'number' ? record.output_index : undefined
    const call = findToolCall(state, itemId, outputIndex)
    if (call && typeof record.delta === 'string') call.arguments += record.delta
    return
  }
  if (type === 'response.function_call_arguments.done') {
    const itemId = typeof record.item_id === 'string' ? record.item_id : undefined
    const outputIndex = typeof record.output_index === 'number' ? record.output_index : undefined
    const call = findToolCall(state, itemId, outputIndex)
    if (call && typeof record.arguments === 'string' && record.arguments.length >= call.arguments.length) call.arguments = record.arguments
    return
  }
  if (type === 'response.output_item.done') {
    const item = asRecord(record.item)
    if (item) {
      if (typeof record.output_index === 'number' && item.type === 'function_call' && typeof item.output_index !== 'number') {
        const call = findToolCall(state, typeof item.id === 'string' ? item.id : undefined, record.output_index)
        if (call && call.outputIndex === undefined) call.outputIndex = record.output_index
      }
      captureOutputItem(state, item)
    }
    return
  }
  if (type === 'response.completed' || type === 'response.incomplete') {
    const response = asRecord(record.response)
    captureResponseMeta(state, response)
    if (!state.finishReason) state.finishReason = state.toolCalls.some((call) => call.name) ? 'tool_calls' : 'stop'
    return
  }
  if (type === 'response.failed' || type === 'error') {
    const response = asRecord(record.response)
    const error = asRecord(response?.error) ?? asRecord(record.error)
    const message = typeof error?.message === 'string' ? error.message : typeof record.message === 'string' ? record.message : 'upstream response failed'
    state.error = message
  }
}

function responsesStateToResult(state: ResponsesStreamState): ParsedChatResult {
  const toolCalls = state.toolCalls.filter((call) => call.name).map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }))
  return {
    content: state.content,
    ...(state.reasoning ? { reasoning: state.reasoning } : {}),
    toolCalls,
    finishReason: state.finishReason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
    usage: state.usage,
    responseId: state.responseId,
    responseModel: state.responseModel,
    responseCreated: state.responseCreated,
    rawUsage: state.rawUsage,
  }
}

function parseResponsesBody(body: unknown, status: number): ParsedChatResult {
  const record = asRecord(body)
  if (!record) throw new Error(readErrorMessage(body, status))
  if (record.type === 'error' || record.error) throw new Error(readErrorMessage(body, status))
  const state = createResponsesStreamState()
  captureResponseMeta(state, record)
  if (state.error) throw new Error(state.error)
  if (!state.finishReason) state.finishReason = state.toolCalls.some((call) => call.name) ? 'tool_calls' : 'stop'
  return responsesStateToResult(state)
}

function streamSnapshot(state: ResponsesStreamState): LlmStreamSnapshot {
  return {
    content: state.content,
    reasoning: state.reasoning,
    toolCalls: state.toolCalls.filter((call) => call.name).map((call) => streamToolCallSnapshot(call)),
  }
}

export async function requestOpenAiResponses(input: ChatCompletionInput): Promise<LlmChatResult> {
  const endpoint = toResponsesUrl(input.model.baseUrl)
  const apiKey = resolveApiKey(input.model)
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal.aborted) controller.abort()
  else input.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS)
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
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        signal: controller.signal,
        body: JSON.stringify(buildResponsesBody(input, input.model)),
      })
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
      const parsed = parseResponsesBody(parseMaybeJson(await response.text()), 200)
      const durationMs = Date.now() - startedAt
      if (parsed.content || parsed.reasoning) {
        input.onStreamSnapshot?.({ content: parsed.content, reasoning: parsed.reasoning ?? '', toolCalls: parsed.toolCalls.map(streamToolCallSnapshot) })
      }
      return { ...parsed, durationMs, firstTokenMs: durationMs, firstContentMs: parsed.content ? durationMs : null, firstReasoningMs: null, streamChunks: 0, streamMaxGapMs: 0 }
    }
    const state = createResponsesStreamState()
    const feed = createSseDataReader((payload) => {
      applyResponsesEvent(state, payload)
      return true
    })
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
          const snapshot = streamSnapshot(state)
          const signature = `${snapshot.content.length}|${snapshot.reasoning.length}|${snapshot.toolCalls.map((call) => `${call.name}:${call.arguments}`).join(',')}`
          if (signature !== notifiedSignature) {
            notifiedSignature = signature
            input.onStreamSnapshot(snapshot)
          }
        }
      }
    } catch (error) {
      const streamedSomething = Boolean(state.content || state.reasoning || state.toolCalls.length)
      if (input.signal.aborted) throw new LlmRequestError('cancelled', { kind: 'aborted', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
      throw new LlmRequestError(error instanceof Error ? error.message : String(error), { kind: 'network', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
    }
    feed('\n')
    if (state.error) {
      const streamedSomething = Boolean(state.content || state.reasoning || state.toolCalls.length)
      throw new LlmRequestError(state.error, { kind: 'http', retried, retries, durationMs: Date.now() - startedAt, partialStream: streamedSomething })
    }
    if (input.onStreamSnapshot && (state.content || state.reasoning)) {
      input.onStreamSnapshot({ content: state.content, reasoning: state.reasoning, toolCalls: streamSnapshot(state).toolCalls })
    }
    return {
      ...responsesStateToResult(state),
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
