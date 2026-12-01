import type { LocalAgentCommandPolicy, LocalAgentMessage, LocalAgentModelConfig, LocalAgentRunChange, LocalAgentRunStatus } from '../../../shared/localAgent/types'
import type { AgentExclusions } from './file-ops'
import { type LlmChatMessage, requestChatCompletion } from './llm-client'
import { AgentToolError } from './path-utils'
import { executeLocalAgentTool, LOCAL_AGENT_TOOL_DEFINITIONS } from './tools'

const MAX_CONTEXT_CHARS = 120_000

export interface ReactLoopOptions {
  projectId: string
  runId: string
  projectPath: string
  model: LocalAgentModelConfig
  maxSteps: number
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  exclusions: AgentExclusions
  wslDistro: string
  preferredShell?: string
  systemPrompt: string
  userPrompt: string
  /** 续聊时回放的历史模型消息（不含 system）。 */
  priorMessages?: LlmChatMessage[]
  signal: AbortSignal
  emitMessage: (message: LocalAgentMessage) => Promise<void>
  updateMessage: (message: LocalAgentMessage) => Promise<void>
  setStatus: (status: LocalAgentRunStatus, extra?: { step?: number; error?: string | null; contextTokens?: number }) => Promise<void>
  journal: (type: string, data?: Record<string, unknown>) => Promise<void>
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number }) => Promise<boolean>
  recordChange: (change: Omit<LocalAgentRunChange, 'seq'>, backupContent: string | null) => Promise<void>
  /** 运行结束时保存完整上下文，供下一轮续聊回放。 */
  onContext?: (messages: LlmChatMessage[]) => Promise<void>
}

function messageChars(message: LlmChatMessage): number {
  return message.content.length + (message.tool_calls?.reduce((sum, call) => sum + call.function.arguments.length + call.function.name.length, 0) ?? 0)
}

/** 控制上下文体积：保留 system + 原始诉求，其余从尾部回填，且不从 tool 结果中间切断。 */
function trimMessages(messages: LlmChatMessage[]): LlmChatMessage[] {
  if (messages.length <= 2) return messages
  const total = messages.reduce((sum, message) => sum + messageChars(message), 0)
  if (total <= MAX_CONTEXT_CHARS) return messages
  let used = messageChars(messages[0]) + messageChars(messages[1])
  let cut = 2
  for (let index = messages.length - 1; index >= 2; index -= 1) {
    const next = used + messageChars(messages[index])
    if (next > MAX_CONTEXT_CHARS) break
    used = next
    cut = index
  }
  while (cut < messages.length && messages[cut].role === 'tool') cut += 1
  return [messages[0], messages[1], ...messages.slice(cut)]
}

function safeArgsPreview(name: string, raw: string): string {
  if (name === 'write_file' || name === 'replace_in_file') return '[file content omitted]'
  return raw.slice(0, 2_000)
}

/** 取消/异常可能留下不完整的 tool_calls 组；续聊前裁掉，避免上游拒绝请求。 */
function sanitizePriorContext(input: LlmChatMessage[]): LlmChatMessage[] {
  const result: LlmChatMessage[] = []
  let pending = new Map<string, number>()
  const dropPending = () => {
    if (pending.size === 0) return
    const dropIndex = Math.min(...pending.values())
    result.splice(dropIndex)
    pending = new Map()
  }
  for (const message of input) {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      dropPending()
      result.push(message)
      pending = new Map(message.tool_calls.map((call) => [call.id, result.length - 1]))
      continue
    }
    if (message.role === 'tool' && message.tool_call_id) {
      if (!pending.has(message.tool_call_id)) continue
      result.push(message)
      pending.delete(message.tool_call_id)
      continue
    }
    dropPending()
    result.push(message)
  }
  dropPending()
  return result
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed as Record<string, unknown>
  } catch {
    throw new AgentToolError('INVALID_ARGS', 'tool arguments must be a valid JSON object')
  }
}

