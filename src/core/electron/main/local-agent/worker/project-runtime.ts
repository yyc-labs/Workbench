import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { ApprovalDecision, ApprovalQuestion, ApprovalRequest } from '../../../../shared/approval/types'
import { resolveCommandDecision } from '../../../../shared/localAgent/commandPolicy'
import { normalizeCommandRules } from '../../../../shared/localAgent/commandRules'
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
  LocalAgentRuntimeSettings,
  LocalAgentSubagentTranscript,
  LocalAgentUsageSummary,
} from '../../../../shared/localAgent/types'
import { DEFAULT_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD, DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN, DEFAULT_LOCAL_AGENT_MAX_SUBAGENT_DEPTH, DEFAULT_LOCAL_AGENT_RETRY_CONFIG, normalizeLocalAgentRetryConfig } from '../../../../shared/localAgent/types'
import { capabilityGroupKey, capabilityGroupToolSurface, resolveCapabilityGroup } from '../capability-group'
import { resolveProjectShellTarget } from '../command-runner'
import type { LocalAgentDiagnosticEntry } from '../diagnostics'
import { LlmRequestError } from '../llm-client'
import { sha256Text } from '../path-utils'
import type { LocalAgentAppToolResult, LocalAgentAskUserOutcome, LocalAgentImageLimitUpdate, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest } from '../protocol'
import { type LocalAgentSubagentRequest, type LocalAgentSubagentResult, runLocalAgentLoop } from '../react-loop'
import { createLocalAgentRunRepository } from '../run-repository'
import { buildLocalAgentProjectContext, buildLocalAgentSystemPrompt } from '../system-prompt'
import type { OpenAiToolDefinition } from '../tools/specs'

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
  /** 子 Agent 启动时读取的当前设置（浏览器/深度/独立模型），运行中可热更新。 */
  runtimeSettings: LocalAgentRuntimeSettings
  /** read_image 每 run 的注入图片上限；运行中可被设置热更新。 */
  maxImagesPerRun: number
  /** 会话上下文快照保留份数（-1 = 不限）；跟随启动时的设置。 */
  maxContextsPerThread: number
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
  /** 会话数据根（home 下）：repository 落盘与文件工具的可达范围都以它为准。 */
  localAgentDataRoot: string
  /** 随包 skills 根目录；用于系统提示词技能目录与 read_skill。 */
  skillsRoot: string | null
  emitEvent: (event: LocalAgentRunEvent) => void
  postApproval: (approval: ApprovalRequest) => void
  /** 转发给主进程执行 app 工具（需求/转录/Git 服务在 main）；并发运行下按调用方 run 归属。 */
  callAppTool: (name: string, args: Record<string, unknown>, context: { runId: string; threadId: string; browserScopeId?: string; subagent?: boolean }) => Promise<LocalAgentAppToolResult>
  /** 转发给主进程执行已审批命令（shell pool，一次性 runner 兜底）。 */
  runCommand: (request: LocalAgentRunCommandRequest, signal: AbortSignal) => Promise<LocalAgentRunCommandResult>
  /** auto 模式的思考回传被端点拒收：告知主进程把这个模型改成合并并落盘（worker 不写配置）。 */
  notifyReasoningReplayDowngrade: (modelId: string) => void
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
  const snapshot: LocalAgentCommandPolicySnapshot = { commandPolicy: policy, commandAllowPatterns: clean(input.commandAllowPatterns), commandDenyPatterns: clean(input.commandDenyPatterns) }
  // 项目规则是项目级事实，缺省（全局设置热更新）时不带这个字段，由 applyPolicyToRun 沿用旧值。
  if (Array.isArray(input.commandProjectRules)) snapshot.commandProjectRules = normalizeCommandRules(input.commandProjectRules)
  return snapshot
}

