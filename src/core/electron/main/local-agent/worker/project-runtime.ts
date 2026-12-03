import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { ApprovalDecision, ApprovalQuestion, ApprovalRequest } from '../../../../shared/approval/types'
import { resolveCommandDecision } from '../../../../shared/localAgent/commandPolicy'
import { canLocalAgentTransition, canSteerLocalAgentRun, isTerminalLocalAgentStatus, type LocalAgentRunPhase } from '../../../../shared/localAgent/runLifecycle'
import type {
  LocalAgentCommandPolicySnapshot,
  LocalAgentContextBreakdown,
  LocalAgentErrorCode,
  LocalAgentInterjectionInput,
  LocalAgentMessage,
  LocalAgentModelConfig,
  LocalAgentRetryConfig,
  LocalAgentRunChange,
  LocalAgentRunEvent,
  LocalAgentRunStatus,
  LocalAgentRunSummary,
  LocalAgentUsageSummary,
} from '../../../../shared/localAgent/types'
import { DEFAULT_LOCAL_AGENT_RETRY_CONFIG, normalizeLocalAgentRetryConfig } from '../../../../shared/localAgent/types'
import { resolveProjectShellTarget } from '../command-runner'
import type { LocalAgentDiagnosticEntry } from '../diagnostics'
import { LlmRequestError } from '../llm-client'
import type { LocalAgentAppToolResult, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest } from '../protocol'
import { runLocalAgentLoop } from '../react-loop'
import { createLocalAgentRunRepository } from '../run-repository'
import { buildLocalAgentSystemPrompt } from '../system-prompt'

const MAX_PROMPT_CHARS = 20_000
/** 这些结果码代表命令没有真正执行（用户拒绝/策略拦截/参数不合法），不计入 commandCount。 */
const NON_EXECUTED_COMMAND_CODES = new Set(['REJECTED', 'COMMAND_BLOCKED', 'INVALID_ARGS'])

type PendingApproval = {
  resolve: (decision: ApprovalDecision) => void
  kind: ApprovalRequest['kind']
  /** 命令审批的重判依据；提问卡没有命令。 */
  command?: string
}

type RunHandle = {
  summary: LocalAgentRunSummary
  changes: LocalAgentRunChange[]
  messages: LocalAgentMessage[]
  abort: AbortController
  approvals: Map<string, PendingApproval>
  /** 本次运行内用户勾选「不再询问」的命令（cwd + command）。 */
  allowlist: Set<string>
  /** 终态是否已应用：同一 run 的终态落库/发事件只发生一次（跨进程去重靠落库状态）。 */
  terminalApplied: boolean
  /** 运行内相位（不落库）：steering 准入用。 */
  phase: LocalAgentRunPhase | null
  /** D1 steering 队列：主进程注入、下一轮模型请求前消费。 */
  interjections: LocalAgentInterjectionInput[]
  /** 运行中的命令策略：可被 policy-update 热替换；每个工具调用发起时读取。 */
  policy: LocalAgentCommandPolicySnapshot
  /** 运行中的重连配置：每个模型请求发起前读取，支持热更新。 */
  retry: LocalAgentRetryConfig
}

function failureErrorCode(error: unknown): LocalAgentErrorCode | undefined {
  if (!(error instanceof LlmRequestError)) return error ? 'unknown' : undefined
  if (error.kind === 'network') return 'network'
  if (error.kind === 'timeout') return 'timeout'
  if (error.kind === 'aborted') return undefined
  if (error.status === 401 || error.status === 403) return 'auth'
  if (error.status === 429) return 'rate-limit'
  if (typeof error.status === 'number' && error.status >= 500) return 'server'
  return 'http'
}

export interface ProjectRuntimeOptions {
  projectId: string
  projectPath: string
  userDataPath: string
  /** 随包 skills 根目录；用于系统提示词技能目录与 read_skill。 */
  skillsRoot: string | null
  emitEvent: (event: LocalAgentRunEvent) => void
  postApproval: (approval: ApprovalRequest) => void
  /** 转发给主进程执行 app 工具（需求/转录/Git 服务在 main）。 */
  callAppTool: (name: string, args: Record<string, unknown>) => Promise<LocalAgentAppToolResult>
  /** 转发给主进程执行已审批命令（shell pool，一次性 runner 兜底）。 */
  runCommand: (request: LocalAgentRunCommandRequest, signal: AbortSignal) => Promise<LocalAgentRunCommandResult>
}

