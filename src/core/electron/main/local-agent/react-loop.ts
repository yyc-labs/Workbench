import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { ApprovalQuestion } from '../../../shared/approval/types'
import { resolveLocalAgentContextBudget } from '../../../shared/localAgent/contextBudget'
import type { LocalAgentRunPhase } from '../../../shared/localAgent/runLifecycle'
import { summarizeLocalAgentToolParams } from '../../../shared/localAgent/tool-params'
import {
  accumulateLocalAgentUsage,
  DEFAULT_LOCAL_AGENT_IMAGE_TOKENS,
  type LocalAgentChangeScope,
  type LocalAgentCommandPolicySnapshot,
  type LocalAgentContextBreakdown,
  type LocalAgentContextNote,
  type LocalAgentErrorCode,
  type LocalAgentFileAttachment,
  type LocalAgentImageAttachment,
  type LocalAgentInterjectionInput,
  type LocalAgentLocale,
  type LocalAgentMessage,
  type LocalAgentModelConfig,
  type LocalAgentPlanItem,
  type LocalAgentRetryConfig,
  type LocalAgentRunChange,
  type LocalAgentRunStatus,
  type LocalAgentToolParam,
  type LocalAgentToolStreamProgress,
  type LocalAgentUsageSummary,
} from '../../../shared/localAgent/types'
import { translateMain } from '../mainI18n'
import { mapWithConcurrency } from './concurrency'
import { distributeContextTokens, estimateTextTokens } from './context-breakdown'
import { buildCompressionRequest, buildSummaryMessage, planContextHandoff } from './context-compression'
import { diagnosticArgs, type LocalAgentDiagnosticEntry } from './diagnostics'
import type { AgentExclusions } from './file-ops'
import { type LlmChatMessage, type LlmChatResult, LlmRequestError, type LlmToolCall, requestChatCompletion } from './llm-client'
import { appendPartialAssistantMessage } from './partial-message'
import { AgentToolError } from './path-utils'
import type { LocalAgentAppToolResult, LocalAgentAskUserOutcome, LocalAgentRunCommandResult } from './protocol'
import { executeLocalAgentTool } from './tools'
import type { BuiltinToolResult } from './tools/file-tools'
import { createAgentImageBudget, type AgentImageAccess, type AgentImageBudget } from './tools/image-tools'
import { isReadOnlyLocalAgentTool, type OpenAiToolDefinition, planLocalAgentToolCalls } from './tools/specs'

/** 护栏：连续无进展（没有写盘或命令）到这些步数时提醒模型。第一档语气轻、第二档收紧，两档都进模型上下文；用完本轮不再提醒，也不中断。 */
const STALL_NUDGE_STEPS: readonly number[] = [15, 30]

/** 读取/搜索类调用重复到第几次给一条轻提示（不打断运行）。 */
const REPEAT_NUDGE_AT = 3

/** 会话命名工具名：首轮首批工具调用后仍未用它，就由循环兜底提醒一次。 */
const THREAD_TITLE_TOOL_NAME = 'app_set_thread_title'

/** usage 对象通常很小；异常大的自定义字段只留键名，避免日志行膨胀。 */
const MAX_RAW_USAGE_CHARS = 4_096