export function createProjectRuntime(options: ProjectRuntimeOptions) {
  const repository = createLocalAgentRunRepository(() => options.localAgentDataRoot)
  const { projectId, projectPath } = options
  /** 同一项目可并行多个 run：按 runId 管理句柄，线程内串行由主进程调度保证。 */
  const runs = new Map<string, RunHandle>()

  function emit(event: LocalAgentRunEvent): void {
    options.emitEvent(event)
  }

  async function start(request: LocalAgentWorkerStartRequest): Promise<{ ok: true; runId: string; threadId: string } | { ok: false; error: string }> {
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
      runtimeSettings: request.runtimeSettings ?? {
        browserEnabled: request.browserEnabled === true,
        maxSubagentDepth: DEFAULT_LOCAL_AGENT_MAX_SUBAGENT_DEPTH,
      },
      maxImagesPerRun: request.maxImagesPerRun ?? DEFAULT_LOCAL_AGENT_MAX_IMAGES_PER_RUN,
      maxContextsPerThread: request.maxContextsPerThread ?? DEFAULT_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD,
    }
    // 上下文快照回收份数跟随本次配置；worker 自己也要回收，不能只靠主进程。
    repository.setContextRetention(run.maxContextsPerThread)
    // 主进程入队时已建记录（携带标题等）：沿用并升级为 running，避免双份标题规则，也不重置序号。
    const existing = await repository.readRunRecord(projectId, runId)
    if (existing) {
      summary.title = existing.summary.title || summary.title
      summary.titleLocked = existing.summary.titleLocked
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
    emit({ kind: 'status', projectId, runId, threadId: run.summary.threadId ?? runId, status: 'running', step: 0, changeCount: 0 })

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
    /** auto 降级：先留审计，再交给主进程改写模型配置；两个动作都不阻断运行。 */
    const onReasoningReplayDowngrade = (info: { modelId: string }): void => {
      void journal('model.reasoning-replay-downgrade', { modelId: info.modelId }).catch(() => undefined)
      options.notifyReasoningReplayDowngrade(info.modelId)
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
      // 终态落库在事件发出之前：主进程收到终态即可调度下一个排队任务。
      await repository.saveRunRecord(run.summary, run.changes)
      emit({
        kind: 'status',
        projectId,
        runId,
        threadId: run.summary.threadId ?? runId,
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
        ...(change.entryKind ? { entryKind: change.entryKind } : {}),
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
      await journal('approval.result', { approvalId: approval.id, kind: approval.kind, approved: decision.approved, remember: decision.remember, answers: decision.answers ?? null, supplement: decision.supplement ?? null })
      if (run.summary.pendingApproval?.id === approval.id) run.summary.pendingApproval = undefined
      emit({ kind: 'approval-resolved', projectId, runId, approvalId: approval.id, approved: decision.approved })
      // 并行子 Agent 可能同时挂起多个审批：还有未决项时保持 waiting-approval。
      if (run.approvals.size === 0) await setStatus('running')
      return decision
    }

    /** 审批/提问工具：子 Agent 复用同一通道，只额外标注来源。 */
    const buildDecisionTools = (subagent?: { callId: string; goal: string; depth: number }) => {
      const approvalContext = { projectId, runId, threadId: run.summary.threadId, ...(subagent ? { subagent } : {}) }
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
          context: approvalContext,
          danger: input.danger,
          shell: input.shell,
        })
        // 危险级命令不接受「不再询问」：每次都要显式确认。
        if (decision.approved && decision.remember && !input.danger) run.allowlist.add(key)
        return decision.approved
      }

      /** 越界写入/删除、以及不可备份删除的确认；同一操作+路径本次运行内可记住。 */
      const requestFileWrite = async (input: { path: string; operation?: 'write' | 'delete'; permanent?: boolean }): Promise<boolean> => {
        const operation = input.operation ?? 'write'
        const key = `file\u0000${operation}\u0000${input.path}`
        if (run.allowlist.has(key)) {
          await journal('approval.auto', { path: input.path, kind: 'file-write', operation })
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
          context: { ...approvalContext, fileOperation: operation, ...(input.permanent ? { permanent: true } : {}) },
        })
        if (decision.approved && decision.remember) run.allowlist.add(key)
        return decision.approved
      }

      /** 需求有歧义时把选择权交回用户：按提问顺序返回每题选中的原文，以及单独写的一句补充；跳过或取消返回 null。 */
      const askUser = async (input: { questions: ApprovalQuestion[] }): Promise<LocalAgentAskUserOutcome | null> => {
        const decision = await awaitDecision({
          id: randomUUID(),
          source: 'local-agent',
          kind: 'question',
          command: input.questions.map((item) => item.question).join(' / '),
          cwd: '.',
          timeoutSec: 0,
          createdAt: Date.now(),
          context: approvalContext,
          questions: input.questions,
        })
        if (!decision.approved) return null
        const supplement = decision.supplement?.trim() ?? ''
        return { answers: decision.answers ?? [], supplement: supplement || null }
      }

      return { requestApproval, requestFileWrite, askUser }
    }

    const { requestApproval, requestFileWrite, askUser } = buildDecisionTools()

    /** 主 Agent 用会话级浏览器 scope；子 Agent 传入自己的 scope，避免并行子代理互相导航同一个标签。 */
    const callAppToolFor =
      (scope: { browserScopeId?: string; subagent?: boolean } = {}) =>
      (name: string, args: Record<string, unknown>): Promise<LocalAgentAppToolResult> =>
        new Promise<LocalAgentAppToolResult>((resolve, reject) => {
          if (run.abort.signal.aborted) {
            reject(new Error('cancelled'))
            return
          }
          const onAbort = () => reject(new Error('cancelled'))
          run.abort.signal.addEventListener('abort', onAbort, { once: true })
          options
            .callAppTool(name, args, {
              runId,
              threadId: run.summary.threadId ?? runId,
              ...(scope.browserScopeId ? { browserScopeId: scope.browserScopeId } : {}),
              ...(scope.subagent ? { subagent: true } : {}),
            })
            .then(resolve, reject)
            .finally(() => run.abort.signal.removeEventListener('abort', onAbort))
        })
    const callAppTool = callAppToolFor()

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

    /** 改动/备份分配串行化：并行子 Agent 同时写盘时，seq 必须按落盘顺序分配。 */
    let changeTail: Promise<unknown> = Promise.resolve()
    const withChangeLock = <T>(task: () => Promise<T>): Promise<T> => {
      const next = changeTail.then(task, task)
      changeTail = next.then(
        () => undefined,
        () => undefined,
      )
      return next
    }

    /** 本轮根对话实际生效的 system 前缀：子代理据此判断自己的前缀是复用还是要重新注入。 */
    let parentSystemPrompt = ''
    /** 会话级冻结的项目上下文：父与子 Agent 共用同一份，插在 system 之后保持前缀一致。 */
    let parentProjectContext = ''

    /**
     * 完整子 Agent：复用主循环与全部工具，独立上下文；只把最终报告与进度带回父 run。
     * 工具面/AGENTS/技能按“启动时当前设置”读取，因此不破坏父对话的冻结前缀。
     */
    const runChild = async (input: LocalAgentSubagentRequest): Promise<LocalAgentSubagentResult> => {
      const settings = run.runtimeSettings
      if (input.depth > settings.maxSubagentDepth) {
        return { ok: false, status: 'failed', code: 'SUBAGENT_DEPTH', error: `maximum sub-agent depth (${settings.maxSubagentDepth}) reached`, answer: '', steps: 0 }
      }
      const threadId = run.summary.threadId ?? runId
      const shellLabel = resolveProjectShellTarget(projectPath, request.wslDistro).useWsl ? 'bash (WSL)' : 'pwsh'
      const childModel = settings.subagentModel ?? request.model
      const allowSubagent = input.depth < settings.maxSubagentDepth
      const childGroup = resolveCapabilityGroup({
        shellLabel,
        supportsVision: childModel.supportsVision === true,
        browserEnabled: settings.browserEnabled,
      })
      // ask_user 不从子代理前缀里摘：摘了子代理前缀就必然与父对话不同，缓存全废。改为保留定义与提示词规则，
      // 靠 loop 的 allowAskUser: false 在执行层拒绝（react-loop 返回 REJECTED，模型改走最终报告）。
      const childPromptOptions = {
        supportsVision: childGroup.supportsVision,
        browserEnabled: childGroup.browserEnabled,
        allowSubagent,
        skillsRoot: options.skillsRoot,
      }
      const sharedTools = capabilityGroupToolSurface(childGroup, allowSubagent)
      const sharedSystemPrompt = await buildLocalAgentSystemPrompt(shellLabel, childPromptOptions)
      // 前缀与父对话逐字节一致：缓存还能命中，工具面保持原样，只在执行层拒绝子代理改会话标题。
      // 前缀本来就要重新注入：缓存已经失效，索性把只有主 Agent 才有意义的工具连定义带提示词规则一起摘掉，省掉一次注定被拒的调用。
      const reinjected = sharedSystemPrompt !== parentSystemPrompt
      const childTools = reinjected ? capabilityGroupToolSurface(childGroup, allowSubagent, true, false) : sharedTools
      const childSystemPrompt = reinjected ? await buildLocalAgentSystemPrompt(shellLabel, { ...childPromptOptions, allowMainAgentTools: false }) : sharedSystemPrompt
      const childPrompt = [
        'You are a sub-agent launched by another agent inside this desktop workspace. Complete the goal independently and finish with a concise report for the parent agent; only your final message is returned to it, so include the findings, file paths or URLs it needs.',
        'You may ask the user with ask_user when a real decision changes what you do: the question is shown to them as coming from a sub-agent and the answer comes straight back to you. Do not ask for permission to continue — either ask a real decision or finish with the report.',
        'If a nested sub-agent leaves a question in its report, ask the user yourself or carry it into your report instead of deciding for them.',
        '',
        `Goal:\n${input.goal}`,
        ...(input.context ? ['', `Context:\n${input.context}`] : []),
      ].join('\n')

      const transcript: LocalAgentSubagentTranscript = {
        callId: input.callId,
        goal: input.goal,
        ...(input.context ? { context: input.context } : {}),
        depth: input.depth,
        model: childModel.model,
        startedAt: Date.now(),
        status: 'running',
        messages: [{ id: `subagent-user-${input.callId}`, role: 'user', content: input.goal, at: Date.now() }],
      }
      let transcriptPath: string | undefined
      let transcriptTimer: NodeJS.Timeout | null = null
      let transcriptChain: Promise<void> = Promise.resolve()
      const flushTranscript = (): Promise<void> => {
        if (transcriptTimer) {
          clearTimeout(transcriptTimer)
          transcriptTimer = null
        }
        const snapshot = JSON.parse(JSON.stringify(transcript)) as LocalAgentSubagentTranscript
        transcriptChain = transcriptChain
          .then(async () => {
            transcriptPath = await repository.saveSubagentTranscript(projectId, threadId, runId, snapshot)
          })
          .catch(() => undefined)
        return transcriptChain
      }
      const scheduleTranscript = (): void => {
        if (transcriptTimer) return
        transcriptTimer = setTimeout(() => {
          transcriptTimer = null
          void flushTranscript()
        }, 500)
      }
      let childSteps = 0
      let childUsage: LocalAgentUsageSummary | undefined
      let childAnswer = ''
      const childToolsForApprovals = buildDecisionTools({ callId: input.callId, goal: input.goal, depth: input.depth })
      const upsertTranscriptMessage = (message: LocalAgentMessage): void => {
        const index = transcript.messages.findIndex((item) => item.id === message.id)
        const snapshot = { ...message }
        if (index >= 0) transcript.messages[index] = snapshot
        else transcript.messages.push(snapshot)
        if (message.role === 'assistant' && message.content.trim()) childAnswer = message.content
        scheduleTranscript()
        input.onProgress({ step: childSteps, ...(message.tool?.name ? { toolName: message.tool.name } : {}), ...(message.tool?.status ? { toolStatus: message.tool.status } : {}) })
      }
      const childSetStatus: typeof setStatus = async (_status, extra = {}) => {
        if (extra.usage) childUsage = extra.usage
        if (typeof extra.step === 'number') childSteps = extra.step
        input.onProgress({ step: childSteps })
      }

      run.summary.subagentCount = (run.summary.subagentCount ?? 0) + 1
      void repository.saveRunRecord(run.summary, run.changes).catch(() => undefined)
      void repository.appendJournal(projectId, runId, 'subagent.start', { callId: input.callId, depth: input.depth, goal: input.goal.slice(0, 200), model: childModel.model }).catch(() => undefined)

      let status: LocalAgentSubagentResult['status'] = 'failed'
      let errorText: string | undefined
      try {
        const outcome = await runLocalAgentLoop({
          projectId,
          runId,
          projectPath,
          locale: request.locale ?? 'en-US',
          model: childModel,
          ...(childModel.id === request.model.id && request.fallback ? { fallback: request.fallback } : {}),
          compression: request.compression,
          maxFileWriteBytes: request.maxFileWriteBytes,
          getCommandPolicy: () => run.policy,
          getRetryConfig: () => run.retry,
          onRetry: (notice) => emit({ kind: 'retry', projectId, runId, ...notice }),
          onReasoningReplayDowngrade,
          exclusions: request.exclusions,
          tools: childTools.definitions,
          maxSubagentDepth: settings.maxSubagentDepth,
          subagentDepth: input.depth,
          runSubagent: (nested) => runChild(nested),
          skillsRoot: options.skillsRoot,
          systemPrompt: childSystemPrompt,
          projectContext: parentProjectContext,
          userPrompt: childPrompt,
          imageTokenEstimate: request.imageTokenEstimate,
          getMaxImagesPerRun: () => run.maxImagesPerRun,
          shellLabel,
          signal: run.abort.signal,
          emitMessage: async (message) => {
            upsertTranscriptMessage(message)
          },
          updateMessage: async (message) => {
            upsertTranscriptMessage(message)
          },
          emitMessagePreview: () => undefined,
          setStatus: childSetStatus,
          journal: async (type, data) => {
            await repository.appendJournal(projectId, runId, `subagent.${type}`, { ...(data ?? {}), subagentCallId: input.callId, depth: input.depth }).catch(() => undefined)
          },
          recordDiagnostic: async (entry) => {
            await repository.appendDiagnostic(projectId, runId, { ...entry, extra: { ...(entry.extra ?? {}), subagentCallId: input.callId, depth: input.depth } }).catch(() => undefined)
          },
          requestApproval: childToolsForApprovals.requestApproval,
          requestFileWrite: childToolsForApprovals.requestFileWrite,
          prepareWrite: (value) => withChangeLock(() => prepareWrite(value)),
          localAgentStorageDir: options.localAgentDataRoot,
          askUser: childToolsForApprovals.askUser,
          runCommand,
          callAppTool: callAppToolFor({ browserScopeId: `${threadId}::sub::${input.callId}`, subagent: true }),
          saveImageAttachment: async ({ id, mimeType, dataUrl }) => repository.saveThreadImageAttachment(projectId, threadId, { id, mimeType, dataUrl }),
          recordChange: async (change) => withChangeLock(() => recordChange({ ...change, subagent: { callId: input.callId, goal: input.goal, depth: input.depth } })),
        })
        const aborted = run.abort.signal.aborted
        status = aborted ? 'cancelled' : outcome === 'stalled' ? 'stalled' : 'success'
        if (aborted) errorText = 'cancelled'
      } catch (error) {
        status = run.abort.signal.aborted || errorMessage(error) === 'cancelled' ? 'cancelled' : 'failed'
        errorText = status === 'cancelled' ? 'cancelled' : errorMessage(error)
      }
      transcript.status = status
      transcript.endedAt = Date.now()
      await flushTranscript()
      void repository.appendJournal(projectId, runId, 'subagent.finish', { callId: input.callId, depth: input.depth, status, steps: childSteps, answerLength: childAnswer.length, usage: childUsage ?? null }).catch(() => undefined)
      return {
        ok: status === 'success',
        status,
        answer: childAnswer,
        ...(errorText ? { error: errorText } : {}),
        steps: childSteps,
        ...(childUsage ? { usage: childUsage } : {}),
        ...(transcriptPath ? { transcriptPath } : {}),
      }
    }

    const recordAgentsMdDelivery = (): void => {
      const delivered = request.agentsMdDelivered
      if (!delivered) return
      if (!run.messages.some((message) => message.role === 'assistant' || message.role === 'tool')) return
      run.summary.agentsMdDeliveredHash = delivered.hash
      if (delivered.content !== undefined) run.summary.agentsMdDeliveredContent = delivered.content
    }

    try {
      const shellLabel = resolveProjectShellTarget(projectPath, request.wslDistro).useWsl ? 'bash (WSL)' : 'pwsh'
      const maxSubagentDepth = run.runtimeSettings.maxSubagentDepth
      const allowSubagent = maxSubagentDepth > 0
      const group = resolveCapabilityGroup({
        shellLabel,
        supportsVision: request.model.supportsVision === true,
        browserEnabled: request.browserEnabled === true,
      })
      const plan = request.systemPromptPlan
      let systemPrompt = ''
      let tools: readonly OpenAiToolDefinition[] = []
      let reused = false
      if (plan?.mode === 'reuse' && plan.systemPrompt && plan.toolsJson) {
        try {
          const frozenTools = JSON.parse(plan.toolsJson) as unknown
          if (Array.isArray(frozenTools)) {
            systemPrompt = plan.systemPrompt
            parentProjectContext = plan.projectContext ?? ''
            tools = frozenTools as readonly OpenAiToolDefinition[]
            reused = true
          }
        } catch {
          // 冻结的工具定义损坏：按新会话重新冻结一次，避免整轮无法运行。
        }
      }
      if (!reused) {
        // 会话创建（或旧快照升级）：用当前设置构建完整前缀并锁定，之后不再随设置变化。
        // 只有 rebuild 计划才携带线程初始 AGENTS；复用快照损坏时退回读盘规则，已有初始快照不会被覆盖。
        const rebuildAgentsMd = plan?.mode === 'rebuild' ? (plan.agentsMdContent ?? null) : undefined
        systemPrompt = await buildLocalAgentSystemPrompt(shellLabel, {
          supportsVision: group.supportsVision,
          browserEnabled: group.browserEnabled,
          allowSubagent,
          skillsRoot: options.skillsRoot,
        })
        const toolSurface = capabilityGroupToolSurface(group, allowSubagent)
        tools = toolSurface.definitions
        parentProjectContext = await buildLocalAgentProjectContext(projectPath, rebuildAgentsMd)
        if (plan) {
          const initial = rebuildAgentsMd ?? ''
          await repository
            .savePromptLock(projectId, run.summary.threadId ?? runId, {
              initialContent: initial,
              initialHash: sha256Text(initial),
              locked: {
                groupKey: capabilityGroupKey(group),
                systemPrompt,
                toolsJson: toolSurface.json,
                toolsHash: toolSurface.hash,
                projectContext: parentProjectContext,
                shellLabel,
                supportsVision: group.supportsVision,
                browserEnabled: group.browserEnabled,
                allowSubagent,
                createdAt: Date.now(),
              },
            })
            .catch(() => undefined)
        }
      }
      parentSystemPrompt = systemPrompt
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
        onReasoningReplayDowngrade,
        exclusions: request.exclusions,
        tools,
        maxSubagentDepth,
        subagentDepth: 0,
        runSubagent: runChild,
        skillsRoot: options.skillsRoot,
        systemPrompt,
        projectContext: parentProjectContext,
        userPrompt: prompt,
        revertNotice: request.revertNotice,
        userAttachments: request.attachments,
        userFiles: request.files,
        imageTokenEstimate: request.imageTokenEstimate,
        getMaxImagesPerRun: () => run.maxImagesPerRun,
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
        localAgentStorageDir: options.localAgentDataRoot,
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
      recordAgentsMdDelivery()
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
      recordAgentsMdDelivery()
      await setStatus(status, { error: message, ...(errorCode ? { errorCode } : {}), ...(retryAttempts > 0 ? { retryAttempts } : {}) }).catch(() => undefined)
    } finally {
      runs.delete(runId)
    }
  }

  /** D1 steering：只入队，不承诺打断当前流/工具；finalizing 之后拒收，绝不静默丢消息。 */
  function steer(runId: string | undefined, input: LocalAgentInterjectionInput): { accepted: boolean; reason?: 'no-active-run' | 'finalizing' | 'invalid' } {
    const run = runId ? runs.get(runId) : undefined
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
  function updatePolicy(runId: string | undefined, policy: LocalAgentCommandPolicySnapshot, retry?: LocalAgentRetryConfig, runtimeSettings?: LocalAgentRuntimeSettings, images?: LocalAgentImageLimitUpdate): boolean {
    const targets = runId ? [runs.get(runId)] : [...runs.values()]
    const active = targets.filter((run): run is RunHandle => Boolean(run))
    if (active.length === 0) return false
    for (const run of active) {
      if (runtimeSettings) run.runtimeSettings = runtimeSettings
      if (images && Number.isFinite(images.maxPerRun)) {
        run.maxImagesPerRun = Math.max(1, Math.trunc(images.maxPerRun))
        void repository.appendJournal(projectId, run.summary.id, 'run.image-limit', { maxImagesPerRun: run.maxImagesPerRun }).catch(() => undefined)
      }
      applyPolicyToRun(run, policy, retry)
    }
    return true
  }

  function applyPolicyToRun(run: RunHandle, policy: LocalAgentCommandPolicySnapshot, retry?: LocalAgentRetryConfig): void {
    if (retry) {
      run.retry = normalizeLocalAgentRetryConfig(retry)
      void repository.appendJournal(projectId, run.summary.id, 'run.retry-config', { maxRetries: run.retry.maxRetries, intervalMs: run.retry.intervalMs }).catch(() => undefined)
    }
    const next = normalizePolicySnapshot(policy)
    // 全局设置热更新不会携带项目规则：沿用 run 当前规则，避免改一次设置就把本项目免问规则抹掉。
    if (!next.commandProjectRules) next.commandProjectRules = run.policy.commandProjectRules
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
        projectRules: next.commandProjectRules,
      })
      if (decision.decision === 'ask') continue
      run.approvals.delete(approvalId)
      const approved = decision.decision === 'auto'
      void journal('approval.policy-recheck', { approvalId, policy: next.commandPolicy, approved, level: decision.level, reason: decision.reason })
      pending.resolve({ approved, remember: false })
    }
  }

  function cancel(runId: string | undefined): boolean {
    const target = runId ? runs.get(runId) : undefined
    if (!target) return false
    target.abort.abort()
    for (const [approvalId, pending] of target.approvals) {
      target.approvals.delete(approvalId)
      pending.resolve({ approved: false, remember: false })
    }
    return true
  }

  function resolveApproval(approvalId: string, approved: boolean, remember = false, answers?: string[][], supplement?: string): boolean {
    for (const run of runs.values()) {
      const pending = run.approvals.get(approvalId)
      if (!pending) continue
      run.approvals.delete(approvalId)
      pending.resolve({ approved, remember: approved && remember, ...(answers !== undefined ? { answers } : {}), ...(supplement ? { supplement } : {}) })
      return true
    }
    return false
  }

  function isActive(): boolean {
    return runs.size > 0
  }

  /** 主进程重命名同步：先改内存摘要再落盘，避免运行中的下一次 saveRunRecord 用旧标题覆盖。只有用户命名（locked）才上锁，AI 命名保持可被覆盖。 */
  function rename(runId: string, title: string, locked: boolean): void {
    const run = runs.get(runId)
    if (!run) return
    run.summary.title = title
    if (locked) run.summary.titleLocked = true
    void Promise.resolve(repository.saveRunRecord(run.summary, run.changes)).catch(() => undefined)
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
    rename,
    steer,
    updatePolicy,
    resolveApproval,
    isActive,
    dispose,
  }
}
