import {
  accumulateLocalAgentUsage,
  DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW,
  type LocalAgentCommandPolicy,
  type LocalAgentContextBreakdown,
  type LocalAgentLocale,
  type LocalAgentMessage,
  type LocalAgentModelConfig,
  type LocalAgentRunChange,
  type LocalAgentRunStatus,
  type LocalAgentToolStreamProgress,
  type LocalAgentUsageSummary,
} from '../../../shared/localAgent/types'
import { translateMain } from '../mainI18n'
import { mapWithConcurrency } from './concurrency'
import { distributeContextTokens, estimateTextTokens } from './context-breakdown'
import { buildCompressionRequest, buildSummaryMessage, planContextCompression } from './context-compression'
import type { AgentExclusions } from './file-ops'
import { type LlmChatMessage, type LlmChatResult, LlmRequestError, type LlmToolCall, requestChatCompletion } from './llm-client'
import { AgentToolError } from './path-utils'
import type { LocalAgentAppToolResult, LocalAgentRunCommandResult } from './protocol'
import { executeLocalAgentTool, LOCAL_AGENT_TOOL_DEFINITIONS } from './tools'
import { isReadOnlyLocalAgentTool } from './tools/specs'

const MAX_CONTEXT_CHARS = 120_000

/** usage 对象通常很小；异常大的自定义字段只留键名，避免日志行膨胀。 */
const MAX_RAW_USAGE_CHARS = 4_096

const TOOL_DEFINITION_TOKENS = estimateTextTokens(JSON.stringify(LOCAL_AGENT_TOOL_DEFINITIONS))

function estimateMessageTokens(message: LlmChatMessage): number {
  const toolArgs = message.tool_calls?.reduce((sum, call) => sum + estimateTextTokens(call.function.arguments), 0) ?? 0
  return estimateTextTokens(message.content) + toolArgs + 4
}

function boundedRawUsage(raw: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined
  try {
    return JSON.stringify(raw).length <= MAX_RAW_USAGE_CHARS ? raw : { truncated: true, keys: Object.keys(raw) }
  } catch {
    return undefined
  }
}

/** 流式预览的推送间隔；落库仍只有结束时一次。 */
const STREAM_PREVIEW_INTERVAL_MS = 90

function streamToolProgress(toolCalls: ReadonlyArray<{ id: string; name: string; arguments: number; target?: string }>): LocalAgentToolStreamProgress | undefined {
  for (let index = toolCalls.length - 1; index >= 0; index -= 1) {
    const call = toolCalls[index]
    if (call.name) {
      return {
        name: call.name,
        arguments: call.arguments,
        ...(call.id ? { callId: call.id } : {}),
        ...(call.target ? { target: call.target } : {}),
      }
    }
  }
  return undefined
}

/** 只读工具并发执行的上限。 */
const MAX_PARALLEL_TOOL_CALLS = 4

export interface ReactLoopOptions {
  projectId: string
  runId: string
  projectPath: string
  locale: LocalAgentLocale
  model: LocalAgentModelConfig
  /** 每步读取一次：设置页调大后，正在跑的运行也能继续。 */
  getMaxSteps: () => number
  maxFileWriteBytes: number
  commandPolicy: LocalAgentCommandPolicy
  exclusions: AgentExclusions
  systemPrompt: string
  userPrompt: string
  /** 续聊时回放的历史模型消息（不含 system）。 */
  priorMessages?: LlmChatMessage[]
  signal: AbortSignal
  emitMessage: (message: LocalAgentMessage) => Promise<void>
  updateMessage: (message: LocalAgentMessage) => Promise<void>
  /** 流式增量预览：只推送界面，不落盘；同一 id 的消息在结束时由 updateMessage 落库。 */
  emitMessagePreview: (message: LocalAgentMessage) => void
  setStatus: (status: LocalAgentRunStatus, extra?: { step?: number; error?: string | null; contextTokens?: number; usage?: LocalAgentUsageSummary; contextBreakdown?: LocalAgentContextBreakdown; compressedMessages?: number }) => Promise<void>
  /** 自动上下文压缩；主进程按设置决定是否传入。 */
  compression?: { thresholdPercent: number; keepPercent: number; model: LocalAgentModelConfig }
  journal: (type: string, data?: Record<string, unknown>) => Promise<void>
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number }) => Promise<boolean>
  runCommand: (input: { command: string; cwdAbsolute: string; timeoutSec: number }) => Promise<LocalAgentRunCommandResult>
  callAppTool: (name: string, args: Record<string, unknown>) => Promise<LocalAgentAppToolResult>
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

