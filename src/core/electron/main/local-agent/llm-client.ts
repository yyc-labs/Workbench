import type { LocalAgentChatMessage, LocalAgentModelConfig, LocalAgentTokenUsage } from '../../../shared/localAgent/types'

export type LlmChatMessage = LocalAgentChatMessage

export interface LlmToolCall {
  id: string
  name: string
  arguments: string
}

export interface LlmChatResult {
  content: string
  toolCalls: LlmToolCall[]
  finishReason: string | null
  usage?: LocalAgentTokenUsage
}

const DEFAULT_TIMEOUT_MS = 180_000

function parseTokenField(value: unknown): number | undefined {
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : undefined
}

/** openai_chat 用 prompt/completion_tokens，兼容部分网关回传的 input/output_tokens。 */
function parseUsage(raw: unknown): LocalAgentTokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const inputTokens = parseTokenField(record.prompt_tokens ?? record.input_tokens)
  const outputTokens = parseTokenField(record.completion_tokens ?? record.output_tokens)
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0 }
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

export async function requestChatCompletion(input: { model: LocalAgentModelConfig; messages: LlmChatMessage[]; tools: readonly unknown[]; signal: AbortSignal; timeoutMs?: number }): Promise<LlmChatResult> {
  if (input.model.protocol !== 'openai_chat') {
    throw new Error(`Local Agent currently supports openai_chat models only (got ${input.model.protocol}).`)
  }
  const endpoint = toChatCompletionsUrl(input.model.baseUrl)
  const apiKey = resolveApiKey(input.model)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal.aborted) controller.abort()
  else input.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: input.model.model,
        messages: input.messages,
        tools: input.tools.length > 0 ? input.tools : undefined,
        tool_choice: input.tools.length > 0 ? 'auto' : undefined,
        temperature: input.model.temperature,
        stream: false,
      }),
    })
    const raw = await response.text()
    let body: unknown = raw
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      // keep raw text for the error message
    }
    if (!response.ok) {
      throw new Error(readErrorMessage(body, response.status))
    }
    const record = (body ?? {}) as Record<string, unknown>
    const choice = (record.choices as Array<Record<string, unknown>> | undefined)?.[0]
    const message = (choice?.message ?? {}) as Record<string, unknown>
    const content = typeof message.content === 'string' ? message.content : ''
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
      toolCalls,
      finishReason: typeof choice?.finish_reason === 'string' ? (choice.finish_reason as string) : null,
      usage: parseUsage(record.usage),
    }
  } catch (error) {
    if (input.signal.aborted) throw new Error('cancelled')
    if (error instanceof Error && error.name === 'AbortError') throw new Error(`model request timed out after ${Math.round((input.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s`)
    throw error instanceof Error ? error : new Error(String(error))
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', onAbort)
  }
}