function estimateMessageTokens(message: LlmChatMessage, imageTokens: number): number {
  const toolArgs = message.tool_calls?.reduce((sum, call) => sum + estimateTextTokens(call.function.arguments), 0) ?? 0
  const images = (message.images?.length ?? 0) * imageTokens
  return estimateTextTokens(message.content) + estimateTextTokens(message.reasoning ?? '') + toolArgs + images + 4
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

function streamToolProgress(toolCalls: ReadonlyArray<{ id: string; name: string; arguments: number; target?: string; params?: LocalAgentToolParam[] }>): LocalAgentToolStreamProgress | undefined {
  for (let index = toolCalls.length - 1; index >= 0; index -= 1) {
    const call = toolCalls[index]
    if (call.name) {
      return {
        name: call.name,
        arguments: call.arguments,
        ...(call.id ? { callId: call.id } : {}),
        ...(call.target ? { target: call.target } : {}),
        ...(call.params?.length ? { params: call.params } : {}),
      }
    }
  }
  return undefined
}

/** 工具调用并发执行的上限（只读一轮，或写盘分组之间）。 */
const MAX_PARALLEL_TOOL_CALLS = 4

/** 一次工具调用的执行结果；写盘工具带回落盘后的 sha，用于同文件组内接续校验。 */
type ExecutedToolCall = { message: LlmChatMessage; imageMessage: LlmChatMessage | null; sha256?: string }

/** 子 Agent 运行进度（只更新父工具卡，不进入父上下文）。 */
export interface LocalAgentSubagentProgress {
  step: number
  toolName?: string
  toolStatus?: string
  /** 轨迹文件路径：子代理第一次落盘后回传，父卡据此在运行中读取并展示过程。 */
  transcriptPath?: string
}

export interface LocalAgentSubagentRequest {
  callId: string
  goal: string
  context?: string
  depth: number
  /** 父 loop 的取消信号：父级取消/超时后子代理必须跟着停。 */
  signal?: AbortSignal
  onProgress: (progress: LocalAgentSubagentProgress) => void
}

export interface LocalAgentSubagentResult {
  ok: boolean
  answer: string
  error?: string
  code?: string
  steps: number
  /** timeout = 自己的墙钟预算用完被中止，已有产出随 answer 带回。 */
  status: 'success' | 'failed' | 'cancelled' | 'stalled' | 'timeout'
  usage?: LocalAgentUsageSummary
  transcriptPath?: string
}

/** 合并子 Agent 汇总用量（父 run 的成本展示用，不进入父上下文计量）。 */
function combineUsage(current: LocalAgentUsageSummary | undefined, extra: LocalAgentUsageSummary | undefined): LocalAgentUsageSummary | undefined {
  if (!extra) return current
  if (!current) return extra
  return {
    inputTokens: current.inputTokens + extra.inputTokens,
    outputTokens: current.outputTokens + extra.outputTokens,
    cachedInputTokens: current.cachedInputTokens + extra.cachedInputTokens,
    reasoningTokens: current.reasoningTokens + extra.reasoningTokens,
    cacheWriteInputTokens: current.cacheWriteInputTokens + extra.cacheWriteInputTokens,
    calls: current.calls + extra.calls,
  }
}

/** 重连提示里的失败归因：界面据此显示「网络波动 / 服务限流 / 服务端错误」。 */
function retryErrorCode(status: number | undefined): LocalAgentErrorCode {
  if (status === 429) return 'rate-limit'
  if (typeof status === 'number' && status >= 500) return 'server'
  return 'network'
}

export interface ReactLoopOptions {
  projectId: string
  runId: string
  projectPath: string
  locale: LocalAgentLocale
  model: LocalAgentModelConfig
  /** 请求级失败（未产生部分流、未取消）时改用的回退模型；同一 run 内不换上下文。 */
  fallback?: LocalAgentModelConfig
  maxFileWriteBytes: number
  /** 每个工具调用发起时读取一次：主进程可在运行中热更新命令策略。 */
  getCommandPolicy: () => LocalAgentCommandPolicySnapshot
  /** 每次模型请求前读取一次：主进程可在运行中热更新重连次数/间隔。 */
  getRetryConfig?: () => LocalAgentRetryConfig
  /** 请求级自动重连前通知（界面展示「Xs 后重连 k/N」并留审计）。 */
  onRetry?: (notice: { attempt: number; maxRetries: number; delayMs: number; errorCode: LocalAgentErrorCode }) => void
  /** auto 模式下端点拒收 reasoning_content：交给主进程把该模型改写成「合并」并落盘，一次定死。 */
  onReasoningReplayDowngrade?: (info: { modelId: string }) => void
  exclusions: AgentExclusions
  /** 本 run 固定的工具面：与 system prompt 同属一个能力组，主/备模型共用。 */
  tools: readonly OpenAiToolDefinition[]
  /** 子 Agent 递归深度上限（主 Agent 为 0，默认 0 表示不提供子 Agent）。 */
  maxSubagentDepth?: number
  /** 步数预算：到顶后不再给工具，强制收尾（子 Agent 用；主 run 不设）。 */
  maxSteps?: number
  /** 图片额度账本：同一 run 树的父子 loop 传同一个对象，额度不因子代理重置。 */
  imageBudget?: AgentImageBudget
  /** 当前 Agent 的递归深度：子 Agent 运行内部复用同一循环。 */
  subagentDepth?: number
  /** 子 Agent 不直接向用户提问：交给父 Agent 统一询问。 */
  allowAskUser?: boolean
  /** 启动子 Agent；缺失时 run_subagent 调用被拒绝。 */
  runSubagent?: (input: LocalAgentSubagentRequest) => Promise<LocalAgentSubagentResult>
  /** 随包 skills 根目录：read_skill 按需读取白名单技能。 */
  skillsRoot: string | null
  systemPrompt: string
  /** 会话级冻结的项目上下文：作为独立一条 user 消息插在 system 之后，避免连坐 tools 的缓存前缀。 */
  projectContext?: string
  userPrompt: string
  /** 撤销 / checkpoint 恢复提示：拼在本轮 user 消息开头，保持 system 前缀稳定。 */
  revertNotice?: string
  /** 用户消息附带的图片（已落盘）；请求前转 data URL，上下文只保留路径。 */
  userAttachments?: LocalAgentImageAttachment[]
  /** 用户消息附带引用的文件；项目外文件只对本次运行放行读取。 */
  userFiles?: LocalAgentFileAttachment[]
  /** 浏览器标签 / 网页标注等上下文备注：拼在本轮 user 提示末尾，不写进落盘正文。 */
  userContextNotes?: LocalAgentContextNote[]
  /** 单张图片在本地上下文估算中的 token 数。 */
  imageTokenEstimate?: number
  /** read_image 每 run 的注入上限；每次调用时读取，支持运行中热更新。 */
  getMaxImagesPerRun?: () => number
  /** 命令执行 shell 标签（pwsh / bash (WSL)）：写入工具卡与审批卡。 */
  shellLabel?: string
  /** 续聊时回放的历史模型消息（不含 system）。 */
  priorMessages?: LlmChatMessage[]
  signal: AbortSignal
  /** 运行内相位上报（不落库）：steering 准入与调度用。 */
  setPhase?: (phase: LocalAgentRunPhase) => void
  /** 一次性取走运行中注入的用户补充（在每次模型请求前调用；返回后队列清空）。 */
  drainInterjections?: () => LocalAgentInterjectionInput[]
  emitMessage: (message: LocalAgentMessage) => Promise<void>
  updateMessage: (message: LocalAgentMessage) => Promise<void>
  /** 流式增量预览：只推送界面，不落盘；同一 id 的消息在结束时由 updateMessage 落库。 */
  emitMessagePreview: (message: LocalAgentMessage) => void
  setStatus: (
    status: LocalAgentRunStatus,
    extra?: {
      step?: number
      error?: string | null
      contextTokens?: number
      usage?: LocalAgentUsageSummary
      contextBreakdown?: LocalAgentContextBreakdown
      compressedMessages?: number
      sentMessages?: number
      totalMessages?: number
    },
  ) => Promise<void>
  /** 自动上下文压缩；主进程按设置决定是否传入。 */
  compression?: { thresholdPercent: number; model: LocalAgentModelConfig }
  journal: (type: string, data?: Record<string, unknown>) => Promise<void>
  /** 失败/异常收录（线程级 diagnostics.jsonl）；写失败不影响运行。 */
  recordDiagnostic?: (entry: LocalAgentDiagnosticEntry) => Promise<void>
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number; danger?: boolean; shell?: string }) => Promise<boolean>
  /** 项目/主目录之外的写入审批；拒绝时写入直接失败。 */
  requestFileWrite: (input: { path: string; operation?: 'write' | 'delete'; permanent?: boolean }) => Promise<boolean>
  /** 写前备份：先落备份再写盘，返回改动 seq（撤销时定位备份）。 */
  prepareWrite: (input: { path: string; scope: LocalAgentChangeScope; backupContent: string | null }) => Promise<number>
  /** 本应用 local-agent 存储根目录：文件工具只读。 */
  localAgentStorageDir: string
  /** 需求有歧义时向用户提问（可多题、可选多选）；按顺序返回每题选中原文，另带用户单写的一句补充，跳过返回 null。 */
  askUser: (input: { questions: ApprovalQuestion[] }) => Promise<LocalAgentAskUserOutcome | null>
  runCommand: (input: { command: string; cwdAbsolute: string; timeoutSec: number }) => Promise<LocalAgentRunCommandResult>
  callAppTool: (name: string, args: Record<string, unknown>) => Promise<LocalAgentAppToolResult>
  /** read_image 落盘（会话级附件）；缺失时该工具不可用。 */
  saveImageAttachment?: (input: { id: string; mimeType: string; dataUrl: string }) => Promise<string>
  recordChange: (change: LocalAgentRunChange) => Promise<void>
  /** 运行结束时保存完整上下文，供下一轮续聊回放。 */
  onContext?: (messages: LlmChatMessage[]) => Promise<void>
}

function messageChars(message: LlmChatMessage): number {
  return message.content.length + (message.reasoning?.length ?? 0) + (message.tool_calls?.reduce((sum, call) => sum + call.function.arguments.length + call.function.name.length, 0) ?? 0)
}

/**
 * 控制上下文体积：保留 system + 原始诉求，其余从尾部回填，且不从 tool 结果中间切断。
 * 丢弃以「整轮」为单位——切在半段思考中间比不给更糟，模型会读到一段没有结论的自言自语。
 */
function trimMessages(messages: LlmChatMessage[], maxChars: number, fixedPrefix = 1): LlmChatMessage[] {
  // 固定头 = system（+ 冻结的项目上下文）+ 原始诉求；其余按整轮从尾部回填。
  const headCount = Math.min(messages.length, fixedPrefix + 1)
  if (messages.length <= headCount) return messages
  const total = messages.reduce((sum, message) => sum + messageChars(message), 0)
  if (total <= maxChars) return messages
  let used = 0
  for (let index = 0; index < headCount; index += 1) used += messageChars(messages[index])
  let cut = headCount
  for (let index = messages.length - 1; index >= headCount; index -= 1) {
    const next = used + messageChars(messages[index])
    if (next > maxChars) break
    used = next
    cut = index
  }
  while (cut < messages.length && messages[cut].role === 'tool') cut += 1
  return [...messages.slice(0, headCount), ...messages.slice(cut)]
}