export type ProjectRuntime = ReturnType<typeof createProjectRuntime>

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function buildRunTitle(prompt: string): string {
  const line = prompt
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find(Boolean)
  return (line ?? 'Agent run').slice(0, 80)
}

function normalizePolicySnapshot(input: LocalAgentCommandPolicySnapshot): LocalAgentCommandPolicySnapshot {
  const clean = (list: unknown): string[] =>
    Array.isArray(list)
      ? list
          .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
          .map((item) => item.trim())
          .slice(0, 50)
      : []
  const policy = input.commandPolicy === 'full' || input.commandPolicy === 'disabled' ? input.commandPolicy : input.commandPolicy === 'ask' ? 'ask' : 'auto'
  return { commandPolicy: policy, commandAllowPatterns: clean(input.commandAllowPatterns), commandDenyPatterns: clean(input.commandDenyPatterns) }
}

export function createProjectRuntime(options: ProjectRuntimeOptions) {
  const repository = createLocalAgentRunRepository(() => options.userDataPath)
  const { projectId, projectPath } = options
  /** 预留并行扩展点：按 runId 管理运行句柄；本期调度闸门是 activeRunId 单槽（maxPerProject=1）。 */
  const runs = new Map<string, RunHandle>()
  let activeRunId: string | null = null

  function emit(event: LocalAgentRunEvent): void {
    options.emitEvent(event)
  }

  function releaseSlot(runId: string): void {
    if (activeRunId === runId) activeRunId = null
  }

  async function start(request: LocalAgentWorkerStartRequest): Promise<{ ok: true; runId: string; threadId: string } | { ok: false; error: string }> {
    if (activeRunId) return { ok: false, error: 'This project already has a running Agent.' }
    const prompt = request.prompt.trim()
    if (!prompt && !request.attachments?.length && !request.files?.length) return { ok: false, error: 'Prompt is required.' }
    if (prompt.length > MAX_PROMPT_CHARS) return { ok: false, error: `Prompt is longer than ${MAX_PROMPT_CHARS} characters.` }
    const model: LocalAgentModelConfig = request.model
    if (!model.baseUrl.trim() || !model.model.trim()) return { ok: false, error: 'Model base URL or model name is missing.' }

    const runId = request.runId ?? `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
    if (runs.has(runId)) return { ok: false, error: 'Run id already exists in this worker.' }
    const threadId = request.threadId ?? runId
    // 新布局按会话定位追加日志：worker 进程先登记映射，避免为每个 run 扫描目录。
    repository.rememberRunThread(projectId, runId, threadId)
    const summary: LocalAgentRunSummary = {
      id: runId,
      threadId,
      projectId,
      projectPath,
      title: buildRunTitle(prompt),
      status: 'running',
      modelId: model.id,
      modelName: model.name,
      model: model.model,
      step: 0,
      startedAt: Date.now(),
      endedAt: null,
      error: null,
      changeCount: 0,
      commandCount: 0,
    }
    const run: RunHandle = {
      summary,
      changes: [],
      messages: [],
      abort: new AbortController(),
      approvals: new Map(),
      allowlist: new Set(),
      terminalApplied: false,
      phase: null,
      interjections: [],
      policy: normalizePolicySnapshot(request),
      retry: normalizeLocalAgentRetryConfig(request.retry ?? DEFAULT_LOCAL_AGENT_RETRY_CONFIG),
    }
    // 主进程入队时已建记录（携带标题等）：沿用并升级为 running，避免双份标题规则，也不重置序号。
    const existing = await repository.readRunRecord(projectId, runId)
    if (existing) {
      summary.title = existing.summary.title || summary.title
      summary.startedAt = Date.now()
      summary.queuePosition = existing.summary.queuePosition
      // 主进程派发前写入的 git 快照信息随记录传递，不能在升级为 running 时丢掉。
      summary.checkpointRef = existing.summary.checkpointRef
      summary.baselineHead = existing.summary.baselineHead
      summary.untrackedAtStart = existing.summary.untrackedAtStart
      summary.untrackedTruncated = existing.summary.untrackedTruncated
      summary.checkpointSkipped = existing.summary.checkpointSkipped
      summary.checkpointError = existing.summary.checkpointError
    }
    await repository.saveRunRecord(summary, existing?.changes ?? [])
    await repository.appendJournal(projectId, runId, 'run.started', {
      title: summary.title,
      modelId: model.id,
      model: model.model,
      baseUrl: model.baseUrl,
      protocol: model.protocol,
      temperature: model.temperature,
      contextWindow: model.contextWindow,
      locale: request.locale ?? null,
    })
    runs.set(runId, run)
    activeRunId = runId
    emit({ kind: 'status', projectId, runId, status: 'running', step: 0, changeCount: 0 })

    const userMessage: LocalAgentMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: prompt,
      at: Date.now(),
      ...(request.attachments?.length ? { attachments: request.attachments } : {}),
      ...(request.files?.length ? { files: request.files } : {}),
    }
    run.messages.push(userMessage)
    await repository.saveMessages(projectId, runId, run.messages)
    await repository.appendJournal(projectId, runId, 'user.message', { messageId: userMessage.id, contentLength: prompt.length })
    emit({ kind: 'message', projectId, runId, message: userMessage })

    void execute(run, request, prompt)
    return { ok: true, runId, threadId }
  }

  async function execute(run: RunHandle, request: LocalAgentWorkerStartRequest, prompt: string): Promise<void> {
    const { id: runId } = run.summary
    const journal = async (type: string, data: Record<string, unknown> = {}) => repository.appendJournal(projectId, runId, type, data)
    /** 失败收录：写入线程级 diagnostics.jsonl；任何失败都只吞掉，不影响运行。 */
    const recordDiagnostic = async (entry: LocalAgentDiagnosticEntry): Promise<void> => {
      await repository.appendDiagnostic(projectId, runId, { ...entry, projectPath }).catch(() => undefined)
    }
    const setStatus = async (
      status: LocalAgentRunStatus,
      extra: {
        step?: number
        error?: string | null
        errorCode?: LocalAgentErrorCode
        retryAttempts?: number
        contextTokens?: number
        usage?: LocalAgentUsageSummary
        contextBreakdown?: LocalAgentContextBreakdown
        compressedMessages?: number
        sentMessages?: number
        totalMessages?: number
      } = {},
    ): Promise<void> => {
      const prev = run.summary.status
      // 生命周期闸门：非法转移丢弃并留审计（同态更新放行，step 更新是合法的 running→running）。
      if (!canLocalAgentTransition(prev, status)) {
        await journal('run.bad-transition', { from: prev, to: status }).catch(() => undefined)
        await recordDiagnostic({
          kind: 'bad-transition',
          severity: 'warn',
          message: `${prev} -> ${status}`,
          step: run.summary.step,
          extra: { from: prev, to: status },
        })
        return
      }
      const terminal = isTerminalLocalAgentStatus(status)
      if (terminal && run.terminalApplied) {
        await journal('run.duplicate-terminal', { from: prev, to: status }).catch(() => undefined)
        return
      }
      if (typeof extra.step === 'number') run.summary.step = extra.step
      if (extra.error !== undefined) run.summary.error = extra.error
      if (extra.errorCode !== undefined) run.summary.errorCode = extra.errorCode
      if (typeof extra.retryAttempts === 'number') run.summary.retryAttempts = extra.retryAttempts
      if (typeof extra.contextTokens === 'number') run.summary.contextTokens = extra.contextTokens
      if (extra.usage) run.summary.usage = extra.usage
      if (extra.contextBreakdown) run.summary.contextBreakdown = extra.contextBreakdown
      if (typeof extra.sentMessages === 'number') run.summary.sentMessages = extra.sentMessages
      if (typeof extra.totalMessages === 'number') run.summary.totalMessages = extra.totalMessages
      if (typeof extra.compressedMessages === 'number') run.summary.compressionCount = (run.summary.compressionCount ?? 0) + 1
      run.summary.status = status
      if (terminal) {
        if (!run.summary.endedAt) run.summary.endedAt = Date.now()
        run.summary.pendingApproval = undefined
        run.terminalApplied = true
      }
      // 占槽释放发生在终态落库之后、事件发出之前：主进程收到终态即可调度下一个排队任务。
      await repository.saveRunRecord(run.summary, run.changes)
      if (terminal) releaseSlot(runId)
      emit({
        kind: 'status',
        projectId,
        runId,
        status,
        step: run.summary.step,
        error: run.summary.error,
        errorCode: run.summary.errorCode,
        retryAttempts: run.summary.retryAttempts,
        changeCount: run.summary.changeCount,
        contextTokens: run.summary.contextTokens,
        contextBreakdown: run.summary.contextBreakdown,
        sentMessages: run.summary.sentMessages,
        totalMessages: run.summary.totalMessages,
      })
    }
    /** 消息落库失败不阻断运行：记一条审计日志即可，工具/模型结果照常推送。 */
    const persistMessages = async (target: RunHandle): Promise<void> => {
      const snapshot = target.messages
        .filter((message) => !(message.role === 'assistant' && !message.content.trim() && !message.reasoning?.trim()))
        .map((message) => {
          if (!message.stream) return message
          const { stream: _stream, ...rest } = message
          return rest
        })
      try {
        await repository.saveMessages(projectId, runId, snapshot)
      } catch (error) {
        await journal('run.persist-failed', { file: 'messages.json', message: errorMessage(error).slice(0, 500) }).catch(() => undefined)
        await recordDiagnostic({
          kind: 'persist-failed',
          severity: 'error',
          message: errorMessage(error),
          extra: { file: 'messages.jsonl' },
        })
      }
    }
    const emitMessage = async (message: LocalAgentMessage): Promise<void> => {
      run.messages.push(message)
      await persistMessages(run)
      emit({ kind: 'message', projectId, runId, message })
    }
    const updateMessage = async (message: LocalAgentMessage): Promise<void> => {
      const index = run.messages.findIndex((item) => item.id === message.id)
      if (index >= 0) run.messages[index] = message
      else run.messages.push(message)
      await persistMessages(run)
      emit({ kind: 'message', projectId, runId, message })
    }
    const emitMessagePreview = (message: LocalAgentMessage): void => {
      const index = run.messages.findIndex((item) => item.id === message.id)
      if (index >= 0) run.messages[index] = message
      else run.messages.push(message)
      emit({
        kind: 'message-delta',
        projectId,
        runId,
        messageId: message.id,
        content: message.content,
        ...(message.reasoning ? { reasoning: message.reasoning } : {}),
        ...(message.stream ? { tool: message.stream } : {}),
        at: message.at,
      })
    }
    const recordChange = async (change: LocalAgentRunChange): Promise<void> => {
      await journal('write.applied', {
        seq: change.seq,
        scope: change.scope ?? 'project',
        path: change.path,
        kind: change.kind,
        beforeSha: change.beforeSha,
        afterSha: change.afterSha,
        added: change.added,
        removed: change.removed,
      })
      run.changes.push(change)
      run.summary.changeCount = run.changes.length
      // changes.jsonl 只追加：先落改动记录，再落 summary 的 upsert。
      await repository.appendRunChange(projectId, runId, change)
      await repository.saveRunRecord(run.summary, run.changes)
    }
    /** 写前备份：先分配 seq 并落备份，工具随后才写盘；备份失败则写入不会发生。 */
    const prepareWrite = async (input: { path: string; scope: LocalAgentRunChange['scope']; backupContent: string | null }): Promise<number> => {
      const entry = await journal('write.prepare', { path: input.path, scope: input.scope ?? 'project', hasBackup: input.backupContent !== null })
      if (input.backupContent !== null) await repository.saveBackup(projectId, runId, entry.seq, input.path, input.backupContent)
      return entry.seq
    }
    /** 挂起等待公共审批通道的决定；命令确认与向用户提问共用这一条链路（同一挂起表、同一取消回收）。 */
    const awaitDecision = async (approval: ApprovalRequest): Promise<ApprovalDecision> => {
      await journal('approval.request', {
        approvalId: approval.id,
        kind: approval.kind,
        command: approval.command,
        questions: approval.questions?.length ?? 0,
      })
      run.summary.pendingApproval = approval
      await setStatus('waiting-approval')
      options.postApproval(approval)
      const decision = await new Promise<ApprovalDecision>((resolve) => {
        const onAbort = () => {
          const pending = run.approvals.get(approval.id)
          if (!pending) return
          run.approvals.delete(approval.id)
          pending.resolve({ approved: false, remember: false })
        }
        run.approvals.set(approval.id, {
          kind: approval.kind,
          ...(approval.kind === 'command' ? { command: approval.command } : {}),
          resolve: (value) => {
            run.abort.signal.removeEventListener('abort', onAbort)
            resolve(value)
          },
        })
        if (run.abort.signal.aborted) onAbort()
        else run.abort.signal.addEventListener('abort', onAbort, { once: true })
      })
      await journal('approval.result', { approvalId: approval.id, kind: approval.kind, approved: decision.approved, remember: decision.remember, answers: decision.answers ?? null })
      run.summary.pendingApproval = undefined
      emit({ kind: 'approval-resolved', projectId, runId, approvalId: approval.id, approved: decision.approved })
      await setStatus('running')
      return decision
    }

    const requestApproval = async (input: { command: string; cwd: string; timeoutSec: number; danger?: boolean; shell?: string }): Promise<boolean> => {
      const key = `${input.cwd}\u0000${input.command}`
      if (run.allowlist.has(key)) {
        await journal('approval.auto', { command: input.command, cwd: input.cwd })
        return true
      }
      const decision = await awaitDecision({
        id: randomUUID(),
        source: 'local-agent',
        kind: 'command',
        command: input.command,
        cwd: input.cwd,
        timeoutSec: input.timeoutSec,
        createdAt: Date.now(),
        context: { projectId, runId, threadId: run.summary.threadId },
        danger: input.danger,
        shell: input.shell,
      })
      // 危险级命令不接受「不再询问」：每次都要显式确认。
      if (decision.approved && decision.remember && !input.danger) run.allowlist.add(key)
      return decision.approved
    }

    /** 项目/主目录之外的写入需用户确认；同一路径本次运行内可记住。 */
    const requestFileWrite = async (input: { path: string }): Promise<boolean> => {
      const key = `file\u0000${input.path}`
      if (run.allowlist.has(key)) {
        await journal('approval.auto', { path: input.path, kind: 'file-write' })
        return true
      }
      const decision = await awaitDecision({
        id: randomUUID(),
        source: 'local-agent',
        kind: 'file-write',
        command: input.path,
        cwd: path.dirname(input.path),
        timeoutSec: 0,
        createdAt: Date.now(),
        context: { projectId, runId, threadId: run.summary.threadId },
      })
      if (decision.approved && decision.remember) run.allowlist.add(key)
      return decision.approved
    }

    /** 需求有歧义时把选择权交回用户：按提问顺序返回每题选中的原文，跳过或取消返回 null。 */
    const askUser = async (input: { questions: ApprovalQuestion[] }): Promise<string[][] | null> => {
      const decision = await awaitDecision({
        id: randomUUID(),
        source: 'local-agent',
        kind: 'question',
        command: input.questions.map((item) => item.question).join(' / '),
        cwd: '.',
        timeoutSec: 0,
        createdAt: Date.now(),
        context: { projectId, runId, threadId: run.summary.threadId },
        questions: input.questions,
      })
      return decision.approved ? (decision.answers ?? null) : null
    }

    const callAppTool = (name: string, args: Record<string, unknown>): Promise<LocalAgentAppToolResult> =>
      new Promise<LocalAgentAppToolResult>((resolve, reject) => {
        if (run.abort.signal.aborted) {
          reject(new Error('cancelled'))
          return
        }
        const onAbort = () => reject(new Error('cancelled'))
        run.abort.signal.addEventListener('abort', onAbort, { once: true })
        options
          .callAppTool(name, args)
          .then(resolve, reject)
          .finally(() => run.abort.signal.removeEventListener('abort', onAbort))
      })

    const runCommand = (input: { command: string; cwdAbsolute: string; timeoutSec: number }): Promise<LocalAgentRunCommandResult> =>
      options.runCommand(
        {
          projectId,
          projectPath,
          runId,
          command: input.command,
          cwdAbsolute: input.cwdAbsolute,
          timeoutSec: input.timeoutSec,
          wslDistro: request.wslDistro,
          preferredShell: request.preferredShell,
        },
        run.abort.signal,
      )

    try {
      const shellLabel = resolveProjectShellTarget(projectPath, request.wslDistro).useWsl ? 'bash (WSL)' : 'pwsh'
      const systemPrompt = await buildLocalAgentSystemPrompt(projectPath, request.exclusions, shellLabel, {
        supportsVision: request.model.supportsVision === true,
        browserEnabled: request.browserEnabled === true,
        skillsRoot: options.skillsRoot,
      })
      const outcome = await runLocalAgentLoop({
        projectId,
        runId,
        projectPath,
        locale: request.locale ?? 'en-US',
        model: request.model,
        fallback: request.fallback,
        compression: request.compression,
        maxFileWriteBytes: request.maxFileWriteBytes,
        getCommandPolicy: () => run.policy,
        getRetryConfig: () => run.retry,
        onRetry: (notice) => emit({ kind: 'retry', projectId, runId, ...notice }),
        exclusions: request.exclusions,
        browserEnabled: request.browserEnabled === true,
        skillsRoot: options.skillsRoot,
        systemPrompt,
        userPrompt: prompt,
        userAttachments: request.attachments,
        userFiles: request.files,
        imageTokenEstimate: request.imageTokenEstimate,
        shellLabel,
        priorMessages: request.priorMessages,
        signal: run.abort.signal,
        setPhase: (phase) => {
          run.phase = phase
        },
        drainInterjections: () => run.interjections.splice(0, run.interjections.length),
        emitMessage,
        updateMessage,
        emitMessagePreview,
        setStatus,
        journal: async (type, data) => {
          const payload = data ?? {}
          // 命令计数只统计真正执行的命令：被拒绝/策略拦截/参数不合法的调用没有产生执行。
          if (type === 'tool.result' && payload.name === 'run_command' && !NON_EXECUTED_COMMAND_CODES.has(String(payload.code ?? ''))) {
            run.summary.commandCount = (run.summary.commandCount ?? 0) + 1
            await repository.saveRunRecord(run.summary, run.changes).catch(() => undefined)
          }
          await journal(type, payload)
        },
        recordDiagnostic,
        requestApproval,
        requestFileWrite,
        prepareWrite,
        localAgentStorageDir: path.join(options.userDataPath, 'local-agent'),
        askUser,
        runCommand,
        callAppTool,
        saveImageAttachment: async ({ id, mimeType, dataUrl }) => repository.saveThreadImageAttachment(projectId, run.summary.threadId ?? run.summary.id, { id, mimeType, dataUrl }),
        recordChange,
        onContext: async (messages) => {
          await repository.saveContext(projectId, runId, messages)
        },
      })
      run.phase = 'finalizing'
      const finalStatus: LocalAgentRunStatus = run.abort.signal.aborted ? 'cancelled' : outcome === 'stalled' ? 'stalled' : 'success'
      if (finalStatus === 'stalled') {
        await recordDiagnostic({
          kind: 'run-stalled',
          severity: 'warn',
          message: `stalled at step ${run.summary.step}`,
          step: run.summary.step,
        })
      }
      await journal('run.finished', { status: finalStatus, step: run.summary.step })
      await setStatus(finalStatus)
    } catch (error) {
      run.phase = 'finalizing'
      const cancelled = run.abort.signal.aborted || errorMessage(error) === 'cancelled'
      const status: LocalAgentRunStatus = cancelled ? 'cancelled' : 'failed'
      const message = cancelled ? null : errorMessage(error)
      const errorCode = cancelled ? undefined : failureErrorCode(error)
      const retryAttempts = cancelled ? 0 : error instanceof LlmRequestError ? error.retries : 0
      if (!cancelled) {
        await recordDiagnostic({
          kind: 'run-failed',
          severity: 'error',
          message: message ?? 'Agent run failed.',
          step: run.summary.step,
          code: errorCode ?? 'unknown',
          errorCode,
          retryAttempts,
          stack: error instanceof Error ? error.stack : undefined,
        })
      }
      await journal('run.finished', { status, error: message, step: run.summary.step, ...(errorCode ? { errorCode } : {}), ...(retryAttempts > 0 ? { retryAttempts } : {}) }).catch(() => undefined)
      await setStatus(status, { error: message, ...(errorCode ? { errorCode } : {}), ...(retryAttempts > 0 ? { retryAttempts } : {}) }).catch(() => undefined)
    } finally {
      releaseSlot(runId)
      runs.delete(runId)
    }
  }

  /** D1 steering：只入队，不承诺打断当前流/工具；finalizing 之后拒收，绝不静默丢消息。 */
  function steer(runId: string | undefined, input: LocalAgentInterjectionInput): { accepted: boolean; reason?: 'no-active-run' | 'finalizing' | 'invalid' } {
    const run = runId ? runs.get(runId) : activeRunId ? runs.get(activeRunId) : undefined
    if (!run) return { accepted: false, reason: 'no-active-run' }
    if (!canSteerLocalAgentRun(run.summary.status, run.phase)) return { accepted: false, reason: 'finalizing' }
    const clean = input.text.trim()
    const attachments = Array.isArray(input.attachments) ? input.attachments : []
    const files = Array.isArray(input.files) ? input.files : []
    if (!clean && attachments.length === 0 && files.length === 0) return { accepted: false, reason: 'invalid' }
    if (clean.length > 8_000) return { accepted: false, reason: 'invalid' }
    if (!input.messageId) return { accepted: false, reason: 'invalid' }
    run.interjections.push({ messageId: input.messageId, text: clean, attachments, files })
    void repository.appendJournal(projectId, run.summary.id, 'run.steer', { length: clean.length, images: attachments.length, files: files.length, phase: run.phase }).catch(() => undefined)
    return { accepted: true }
  }

  /** 运行中热更新命令策略：替换策略对象，并按新策略重判挂起的命令审批；已发起的命令不受影响。 */
  function updatePolicy(runId: string | undefined, policy: LocalAgentCommandPolicySnapshot, retry?: LocalAgentRetryConfig): boolean {
    const run = runId ? runs.get(runId) : activeRunId ? runs.get(activeRunId) : undefined
    if (!run) return false
    if (retry) {
      run.retry = normalizeLocalAgentRetryConfig(retry)
      void repository.appendJournal(projectId, run.summary.id, 'run.retry-config', { maxRetries: run.retry.maxRetries, intervalMs: run.retry.intervalMs }).catch(() => undefined)
    }
    const next = normalizePolicySnapshot(policy)
    const previous = run.policy.commandPolicy
    run.policy = next
    const journal = (type: string, data: Record<string, unknown>) => repository.appendJournal(projectId, run.summary.id, type, data).catch(() => undefined)
    void journal('run.policy-update', { from: previous, to: next.commandPolicy })
    // 已经挂起的命令审批按新策略重判：不再需要询问的直接放行，被新规则拦下/禁止执行的直接拒绝；提问卡不动。
    for (const [approvalId, pending] of [...run.approvals]) {
      if (pending.kind !== 'command' || !pending.command) continue
      if (next.commandPolicy === 'disabled') {
        run.approvals.delete(approvalId)
        void journal('approval.policy-recheck', { approvalId, policy: next.commandPolicy, approved: false, reason: 'commands-disabled' })
        pending.resolve({ approved: false, remember: false })
        continue
      }
      const decision = resolveCommandDecision({
        command: pending.command,
        policy: next.commandPolicy,
        allowPatterns: next.commandAllowPatterns,
        denyPatterns: next.commandDenyPatterns,
      })
      if (decision.decision === 'ask') continue
      run.approvals.delete(approvalId)
      const approved = decision.decision === 'auto'
      void journal('approval.policy-recheck', { approvalId, policy: next.commandPolicy, approved, level: decision.level, reason: decision.reason })
      pending.resolve({ approved, remember: false })
    }
    return true
  }

  function cancel(runId?: string): boolean {
    const target = runId ? runs.get(runId) : activeRunId ? runs.get(activeRunId) : undefined
    if (!target) return false
    target.abort.abort()
    for (const [approvalId, pending] of target.approvals) {
      target.approvals.delete(approvalId)
      pending.resolve({ approved: false, remember: false })
    }
    return true
  }

  function resolveApproval(approvalId: string, approved: boolean, remember = false, answers?: string[][]): boolean {
    const run = activeRunId ? runs.get(activeRunId) : undefined
    const pending = run?.approvals.get(approvalId)
    if (!pending || !run) return false
    run.approvals.delete(approvalId)
    pending.resolve({ approved, remember: approved && remember, ...(answers !== undefined ? { answers } : {}) })
    return true
  }

  function isActive(): boolean {
    return activeRunId !== null
  }

  function dispose(): void {
    for (const run of runs.values()) {
      run.abort.abort()
      for (const pending of run.approvals.values()) pending.resolve({ approved: false, remember: false })
      run.approvals.clear()
    }
  }

  return {
    start,
    cancel,
    steer,
    updatePolicy,
    resolveApproval,
    isActive,
    dispose,
  }
}