export async function runLocalAgentLoop(options: ReactLoopOptions): Promise<'success' | 'cancelled' | 'max-steps'> {
  const messages: LlmChatMessage[] = [{ role: 'system', content: options.systemPrompt }, ...sanitizePriorContext(options.priorMessages ?? []), { role: 'user', content: options.userPrompt }]
  let step = 0
  /** 最近一次主请求的真实输入用量：达到阈值时先压缩再发请求。 */
  let lastInputTokens: number | undefined
  /** 本次运行累计 token 用量（含缓存/推理），随运行记录落盘。 */
  let usageTotals: LocalAgentUsageSummary | undefined
  /** 流式消息暂存槽（0 号位）：成功收尾清空；失败/取消时在 finally 落库，保留已生成的部分内容。 */
  const streamingSlot: LocalAgentMessage[] = []

  /** 落库失败只记日志，不改变工具/模型调用本身的结果（曾经把落盘竞态误报成工具失败）。 */
  const persistMessage = async (message: LocalAgentMessage): Promise<void> => {
    try {
      await options.updateMessage(message)
    } catch (error) {
      await options
        .journal('message.persist-failed', {
          messageId: message.id,
          message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        })
        .catch(() => undefined)
    }
  }

  const compression = options.compression
  const compressionWindow = options.model.contextWindow && options.model.contextWindow > 0 ? options.model.contextWindow : DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW

  /** 上一次请求的输入接近窗口阈值时，先把早期上下文摘要掉再发请求。 */
  const maybeCompressContext = async (): Promise<void> => {
    if (!compression || lastInputTokens === undefined) return
    if (lastInputTokens < (compressionWindow * compression.thresholdPercent) / 100) return
    const plan = planContextCompression(messages.slice(1), { contextWindow: compressionWindow, keepPercent: compression.keepPercent })
    if (!plan) return
    await options.journal('context.compress.start', { headMessages: plan.head.length, tailMessages: plan.tail.length, inputTokens: lastInputTokens })
    try {
      const response = await requestChatCompletion({ model: compression.model, messages: buildCompressionRequest(plan.head), tools: [], signal: options.signal, timeoutMs: 120_000 })
      const summary = response.content.trim()
      if (!summary) return
      messages.splice(0, messages.length, messages[0], buildSummaryMessage(summary), ...plan.tail)
      lastInputTokens = undefined
      if (response.usage) usageTotals = accumulateLocalAgentUsage(usageTotals, response.usage)
      await options.setStatus('running', {
        step,
        compressedMessages: plan.head.length,
        ...(response.usage && usageTotals ? { usage: usageTotals, contextTokens: response.usage.inputTokens + response.usage.outputTokens } : {}),
      })
      await options.emitMessage({ id: `system-compress-${Date.now()}`, role: 'system', content: translateMain(options.locale, 'localAgent.context.compressed', { count: plan.head.length }), at: Date.now(), compressSummary: summary })
      await options.journal('context.compress', {
        headMessages: plan.head.length,
        tailMessages: plan.tail.length,
        summary: summary.slice(0, 4_000),
        usage: response.usage,
        durationMs: response.durationMs,
        manual: false,
      })
    } catch (error) {
      // 压缩失败不阻塞运行，仍由 trimMessages 硬截断兜底。
      await options.journal('context.compress.failed', { message: (error instanceof Error ? error.message : String(error)).slice(0, 1_000) }).catch(() => undefined)
    }
  }

  try {
    while (true) {
      if (options.signal.aborted) return 'cancelled'
      const maxSteps = options.getMaxSteps()
      if (step >= maxSteps) {
        // 软停：不判失败，保留上下文，用户回一句话即可在新一轮里继续。
        await options.journal('run.max-steps', { step, maxSteps })
        return 'max-steps'
      }
      step += 1
      await options.setStatus('running', { step })
      await maybeCompressContext()
      await options.journal('model.request', { step, messageCount: messages.length, model: options.model.model })

      let stepPreview: LocalAgentMessage | null = null
      let lastPreviewAt = 0
      let lastToolName: string | undefined
      let previewEmits = 0
      let response: LlmChatResult
      const requestMessages = trimMessages(messages)
      const historyTokens = requestMessages.slice(1, Math.max(1, requestMessages.length - 1)).reduce((sum, message) => sum + estimateMessageTokens(message), 0)
      const systemPromptTokens = estimateTextTokens(requestMessages[0]?.content ?? '')
      const currentInputTokens = estimateTextTokens(options.userPrompt)
      try {
        response = await requestChatCompletion({
          model: options.model,
          messages: requestMessages,
          tools: LOCAL_AGENT_TOOL_DEFINITIONS,
          signal: options.signal,
          onStreamSnapshot: (snapshot) => {
            const now = Date.now()
            const tool = streamToolProgress(snapshot.toolCalls)
            if (!stepPreview) {
              // 首个有内容的增量（正文/思考/工具参数）才建立预览消息，避免产生空壳消息。
              if (!snapshot.content && !snapshot.reasoning && !tool) return
              stepPreview = {
                id: `assistant-${step}-${Date.now()}`,
                role: 'assistant',
                content: snapshot.content,
                ...(snapshot.reasoning ? { reasoning: snapshot.reasoning } : {}),
                ...(tool ? { stream: tool } : {}),
                at: now,
              }
              streamingSlot[0] = stepPreview
              lastPreviewAt = now
              lastToolName = tool?.name
              previewEmits += 1
              options.emitMessagePreview(stepPreview)
              return
            }
            stepPreview.content = snapshot.content
            if (snapshot.reasoning) stepPreview.reasoning = snapshot.reasoning
            if (tool) stepPreview.stream = tool
            else delete stepPreview.stream
            const toolSwitched = tool?.name !== lastToolName
            if (!toolSwitched && now - lastPreviewAt < STREAM_PREVIEW_INTERVAL_MS) return
            lastPreviewAt = now
            lastToolName = tool?.name
            previewEmits += 1
            options.emitMessagePreview(stepPreview)
          },
        })
      } catch (error) {
        const failure = error instanceof LlmRequestError ? error : null
        await options
          .journal('model.error', {
            step,
            kind: failure?.kind ?? 'unknown',
            status: failure?.status ?? null,
            retried: failure?.retried ?? false,
            durationMs: failure?.durationMs ?? null,
            bodyExcerpt: failure?.bodyExcerpt ?? null,
            message: (error instanceof Error ? error.message : String(error)).slice(0, 2_000),
          })
          .catch(() => undefined)
        throw error
      }
      const contextBreakdown = response.usage ? distributeContextTokens({ systemPrompt: systemPromptTokens, tools: TOOL_DEFINITION_TOKENS, messages: historyTokens, currentInput: currentInputTokens }, response.usage.inputTokens) : undefined
      await options.journal('model.response', {
        step,
        finishReason: response.finishReason,
        contentLength: response.content.length,
        toolCalls: response.toolCalls.map((call) => call.name),
        usage: response.usage,
        rawUsage: boundedRawUsage(response.rawUsage),
        responseId: response.responseId,
        responseModel: response.responseModel,
        responseCreated: response.responseCreated,
        systemFingerprint: response.systemFingerprint,
        durationMs: response.durationMs,
        firstTokenMs: response.firstTokenMs,
        firstContentMs: response.firstContentMs ?? null,
        firstReasoningMs: response.firstReasoningMs ?? null,
        streamChunks: response.streamChunks ?? 0,
        streamMaxGapMs: response.streamMaxGapMs ?? 0,
        previewEmits,
        contextBreakdown,
      })
      if (response.usage) {
        lastInputTokens = response.usage.inputTokens
        usageTotals = accumulateLocalAgentUsage(usageTotals, response.usage)
        await options.setStatus('running', { step, contextTokens: response.usage.inputTokens + response.usage.outputTokens, usage: usageTotals, contextBreakdown })
      }

      if (response.content.trim() || response.reasoning?.trim()) {
        const assistantMessage: LocalAgentMessage = stepPreview ?? {
          id: `assistant-${step}-${Date.now()}`,
          role: 'assistant',
          content: response.content,
          at: Date.now(),
        }
        assistantMessage.content = response.content
        if (response.reasoning?.trim()) assistantMessage.reasoning = response.reasoning
        else delete assistantMessage.reasoning
        delete assistantMessage.stream
        await persistMessage(assistantMessage)
        streamingSlot.length = 0
        await options.journal('assistant.message', { messageId: assistantMessage.id, contentLength: response.content.length, reasoningLength: response.reasoning?.length ?? 0 })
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

      const toolCalls = response.toolCalls
      const buildToolMessage = (call: LlmToolCall): LocalAgentMessage => ({
        id: `tool-${call.id}-${Date.now()}`,
        role: 'tool',
        content: '',
        at: Date.now(),
        tool: { callId: call.id, name: call.name, source: 'builtin', status: 'running' },
      })

      const executeToolCall = async (call: LlmToolCall, toolMessage: LocalAgentMessage): Promise<LlmChatMessage> => {
        await options.journal('tool.call', { callId: call.id, name: call.name, argsPreview: safeArgsPreview(call.name, call.arguments) })
        const startedAt = Date.now()
        try {
          const args = parseToolArguments(call.arguments)
          const target = typeof args.path === 'string' ? args.path : typeof args.command === 'string' ? args.command : undefined
          toolMessage.tool!.target = target
          const result = await executeLocalAgentTool(call.name, args, {
            projectPath: options.projectPath,
            locale: options.locale,
            maxFileWriteBytes: options.maxFileWriteBytes,
            commandPolicy: options.commandPolicy,
            exclusions: options.exclusions,
            signal: options.signal,
            requestApproval: options.requestApproval,
            runCommand: options.runCommand,
            callAppTool: options.callAppTool,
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
          await persistMessage(toolMessage)
          await options.journal('tool.result', {
            callId: call.id,
            name: call.name,
            ok: result.ok,
            code: result.code ?? null,
            summary: result.summary,
            durationMs: toolMessage.tool!.durationMs,
          })
          return { role: 'tool', tool_call_id: call.id, content: JSON.stringify(result.data ?? { ok: result.ok, summary: result.summary }) }
        } catch (error) {
          const toolError = error instanceof AgentToolError ? error : new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
          toolMessage.tool!.status = toolError.code === 'REJECTED' ? 'rejected' : 'failed'
          toolMessage.tool!.errorCode = toolError.code
          toolMessage.tool!.summary = toolError.message
          toolMessage.tool!.durationMs = Date.now() - startedAt
          await persistMessage(toolMessage)
          await options.journal('tool.result', {
            callId: call.id,
            name: call.name,
            ok: false,
            code: toolError.code,
            error: toolError.message,
            durationMs: toolMessage.tool!.durationMs,
          })
          return { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, code: toolError.code, error: toolError.message, ...(toolError.data ?? {}) }) }
        }
      }

      if (toolCalls.length > 1 && toolCalls.every((call) => isReadOnlyLocalAgentTool(call.name))) {
        // 全是只读调用：先按顺序亮出运行态，再并发执行，结果按原顺序回填给模型。
        const toolMessages = toolCalls.map(buildToolMessage)
        for (const toolMessage of toolMessages) await options.emitMessage(toolMessage)
        const results = await mapWithConcurrency(toolCalls, MAX_PARALLEL_TOOL_CALLS, async (call, index) => {
          if (options.signal.aborted) return null
          return await executeToolCall(call, toolMessages[index])
        })
        if (options.signal.aborted) return 'cancelled'
        for (const message of results) if (message) messages.push(message)
      } else {
        for (const call of toolCalls) {
          if (options.signal.aborted) return 'cancelled'
          const toolMessage = buildToolMessage(call)
          await options.emitMessage(toolMessage)
          messages.push(await executeToolCall(call, toolMessage))
        }
      }
    }
  } finally {
    const pendingStream = streamingSlot[0]
    streamingSlot.length = 0
    if (pendingStream && (pendingStream.content.trim() || pendingStream.reasoning?.trim())) {
      await options.updateMessage({ ...pendingStream, stream: undefined }).catch(() => undefined)
    }
    if (options.onContext) {
      try {
        await options.onContext(trimMessages(messages))
      } catch {
        // context persistence is best-effort
      }
    }
  }
}