function safeArgsPreview(name: string, raw: string): string {
  if (name === 'write_file' || name === 'edit_file' || name === 'replace_in_file' || name === 'patch_file') return '[file content omitted]'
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

/** 运行态就先亮出目标（命令 / 路径）：等执行完才补，审批刚通过的那一段卡片是空白的。 */
function peekToolTarget(rawArgs: string): string | undefined {
  try {
    const args = JSON.parse(rawArgs || '{}') as Record<string, unknown>
    if (typeof args.command === 'string' && args.command.trim()) return args.command
    if (typeof args.path === 'string' && args.path.trim()) return args.path
    if (typeof args.goal === 'string' && args.goal.trim()) return args.goal
    if (typeof args.id === 'string' && args.id.trim()) return args.id
    return undefined
  } catch {
    return undefined
  }
}

/** 运行态的参数摘要：参数此时已完整到达，解析失败就当没有，不影响执行。 */
function peekToolParams(name: string, rawArgs: string): LocalAgentToolParam[] {
  try {
    return summarizeLocalAgentToolParams(name, JSON.parse(rawArgs || '{}'))
  } catch {
    return []
  }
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

/** 工具调用指纹：参数按键名排序后序列化，避免格式差异让重复调用看起来像新调用。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, item]) => `${key}:${stableStringify(item)}`)
      .join(',')}}`
  }
  return typeof value === 'string' ? value : String(value)
}

function toolCallSignature(name: string, rawArgs: string): string {
  try {
    return `${name}:${stableStringify(JSON.parse(rawArgs || '{}'))}`
  } catch {
    return `${name}:${rawArgs.trim()}`
  }
}

/** 图片只在发请求前转 data URL：上下文/消息落盘只保留路径，避免 base64 膨胀台账文件。 */
async function hydrateImages(input: LlmChatMessage[]): Promise<LlmChatMessage[]> {
  if (!input.some((message) => message.images?.length)) return input
  return await Promise.all(
    input.map(async (message) => {
      if (!message.images?.length) return message
      const imageData: Array<{ mimeType: string; dataUrl: string }> = []
      for (const image of message.images) {
        try {
          const buffer = await fs.readFile(image.path)
          imageData.push({ mimeType: image.mimeType, dataUrl: `data:${image.mimeType};base64,${buffer.toString('base64')}` })
        } catch {
          // 附件被清理或迁移丢失：跳过该图，保留同条消息的文本。
        }
      }
      return imageData.length ? { ...message, imageData } : message
    }),
  )
}

/** 附件文件清单仅进模型侧提示，不写进落盘的消息正文；外部文件靠只读白名单配合 read_file。 */
function buildUserFileContext(files: LocalAgentFileAttachment[]): string {
  const folders = files.filter((file) => file.kind === 'directory')
  const regularFiles = files.filter((file) => file.kind !== 'directory')
  const sections: string[] = []
  if (regularFiles.length > 0) {
    const lines = regularFiles.map((file) => {
      const size = file.size ? ` · ${file.size} bytes` : ''
      return file.relativePath ? `- ${file.relativePath}${size}` : `- ${file.path}${size} (outside the project; read_file accepts this absolute path in this run)`
    })
    sections.push(['[Attached files]', 'The user attached these files to this message. Read them with read_file when you need their contents.', ...lines].join('\n'))
  }
  if (folders.length > 0) {
    const lines = folders.map((folder) => `- ${folder.relativePath ?? folder.path}/`)
    sections.push(['[Attached folders]', 'The user attached these folders to this message. Browse them with list_files, then read files inside with read_file.', ...lines].join('\n'))
  }
  return sections.join('\n\n')
}

/**
 * 上下文备注（浏览器标签 / 网页标注）只进模型侧提示，和文件引用一样不写进用户消息正文。
 * 每条备注自带标题与正文，Agent 靠标题就能分辨「这是哪个标签 / 哪一处标注」。
 */
function buildUserContextNotes(notes: LocalAgentContextNote[]): string {
  if (notes.length === 0) return ''
  const blocks = notes.map((note, index) => [`${index + 1}. [${note.kind}] ${note.title}`, note.text].join('\n'))
  return ['[Attached browser context]', 'The user attached the following browser context to this message. Browser tools accept these tab ids directly; annotations carry the element selector, text and the user note.', ...blocks].join('\n')
}

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export async function runLocalAgentLoop(options: ReactLoopOptions): Promise<'success' | 'cancelled' | 'stalled'> {
  const imageTokenValue = options.imageTokenEstimate ?? DEFAULT_LOCAL_AGENT_IMAGE_TOKENS
  // 工具面随 run 固定：请求体与 token 估算共用同一份序列化结果。
  const toolDefinitionsJson = JSON.stringify(options.tools)
  const userImages = (options.userAttachments ?? []).flatMap((attachment) => (attachment.path ? [{ path: attachment.path, mimeType: attachment.mimeType, width: attachment.width, height: attachment.height }] : []))
  // run 内可变副本：插话带入的文件要并进后续工具调用的读取白名单。
  const userFiles: LocalAgentFileAttachment[] = [...(options.userFiles ?? [])]
  /**
   * 图片额度账本：同一 run 树的父子 loop 共用一份，子代理不会因为“新上下文”多出额度。
   * 只有注入去重哈希按上下文各自维护——子代理没看过的图仍要真实注入。
   */
  const imageBudget: AgentImageBudget = options.imageBudget ?? createAgentImageBudget()
  /** read_image 的运行级状态：去重（用户附件已进入上下文）、共享额度账本、落盘通道。 */
  const imageAccess: AgentImageAccess | null = options.saveImageAttachment
    ? {
        injectedHashes: new Set<string>(),
        droppedHashes: new Set<string>(),
        budget: imageBudget,
        ...(options.getMaxImagesPerRun ? { getMaxImagesPerRun: options.getMaxImagesPerRun } : {}),
        supportsVision: false,
        save: options.saveImageAttachment,
      }
    : null
  if (imageAccess) {
    // 用户附带的图片已经实际进入上下文，同样占用“注入图片数”的额度。
    imageBudget.usedCount += userImages.length
    for (const image of userImages) {
      try {
        const buffer = await fs.readFile(image.path)
        imageAccess.injectedHashes.add(sha256Buffer(buffer))
        imageBudget.usedBytes += buffer.byteLength
      } catch {
        // 附件被清理：不参与去重，read_image 仍可按路径重新读取。
      }
    }
  }
  const userFileContext = buildUserFileContext(userFiles)
  const userContextNoteText = buildUserContextNotes(options.userContextNotes ?? [])
  const userPrompt = [options.userPrompt.trim(), userFileContext, userContextNoteText].filter(Boolean).join('\n\n')
  // 回退提示追加在本轮 user 消息末尾：用户原文、文件引用与历史消息的相对顺序都不变，system 前缀也不动。
  const requestPrompt = options.revertNotice?.trim() ? [userPrompt, options.revertNotice.trim()].filter((item) => item.trim()).join('\n\n') : userPrompt
  // 冻结的项目上下文作为独立 user 消息紧跟 system：system 与 tools 因此全程跨项目一致，缓存才能吃满。
  const projectContext = options.projectContext?.trim()
  /** 固定前缀消息数（system [: 项目上下文]）：压缩与硬截断都必须原样保留。 */
  const fixedPrefix = projectContext ? 2 : 1
  const messages: LlmChatMessage[] = [{ role: 'system', content: options.systemPrompt }, ...(projectContext ? [{ role: 'user' as const, content: projectContext }] : []), ...sanitizePriorContext(options.priorMessages ?? []), { role: 'user', content: requestPrompt, ...(userImages.length ? { images: userImages } : {}) }]
  // 会话命名兜底只适用于主 Agent 的会话首轮：续聊已有历史（说明命名机会早过了），子 Agent 也不提供该工具。
  const canRemindThreadTitle = !options.priorMessages?.length && (options.subagentDepth ?? 0) === 0 && options.tools.some((tool) => tool.function.name === THREAD_TITLE_TOOL_NAME)
  let step = 0
  /** 最近一次主请求的真实输入用量：达到阈值时先压缩再发请求。 */
  let lastInputTokens: number | undefined
  /** 上下文快照首个请求前只预写一次：运行中「查看上下文」就有本轮内容，收尾再覆盖为最终版。 */
  let contextSnapshotSeeded = false
  /** 本次运行累计 token 用量（含缓存/推理），随运行记录落盘。 */
  let usageTotals: LocalAgentUsageSummary | undefined
  /** 子 Agent 的累计用量：只并入父 run 的成本展示，不进入父上下文。 */
  let subagentUsageTotals: LocalAgentUsageSummary | undefined
  const totalUsage = (): LocalAgentUsageSummary | undefined => combineUsage(usageTotals, subagentUsageTotals)
  /** 流式消息暂存槽（0 号位）：成功收尾清空；失败/取消时在 finally 落库，保留已生成的部分内容。 */
  const streamingSlot: LocalAgentMessage[] = []
  /** 护栏状态：无进展步数、已提醒次数、每个工具调用指纹的出现次数。均为本轮运行态，续聊重新计。 */
  let stalledSteps = 0
  let nudgeCount = 0
  /** 步数预算是否已触发：一旦触发就不再给工具，只让模型写最终报告。 */
  let stepBudgetReached = false
  /** 图片额度耗尽是否已提示过用户：同一 loop 只提示一次，不刷屏。 */
  let imageBudgetHinted = false
  /** 会话命名兜底：本次运行是否已经处理过（命名了或已提醒），避免反复催。 */
  let titleReminderSettled = false
  const callSignatures = new Map<string, number>()
  /** 已提示过的重复读取指纹：每个 run 只提示一次，不重复刷屏。 */
  const repeatHintedSignatures = new Set<string>()
  /** 当前 run 实际使用的模型：主模型请求级失败并成功回退后，后续步骤固定用回退模型，避免每步重复失败。 */
  let activeModel = options.model
  /** 最近一次 update_plan 快照：nudge 与收尾提示引用它（闭包赋值，读取走函数避免控制流收窄）。 */
  let latestPlan: LocalAgentPlanItem[] | null = null
  const currentPlan = (): LocalAgentPlanItem[] => latestPlan ?? []

  /** 落库失败只记日志，不改变工具/模型调用本身的结果（曾经把落盘竞态误报成工具失败）。 */
  const persistMessage = async (message: LocalAgentMessage): Promise<void> => {
    try {
      await options.updateMessage(message)
    } catch (error) {
      const errorText = (error instanceof Error ? error.message : String(error)).slice(0, 500)
      await options
        .journal('message.persist-failed', {
          messageId: message.id,
          message: errorText,
        })
        .catch(() => undefined)
      await options
        .recordDiagnostic?.({
          kind: 'persist-failed',
          severity: 'error',
          message: errorText,
          extra: { messageId: message.id },
        })
        .catch(() => undefined)
    }
  }

  const compression = options.compression
  /** 裁剪、压缩阈值、界面计量条共用同一份生效上限，避免「显示 4% 而实际已贴边」。 */
  const contextBudget = resolveLocalAgentContextBudget(options.model.contextWindow)

  /**
   * 上一次请求的输入接近生效上限时，把整段历史换成一份交接摘要再发请求。
   * 历史全部丢弃，只留固定前缀 + 摘要 + 一条续接提示（wire 上必须至少有一条 user 消息）。
   * 触发点在请求边界：此刻所有 tool 结果都已回填，不存在被切断的调用组。
   */
  const maybeCompressContext = async (): Promise<void> => {
    if (!compression || lastInputTokens === undefined) return
    if (lastInputTokens < (contextBudget.usableTokens * compression.thresholdPercent) / 100) return
    const plan = planContextHandoff(messages.slice(fixedPrefix))
    if (!plan) return
    await options.journal('context.compress.start', { messages: plan.head.length, inputTokens: lastInputTokens })
    try {
      const response = await requestChatCompletion({ model: compression.model, messages: buildCompressionRequest(plan.head), tools: [], signal: options.signal, timeoutMs: 120_000, retry: options.getRetryConfig?.() })
      const summary = response.content.trim()
      if (!summary) return
      // 固定前缀（system + 项目上下文）永远保留：压缩只能动历史，否则“我在哪个项目”会随摘要一起丢。
      messages.splice(0, messages.length, ...messages.slice(0, fixedPrefix), buildSummaryMessage(summary), {
        role: 'user',
        content: translateMain(options.locale, 'localAgent.context.handoffPrompt'),
        synthetic: 'handoff',
      })
      // 压缩是全丢掉：历史里的图片已经不在上下文里，字节额度随之归还（否则压缩完还卡着旧图的字节）。
      // 去重集合不清，而是把已注入的哈希改标成“已丢弃”：之后再 read_image 只回“曾被压缩掉、不重复注入”，
      // 既省字节也省 token，同时不会谎报“图还在对话里”把模型带向幻觉。
      if (imageAccess) {
        for (const contentHash of imageAccess.injectedHashes) imageAccess.droppedHashes?.add(contentHash)
        imageAccess.injectedHashes.clear()
      }
      imageBudget.usedBytes = 0
      lastInputTokens = undefined
      if (response.usage) usageTotals = accumulateLocalAgentUsage(usageTotals, response.usage)
      // 交接后的真实占用要等下一次请求回报；这里不拿摘要请求的用量冒充新上下文。
      await options.setStatus('running', { step, compressedMessages: plan.head.length, ...(response.usage && usageTotals ? { usage: totalUsage() } : {}) })
      await options.emitMessage({ id: `system-compress-${Date.now()}`, role: 'system', content: translateMain(options.locale, 'localAgent.context.compressed', { count: plan.head.length }), at: Date.now(), compressSummary: summary })
      await options.journal('context.compress', {
        handoff: true,
        droppedMessages: plan.head.length,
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
      // 步数预算（子 Agent 专用）：到顶后本循环不再给工具，用一次无工具的请求逼模型收尾。
      if (!stepBudgetReached && options.maxSteps !== undefined && step >= options.maxSteps) {
        stepBudgetReached = true
        await options.journal('run.step-budget', { step, maxSteps: options.maxSteps })
        const notice = translateMain(options.locale, 'localAgent.stall.stepBudget', { steps: String(options.maxSteps) })
        messages.push({ role: 'system', content: notice })
        await options.emitMessage({ id: `system-step-budget-${Date.now()}`, role: 'system', content: notice, at: Date.now() }).catch(() => undefined)
      }
      step += 1
      await options.setStatus('running', { step })
      await maybeCompressContext()
      // steering 注入点：tool 结果总在此前全部回填，user 消息插在两次 assistant 之间协议安全。
      for (const interjection of options.drainInterjections?.() ?? []) {
        if (options.signal.aborted) return 'cancelled'
        const attachments: LocalAgentImageAttachment[] = []
        for (const image of interjection.attachments) {
          if (!options.saveImageAttachment) break
          const dataUrl = image.dataUrl ?? ''
          if (!dataUrl) continue
          try {
            const filePath = await options.saveImageAttachment({ id: image.id, mimeType: image.mimeType, dataUrl })
            attachments.push({ id: image.id, name: image.name, mimeType: image.mimeType, width: image.width, height: image.height, path: filePath })
            // read_image 预算对齐：插话图片也算已注入。
            if (imageAccess) {
              const buffer = await fs.readFile(filePath)
              imageAccess.injectedHashes.add(sha256Buffer(buffer))
              imageBudget.usedCount += 1
              imageBudget.usedBytes += buffer.byteLength
            }
          } catch {
            await options.journal('run.steer.image-failed', { step, imageId: image.id }).catch(() => undefined)
          }
        }
        // 文件引用并入 run 内清单：后续工具调用即可读取（项目外文件只读放行）。
        for (const file of interjection.files) {
          if (!userFiles.some((item) => item.path === file.path)) userFiles.push(file)
        }
        const fileContext = buildUserFileContext(interjection.files)
        const noteContext = buildUserContextNotes(interjection.contextNotes ?? [])
        const modelContent = [interjection.text.trim(), fileContext, noteContext].filter(Boolean).join('\n\n')
        const images = attachments.flatMap((item) => (item.path ? [{ path: item.path, mimeType: item.mimeType, width: item.width, height: item.height }] : []))
        messages.push({ role: 'user', content: modelContent, ...(images.length ? { images } : {}) })
        await options.emitMessage({
          id: interjection.messageId,
          role: 'user',
          content: interjection.text,
          at: Date.now(),
          interjection: true,
          ...(attachments.length ? { attachments } : {}),
          ...(interjection.files.length ? { files: interjection.files } : {}),
          ...(interjection.contextNotes?.length ? { contextNotes: interjection.contextNotes } : {}),
        })
        await options.journal('run.steer.consumed', { step, length: interjection.text.length, images: attachments.length, files: interjection.files.length, contextNotes: interjection.contextNotes?.length ?? 0 })
      }
      options.setPhase?.('model-streaming')
      await options.journal('model.request', { step, messageCount: messages.length, model: activeModel.model })

      let stepPreview: LocalAgentMessage | null = null
      let lastPreviewAt = 0
      let lastToolName: string | undefined
      let previewEmits = 0
      let response: LlmChatResult
      const requestMessages = trimMessages(messages, contextBudget.maxChars, fixedPrefix)
      // 首个请求发出前先落一份本轮快照：运行中打开「查看上下文」看到的就是本轮已发出的输入，
      // 不再只等收尾那份（会话首轮于是也没有空白期）。收尾的 finally 会用最终版覆盖同一路径。
      if (!contextSnapshotSeeded) {
        contextSnapshotSeeded = true
        if (options.onContext) await options.onContext(requestMessages).catch(() => undefined)
      }
      const hydratedMessages = await hydrateImages(requestMessages)
      const historyTokens = requestMessages.slice(fixedPrefix, Math.max(fixedPrefix, requestMessages.length - 1)).reduce((sum, message) => sum + estimateMessageTokens(message, imageTokenValue), 0)
      // 固定前缀（system + 项目上下文）都归到 systemPrompt 一栏，避免上下文拆分加起来对不上。
      const systemPromptTokens = estimateTextTokens(requestMessages[0]?.content ?? '') + (projectContext ? estimateTextTokens(projectContext) : 0)
      const currentInputTokens = estimateTextTokens(requestPrompt)
      try {
        const issueRequest = (model: LocalAgentModelConfig) =>
          requestChatCompletion({
            model,
            messages: hydratedMessages,
            tools: stepBudgetReached ? [] : options.tools,
            signal: options.signal,
            retry: options.getRetryConfig?.(),
            onReasoningReplayDowngrade: (info) => options.onReasoningReplayDowngrade?.(info),
            onRetry: (notice) => {
              const errorCode = retryErrorCode(notice.status)
              // delayMs=0 表示等待结束、正在发起下一次请求：只更新界面，不重复记审计。
              if (notice.delayMs > 0) {
                void options.journal('model.retry', { step, attempt: notice.attempt, maxRetries: notice.maxRetries, delayMs: notice.delayMs, status: notice.status ?? null, errorCode }).catch(() => undefined)
                void options
                  .recordDiagnostic?.({
                    kind: 'model-retry',
                    severity: 'warn',
                    message: `retry ${notice.attempt}/${notice.maxRetries} in ${notice.delayMs}ms`,
                    step,
                    code: errorCode,
                    errorCode,
                    retryAttempts: notice.attempt,
                    extra: { status: notice.status ?? null },
                  })
                  .catch(() => undefined)
              }
              options.onRetry?.({ attempt: notice.attempt, maxRetries: notice.maxRetries, delayMs: notice.delayMs, errorCode })
            },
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
        try {
          response = await issueRequest(activeModel)
        } catch (error) {
          const failure = error instanceof LlmRequestError ? error : null
          // 回退模型：仅未产生部分流的可重试失败；同请求重发一次，不换上下文，成功后本 run 固定使用回退模型。
          const fallback = options.fallback
          const canFallback = Boolean(fallback && fallback.id !== activeModel.id && failure && failure.kind !== 'aborted' && !failure.partialStream && !options.signal.aborted)
          if (!canFallback || !fallback) throw error
          await options.journal('model.fallback', { step, from: activeModel.model, to: fallback.model, kind: failure?.kind ?? 'unknown' })
          await options
            .recordDiagnostic?.({
              kind: 'model-fallback',
              severity: 'warn',
              message: `fallback ${activeModel.model} -> ${fallback.model}`,
              step,
              code: failure?.kind ?? 'unknown',
              retryAttempts: failure?.retries ?? 0,
              extra: { from: activeModel.model, to: fallback.model, status: failure?.status ?? null },
            })
            .catch(() => undefined)
          await options.emitMessage({ id: `system-fallback-${Date.now()}`, role: 'system', content: translateMain(options.locale, 'localAgent.model.fallback', { model: fallback.name || fallback.model }), at: Date.now() })
          stepPreview = null
          streamingSlot.length = 0
          activeModel = fallback
          response = await issueRequest(fallback)
        }
      } catch (error) {
        const failure = error instanceof LlmRequestError ? error : null
        const failureMessage = (error instanceof Error ? error.message : String(error)).slice(0, 2_000)
        await options
          .journal('model.error', {
            step,
            kind: failure?.kind ?? 'unknown',
            status: failure?.status ?? null,
            retried: failure?.retried ?? false,
            durationMs: failure?.durationMs ?? null,
            bodyExcerpt: failure?.bodyExcerpt ?? null,
            message: failureMessage,
          })
          .catch(() => undefined)
        await options
          .recordDiagnostic?.({
            kind: 'model-error',
            severity: 'error',
            message: failureMessage,
            step,
            code: failure?.kind ?? 'unknown',
            retryAttempts: failure?.retries ?? 0,
            durationMs: failure?.durationMs,
            extra: {
              status: failure?.status ?? null,
              retried: failure?.retried ?? false,
              partialStream: failure?.partialStream ?? false,
              bodyExcerpt: failure?.bodyExcerpt ?? null,
            },
            stack: failure ? undefined : error instanceof Error ? error.stack : undefined,
          })
          .catch(() => undefined)
        throw error
      }
      const toolDefinitionTokens = estimateTextTokens(toolDefinitionsJson)
      const contextBreakdown = response.usage ? distributeContextTokens({ systemPrompt: systemPromptTokens, tools: toolDefinitionTokens, messages: historyTokens, currentInput: currentInputTokens }, response.usage.inputTokens) : undefined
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
        // 历史思考到底按哪种方式发的：响应体能看出思考，但看不出传法，排这类问题全靠这一格。
        reasoningWire: response.reasoningWire ?? null,
      })
      const totals = response.usage ? accumulateLocalAgentUsage(usageTotals, response.usage) : null
      if (response.usage) lastInputTokens = response.usage.inputTokens
      if (totals) usageTotals = totals
      // 送出条数小于本地条数，说明这一轮请求被裁剪过；界面据此能看出「它在反复读已经读过的东西」。
      await options.setStatus('running', {
        step,
        sentMessages: requestMessages.length,
        totalMessages: messages.length,
        ...(response.usage && totals ? { contextTokens: response.usage.inputTokens + response.usage.outputTokens, usage: totalUsage(), contextBreakdown } : {}),
      })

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

      const reasoningForModel = response.reasoning?.trim() ? response.reasoning : undefined

      // 步数预算已触发：这一轮是收尾请求（无工具），正文即子代理交给父 Agent 的部分报告。
      if (stepBudgetReached) {
        messages.push({ role: 'assistant', content: response.content, ...(reasoningForModel ? { reasoning: reasoningForModel } : {}) })
        return 'stalled'
      }

      if (response.toolCalls.length === 0) {
        // 只出思考、不出正文的模型很常见：思考就是它这一轮说的话，用它收尾而不是报错。
        if (!response.content.trim() && !reasoningForModel) throw new Error('The model returned neither text nor tool calls.')
        messages.push({ role: 'assistant', content: response.content, ...(reasoningForModel ? { reasoning: reasoningForModel } : {}), ...(response.thinkingBlocks?.length ? { thinkingBlocks: response.thinkingBlocks } : {}) })
        // 收尾但计划没结清：补一条不阻断的 system 提示，让用户知道还差什么。
        const openCount = currentPlan().filter((item) => item.status !== 'done').length
        if (openCount > 0 && !options.signal.aborted) {
          await options.emitMessage({ id: `system-plan-open-${Date.now()}`, role: 'system', content: translateMain(options.locale, 'localAgent.stall.planOpenExit', { count: String(openCount) }), at: Date.now() }).catch(() => undefined)
        }
        return 'success'
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        ...(reasoningForModel ? { reasoning: reasoningForModel } : {}),
        ...(response.thinkingBlocks?.length ? { thinkingBlocks: response.thinkingBlocks } : {}),
        tool_calls: response.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
      })

      const toolCalls = response.toolCalls
      options.setPhase?.('tool-executing')
      const buildToolMessage = (call: LlmToolCall): LocalAgentMessage => {
        const target = peekToolTarget(call.arguments)
        const params = peekToolParams(call.name, call.arguments)
        return {
          id: `tool-${call.id}-${Date.now()}`,
          role: 'tool',
          content: '',
          at: Date.now(),
          tool: { callId: call.id, name: call.name, source: 'builtin', status: 'running', ...(target ? { target } : {}), ...(params.length > 0 ? { params } : {}) },
        }
      }

      const executeToolCall = async (call: LlmToolCall, toolMessage: LocalAgentMessage, expectedShaOverride?: string): Promise<ExecutedToolCall> => {
        const signature = toolCallSignature(call.name, call.arguments)
        callSignatures.set(signature, (callSignatures.get(signature) ?? 0) + 1)
        await options.journal('tool.call', { callId: call.id, name: call.name, argsPreview: safeArgsPreview(call.name, call.arguments) })
        const startedAt = Date.now()
        try {
          const args = parseToolArguments(call.arguments)
          // 同文件组内后续编辑沿用前一次落盘的 sha，模型原始参数仍保持基线不变。
          // 只对可 rebase 的调用生效：edit_file 全锚点 op / replace_in_file 靠文本定位，叠加后仍对齐；
          // 行号类编辑（edit_file 含行号 op、patch_file）不进同文件组（见 planLocalAgentToolCalls）。
          if (expectedShaOverride && (call.name === 'edit_file' || call.name === 'replace_in_file')) args.expectedSha256 = expectedShaOverride
          if (call.name === 'ask_user' && options.allowAskUser === false) {
            throw new AgentToolError('REJECTED', 'sub-agents cannot ask the user directly; stop and put the question and candidate options in your final report so the parent agent can ask')
          }
          const target = typeof args.path === 'string' ? args.path : typeof args.command === 'string' ? args.command : typeof args.goal === 'string' ? args.goal : typeof args.url === 'string' ? args.url : typeof args.ref === 'string' ? args.ref : typeof args.id === 'string' ? args.id : undefined
          toolMessage.tool!.target = target

          /** 子 Agent：复用完整循环，只把最终报告和进度带回父上下文。 */
          const runSubagentTool = async (): Promise<BuiltinToolResult> => {
            const goal = typeof args.goal === 'string' ? args.goal.trim() : ''
            if (!goal) throw new AgentToolError('INVALID_ARGS', 'goal is required')
            const context = typeof args.context === 'string' ? args.context.trim() : undefined
            const depth = (options.subagentDepth ?? 0) + 1
            const maxDepth = options.maxSubagentDepth ?? 0
            if (depth > maxDepth) throw new AgentToolError('REJECTED', `maximum sub-agent depth (${maxDepth}) reached`)
            if (!options.runSubagent) throw new AgentToolError('REJECTED', 'sub-agents are disabled in this run')
            toolMessage.tool!.subagent = { callId: call.id, goal, depth, steps: 0, status: 'running' }
            let lastProgressAt = 0
            let result: LocalAgentSubagentResult
            try {
              result = await options.runSubagent({
                callId: call.id,
                goal,
                ...(context ? { context } : {}),
                depth,
                signal: options.signal,
                onProgress: (progress) => {
                  const info = toolMessage.tool!.subagent
                  if (!info) return
                  info.steps = progress.step
                  if (progress.toolName) info.currentTool = progress.toolName
                  // 轨迹路径一到就不等进度节流：界面要能立刻展开看，而不是转半秒空卡。
                  if (progress.transcriptPath && !info.transcriptPath) {
                    info.transcriptPath = progress.transcriptPath
                    void options.updateMessage(toolMessage).catch(() => undefined)
                    return
                  }
                  const now = Date.now()
                  if (now - lastProgressAt < 500) return
                  lastProgressAt = now
                  void options.updateMessage(toolMessage).catch(() => undefined)
                },
              })
            } catch (error) {
              if (toolMessage.tool!.subagent) toolMessage.tool!.subagent.status = 'failed'
              throw error
            }
            if (result.usage) {
              subagentUsageTotals = combineUsage(subagentUsageTotals, result.usage)
              // 子代理用量要立即落库：主 Agent 之后可能不再发请求（被取消、或子代理就是最后一步），
              // 否则运行统计与会话累计都会漏掉这部分真实消耗。
              const mergedUsage = totalUsage()
              if (mergedUsage) await options.setStatus('running', { step, usage: mergedUsage }).catch(() => undefined)
            }
            // 子代理超时：它自己已被中止，父 run 继续；界面留一条说明，免得用户以为主流程卡了。
            if (result.status === 'timeout') {
              await options.journal('subagent.timeout', { callId: call.id, depth, steps: result.steps }).catch(() => undefined)
              await options.emitMessage({ id: `system-subagent-timeout-${Date.now()}`, role: 'system', content: translateMain(options.locale, 'localAgent.subagent.timeout'), at: Date.now() }).catch(() => undefined)
            }
            toolMessage.tool!.subagent = {
              callId: call.id,
              goal,
              depth,
              steps: result.steps,
              status: result.status,
              ...(result.usage ? { usage: result.usage } : {}),
              ...(result.transcriptPath ? { transcriptPath: result.transcriptPath } : {}),
            }
            return {
              ok: result.ok,
              ...(result.ok ? {} : { code: result.code ?? 'SUBAGENT_FAILED' }),
              summary: result.ok ? translateMain(options.locale, 'localAgent.subagent.finished', { steps: String(result.steps) }) : translateMain(options.locale, 'localAgent.subagent.failed'),
              detail: result.answer || result.error || '',
              data: {
                ok: result.ok,
                answer: result.answer,
                steps: result.steps,
                status: result.status,
                ...(result.error ? { error: result.error } : {}),
              },
            }
          }

          // 策略在命令发起瞬间读取一次：运行中热更新只影响之后发起的工具调用。
          const policy = options.getCommandPolicy()
          // 视觉能力按“当前生效模型”判定（回退模型可能不支持视觉）。
          if (imageAccess) imageAccess.supportsVision = activeModel.supportsVision === true
          const result =
            call.name === 'run_subagent'
              ? await runSubagentTool()
              : await executeLocalAgentTool(call.name, args, {
                  projectPath: options.projectPath,
                  locale: options.locale,
                  maxFileWriteBytes: options.maxFileWriteBytes,
                  commandPolicy: policy.commandPolicy,
                  commandAllowPatterns: policy.commandAllowPatterns,
                  commandDenyPatterns: policy.commandDenyPatterns,
                  commandProjectRules: policy.commandProjectRules ?? [],
                  exclusions: options.exclusions,
                  signal: options.signal,
                  shellLabel: options.shellLabel,
                  skillsRoot: options.skillsRoot,
                  readableAbsolutePaths: userFiles.filter((file) => file.kind !== 'directory' && !file.relativePath).map((file) => file.path),
                  requestApproval: options.requestApproval,
                  requestFileWrite: options.requestFileWrite,
                  prepareWrite: options.prepareWrite,
                  localAgentStorageDir: options.localAgentStorageDir,
                  askUser: options.askUser,
                  runCommand: options.runCommand,
                  callAppTool: options.callAppTool,
                  ...(imageAccess ? { imageAccess } : {}),
                })
          toolMessage.tool!.status = result.ok ? 'success' : 'failed'
          toolMessage.tool!.summary = result.summary
          toolMessage.tool!.detail = result.detail
          if (call.name === 'update_plan' && result.ok && Array.isArray(result.data?.plan)) {
            latestPlan = result.data.plan as LocalAgentPlanItem[]
            toolMessage.tool!.plan = latestPlan
          }
          const executionMs = typeof result.data?.durationMs === 'number' ? result.data.durationMs : undefined
          toolMessage.tool!.durationMs = executionMs ?? Date.now() - startedAt
          if (result.image) {
            toolMessage.tool!.imagePath = result.image.path
            toolMessage.tool!.imageMimeType = result.image.mimeType
            toolMessage.tool!.imageWidth = result.image.width
            toolMessage.tool!.imageHeight = result.image.height
            toolMessage.tool!.imageLabel = result.image.label
          }
          if (call.name === 'run_command' && options.shellLabel) toolMessage.tool!.shell = options.shellLabel
          if (typeof result.data?.exitCode === 'number' || result.data?.exitCode === null) {
            toolMessage.tool!.exitCode = (result.data?.exitCode as number | null) ?? null
          }
          if (result.change) {
            await options.recordChange({ ...result.change, at: Date.now() })
          }
          await persistMessage(toolMessage)
          await options.journal('tool.result', {
            callId: call.id,
            name: call.name,
            ok: result.ok,
            code: result.code ?? null,
            summary: result.summary,
            durationMs: toolMessage.tool!.durationMs,
            ...(result.image ? { imagePath: result.image.path, imageSha256: result.image.sha256, imageWidth: result.image.width, imageHeight: result.image.height } : {}),
          })
          if (!result.ok) {
            await options
              .recordDiagnostic?.({
                kind: 'tool-failed',
                severity: 'error',
                message: result.summary,
                projectPath: options.projectPath,
                step,
                tool: call.name,
                callId: call.id,
                code: result.code ?? 'UNKNOWN',
                args: diagnosticArgs(call.arguments),
                target: toolMessage.tool?.target,
                durationMs: toolMessage.tool!.durationMs,
                extra: {
                  exitCode: result.data?.exitCode ?? null,
                  timedOut: result.data?.timedOut ?? false,
                  cancelled: result.data?.cancelled ?? false,
                  ...(result.data?.truncated !== undefined ? { truncated: result.data.truncated } : {}),
                },
              })
              .catch(() => undefined)
          }
          // 工具结果只回文本；图片在整轮 tool 结果回填完后，用一条合成 user 消息送进上下文。
          const imageMessage: LlmChatMessage | null = result.image
            ? {
                role: 'user',
                content: `[Image added to the conversation: ${result.image.label} (${result.image.width}×${result.image.height})]`,
                images: [{ path: result.image.path, mimeType: result.image.mimeType, width: result.image.width, height: result.image.height }],
                synthetic: 'read_image',
              }
            : null
          const resultSha256 = typeof result.data?.sha256 === 'string' ? result.data.sha256 : undefined
          return { message: { role: 'tool', tool_call_id: call.id, content: JSON.stringify(result.data ?? { ok: result.ok, summary: result.summary }) }, imageMessage, ...(resultSha256 ? { sha256: resultSha256 } : {}) }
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
          await options
            .recordDiagnostic?.({
              kind: toolError.code === 'REJECTED' ? 'tool-rejected' : error instanceof AgentToolError ? 'tool-failed' : 'tool-exception',
              severity: toolError.code === 'REJECTED' ? 'warn' : 'error',
              message: toolError.message,
              projectPath: options.projectPath,
              step,
              tool: call.name,
              callId: call.id,
              code: toolError.code,
              args: diagnosticArgs(call.arguments),
              target: toolMessage.tool?.target,
              durationMs: toolMessage.tool!.durationMs,
              ...(toolError.data ? { extra: toolError.data } : {}),
              stack: error instanceof AgentToolError ? undefined : error instanceof Error ? error.stack : undefined,
            })
            .catch(() => undefined)
          // 图片额度是 run 树共用的：子代理也不会额外获得额度，所以这里必须告诉用户该怎么做。
          if (toolError.data?.budget === 'image' && !imageBudgetHinted) {
            imageBudgetHinted = true
            await options.journal('image.budget-exhausted', { tool: call.name, callId: call.id, path: toolMessage.tool?.target ?? null }).catch(() => undefined)
            await options.emitMessage({ id: `system-image-budget-${Date.now()}`, role: 'system', content: translateMain(options.locale, 'localAgent.image.budgetExhausted'), at: Date.now() }).catch(() => undefined)
          }
          return { message: { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, code: toolError.code, error: toolError.message, ...(toolError.data ?? {}) }) }, imageMessage: null }
        }
      }

      const parallelPlan = planLocalAgentToolCalls(toolCalls)
      // 多个子 Agent 互相独立：整批并发，各自有独立上下文；写冲突仍按文件 sha 与审批处理。
      const parallelSubagents = toolCalls.length > 1 && toolCalls.every((call) => call.name === 'run_subagent')
      if (parallelPlan || parallelSubagents) {
        // 只读整批并发；写盘按目标文件分组：不同文件并发，同文件编辑在组内按调用顺序叠加。
        const toolMessages = toolCalls.map(buildToolMessage)
        for (const toolMessage of toolMessages) await options.emitMessage(toolMessage)
        const results: Array<ExecutedToolCall | null> = toolCalls.map(() => null)
        if (!parallelPlan || parallelPlan.mode === 'read-only') {
          const settled = await mapWithConcurrency(toolCalls, MAX_PARALLEL_TOOL_CALLS, async (call, index) => {
            if (options.signal.aborted) return null
            return await executeToolCall(call, toolMessages[index])
          })
          for (let index = 0; index < settled.length; index += 1) results[index] = settled[index]
        } else {
          await mapWithConcurrency(parallelPlan.groups, MAX_PARALLEL_TOOL_CALLS, async (group) => {
            let expectedSha = group.baseSha || undefined
            for (const index of group.indexes) {
              if (options.signal.aborted) return
              const result = await executeToolCall(toolCalls[index], toolMessages[index], expectedSha)
              results[index] = result
              if (result.sha256) expectedSha = result.sha256
            }
          })
        }
        if (options.signal.aborted) return 'cancelled'
        const imageMessages: LlmChatMessage[] = []
        for (const result of results) {
          if (!result) continue
          messages.push(result.message)
          if (result.imageMessage) imageMessages.push(result.imageMessage)
        }
        messages.push(...imageMessages)
      } else {
        const imageMessages: LlmChatMessage[] = []
        for (const call of toolCalls) {
          if (options.signal.aborted) return 'cancelled'
          const toolMessage = buildToolMessage(call)
          await options.emitMessage(toolMessage)
          const result = await executeToolCall(call, toolMessage)
          messages.push(result.message)
          if (result.imageMessage) imageMessages.push(result.imageMessage)
        }
        // 必须等当前轮所有 tool 结果都回填，再追加合成图片消息，避免打断 tool_call/tool_result 配对。
        messages.push(...imageMessages)
      }

      // 工具结果已全部回填：这是注入 steering 的协议安全点（下一轮请求前消费）。
      options.setPhase?.('awaiting-interjection')

      // 会话命名兜底：提示词管「主动命名」，这里保证「漏了也能补」。只在会话首轮生效，只催一次，只进模型上下文不刷界面。
      if (canRemindThreadTitle && !titleReminderSettled) {
        if (toolCalls.some((call) => call.name === THREAD_TITLE_TOOL_NAME)) {
          titleReminderSettled = true
        } else {
          titleReminderSettled = true
          const reminder = translateMain(options.locale, 'localAgent.threadTitle.reminder')
          messages.push({ role: 'system', content: reminder })
          await options.journal('thread-title.reminder', { step }).catch(() => undefined)
        }
      }

      // 护栏：撤掉步数上限后，循环没有任何代价出口；这里只做提醒，不自行中断主对话。
      // 「本轮全是重复调用」也不再算有进展：重复跑同一条命令曾把整轮拖到十几分钟，而 run_command 本身被当成 productive 就永远不会触发提醒。
      const allRepeated = toolCalls.every((call) => call.name !== 'update_plan' && (callSignatures.get(toolCallSignature(call.name, call.arguments)) ?? 0) > 1)
      const productive = !allRepeated && toolCalls.some((call) => !isReadOnlyLocalAgentTool(call.name))
      stalledSteps = productive ? 0 : stalledSteps + 1
      // 重复监听从只读工具扩到全部工具（update_plan 的计划快照除外）：重复命令、重复看图同样算原地打转。
      let repeatCount = 0
      let repeatSignature = ''
      for (const call of toolCalls) {
        if (call.name === 'update_plan') continue
        const signature = toolCallSignature(call.name, call.arguments)
        const count = callSignatures.get(signature) ?? 0
        if (count > repeatCount) {
          repeatCount = count
          repeatSignature = signature
        }
      }
      // 轻提示：只在界面留一条说明，不写进模型上下文、不打断运行。
      if (repeatCount >= REPEAT_NUDGE_AT && repeatSignature && !repeatHintedSignatures.has(repeatSignature)) {
        repeatHintedSignatures.add(repeatSignature)
        await options.journal('guardrail.repeat-hint', { step, repeatCount })
        await options.emitMessage({
          id: `system-repeat-hint-${Date.now()}`,
          role: 'system',
          content: translateMain(options.locale, 'localAgent.stall.repeatHint', { times: String(repeatCount) }),
          at: Date.now(),
        })
      }

      // 提醒阶梯按累计无进展步数走：第 15 步轻提醒一次、第 30 步再收紧提醒一次，两档都进模型上下文，之后本轮不再提醒，运行继续。
      const nextNudgeAt = STALL_NUDGE_STEPS[nudgeCount]
      if (nextNudgeAt !== undefined && stalledSteps >= nextNudgeAt) {
        nudgeCount += 1
        await options.journal('guardrail.hit', { step, stalledSteps, nudgeCount })
        const lastNudge = nudgeCount >= STALL_NUDGE_STEPS.length
        // 两档只调语气：第一档提醒「信息够了就收敛」，第二档才要求动手或说清卡点。
        const nudgeBase = translateMain(options.locale, lastNudge ? 'localAgent.stall.nudgeLast' : 'localAgent.stall.nudgeStalled', { steps: String(nextNudgeAt) })
        // 有公开计划时提醒引用未完成项，把模型拉回计划而不是自由发挥。
        const unfinished = currentPlan().filter((item) => item.status !== 'done')
        const nudge =
          unfinished.length > 0
            ? `${nudgeBase}\n${translateMain(options.locale, 'localAgent.stall.nudgePlan', {
                items: unfinished
                  .slice(0, 3)
                  .map((item) => item.content)
                  .join('; '),
              })}`
            : nudgeBase
        messages.push({ role: 'system', content: nudge })
        await options.emitMessage({ id: `system-stall-nudge-${Date.now()}`, role: 'system', content: nudge, at: Date.now() })
      }
    }
  } finally {
    const pendingStream = streamingSlot[0]
    streamingSlot.length = 0
    if (pendingStream && appendPartialAssistantMessage(messages, pendingStream)) {
      // 取消/中断时请求完成路径没走到：先把部分产出并进上下文，再落库给界面回看。
      await options.updateMessage({ ...pendingStream, stream: undefined }).catch(() => undefined)
    }
    if (options.onContext) {
      try {
        await options.onContext(trimMessages(messages, contextBudget.maxChars, fixedPrefix))
      } catch {
        // context persistence is best-effort
      }
    }
  }
}