export async function runLocalAgentLoop(options: ReactLoopOptions): Promise<'success' | 'cancelled'> {
  const messages: LlmChatMessage[] = [{ role: 'system', content: options.systemPrompt }, ...sanitizePriorContext(options.priorMessages ?? []), { role: 'user', content: options.userPrompt }]
  let step = 0

  try {
    while (true) {
      if (options.signal.aborted) return 'cancelled'
      if (step >= options.maxSteps) throw new Error(`Reached the maximum step count (${options.maxSteps}).`)
      step += 1
      await options.setStatus('running', { step })
      await options.journal('model.request', { step, messageCount: messages.length, model: options.model.model })

      const response = await requestChatCompletion({
        model: options.model,
        messages: trimMessages(messages),
        tools: LOCAL_AGENT_TOOL_DEFINITIONS,
        signal: options.signal,
      })
      await options.journal('model.response', {
        step,
        finishReason: response.finishReason,
        contentLength: response.content.length,
        toolCalls: response.toolCalls.map((call) => call.name),
        usage: response.usage,
      })
      if (response.usage) {
        await options.setStatus('running', { step, contextTokens: response.usage.inputTokens + response.usage.outputTokens })
      }

      if (response.content.trim()) {
        const assistantMessage: LocalAgentMessage = {
          id: `assistant-${step}-${Date.now()}`,
          role: 'assistant',
          content: response.content,
          at: Date.now(),
        }
        await options.emitMessage(assistantMessage)
        await options.journal('assistant.message', { messageId: assistantMessage.id, contentLength: response.content.length })
      }

      if (response.toolCalls.length === 0) {
        if (!response.content.trim()) throw new Error('The model returned neither text nor tool calls.')
        messages.push({ role: 'assistant', content: response.content })
        return 'success'
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        tool_calls: response.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      })

      for (const call of response.toolCalls) {
        if (options.signal.aborted) return 'cancelled'
        const toolMessage: LocalAgentMessage = {
          id: `tool-${call.id}-${Date.now()}`,
          role: 'tool',
          content: '',
          at: Date.now(),
          tool: {
            callId: call.id,
            name: call.name,
            source: 'builtin',
            status: 'running',
          },
        }
        await options.emitMessage(toolMessage)
        await options.journal('tool.call', { callId: call.id, name: call.name, argsPreview: safeArgsPreview(call.name, call.arguments) })
        const startedAt = Date.now()

        try {
          const args = parseToolArguments(call.arguments)
          const target = typeof args.path === 'string' ? args.path : typeof args.command === 'string' ? args.command : undefined
          toolMessage.tool!.target = target
          const result = await executeLocalAgentTool(call.name, args, {
            projectPath: options.projectPath,
            maxFileWriteBytes: options.maxFileWriteBytes,
            commandPolicy: options.commandPolicy,
            exclusions: options.exclusions,
            wslDistro: options.wslDistro,
            preferredShell: options.preferredShell,
            signal: options.signal,
            requestApproval: options.requestApproval,
          })
          toolMessage.tool!.status = result.ok ? 'success' : 'failed'
          toolMessage.tool!.summary = result.summary
          toolMessage.tool!.detail = result.detail
          toolMessage.tool!.durationMs = Date.now() - startedAt
          if (typeof result.data?.exitCode === 'number' || result.data?.exitCode === null) {
            toolMessage.tool!.exitCode = (result.data?.exitCode as number | null) ?? null
          }
          if (result.change) {
            await options.recordChange(
              {
                path: result.change.path,
                kind: result.change.kind,
                beforeSha: result.change.beforeSha,
                afterSha: result.change.afterSha,
                added: result.change.added,
                removed: result.change.removed,
                at: Date.now(),
              },
              result.change.backupContent,
            )
          }
          await options.updateMessage(toolMessage)
          await options.journal('tool.result', {
            callId: call.id,
            name: call.name,
            ok: result.ok,
            code: result.code ?? null,
            summary: result.summary,
            durationMs: toolMessage.tool!.durationMs,
          })
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(result.data ?? { ok: result.ok, summary: result.summary }),
          })
        } catch (error) {
          const toolError = error instanceof AgentToolError ? error : new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
          toolMessage.tool!.status = toolError.code === 'REJECTED' ? 'rejected' : 'failed'
          toolMessage.tool!.errorCode = toolError.code
          toolMessage.tool!.summary = toolError.message
          toolMessage.tool!.durationMs = Date.now() - startedAt
          await options.updateMessage(toolMessage)
          await options.journal('tool.result', {
            callId: call.id,
            name: call.name,
            ok: false,
            code: toolError.code,
            error: toolError.message,
            durationMs: toolMessage.tool!.durationMs,
          })
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ ok: false, code: toolError.code, error: toolError.message, ...(toolError.data ?? {}) }),
          })
        }
      }
    }
  } finally {
    if (options.onContext) {
      try {
        await options.onContext(trimMessages(messages))
      } catch {
        // context persistence is best-effort
      }
    }
  }
}
