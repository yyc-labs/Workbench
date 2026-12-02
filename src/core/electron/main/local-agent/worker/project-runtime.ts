import { randomUUID } from 'node:crypto'
import type { ApprovalDecision, ApprovalQuestion, ApprovalRequest } from '../../../../shared/approval/types'
import type { LocalAgentContextBreakdown, LocalAgentMessage, LocalAgentModelConfig, LocalAgentRunChange, LocalAgentRunEvent, LocalAgentRunStatus, LocalAgentRunSummary, LocalAgentUsageSummary } from '../../../../shared/localAgent/types'
import type { LocalAgentAppToolResult, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest } from '../protocol'
import { runLocalAgentLoop } from '../react-loop'
import { createLocalAgentRunRepository } from '../run-repository'
import { buildLocalAgentSystemPrompt } from '../system-prompt'

const MAX_PROMPT_CHARS = 20_000

type PendingApproval = {
  resolve: (decision: ApprovalDecision) => void
}

type ActiveRun = {
  summary: LocalAgentRunSummary
  changes: LocalAgentRunChange[]
  messages: LocalAgentMessage[]
  abort: AbortController
  approvals: Map<string, PendingApproval>
  /** 本次运行内用户勾选「不再询问」的命令（cwd + command）。 */
  allowlist: Set<string>
}

export interface ProjectRuntimeOptions {
  projectId: string
  projectPath: string
  userDataPath: string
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

export function createProjectRuntime(options: ProjectRuntimeOptions) {
  const repository = createLocalAgentRunRepository(() => options.userDataPath)
  const { projectId, projectPath } = options
  let active: ActiveRun | null = null

  function emit(event: LocalAgentRunEvent): void {
    options.emitEvent(event)
  }

  async function start(request: LocalAgentWorkerStartRequest): Promise<{ ok: true; runId: string; threadId: string } | { ok: false; error: string }> {
    if (active) return { ok: false, error: 'This project already has a running Agent.' }
    const prompt = request.prompt.trim()
    if (!prompt) return { ok: false, error: 'Prompt is required.' }
    if (prompt.length > MAX_PROMPT_CHARS) return { ok: false, error: `Prompt is longer than ${MAX_PROMPT_CHARS} characters.` }
    const model: LocalAgentModelConfig = request.model
    if (model.protocol !== 'openai_chat') return { ok: false, error: 'Only openai_chat models are supported right now.' }
    if (!model.baseUrl.trim() || !model.model.trim()) return { ok: false, error: 'Model base URL or model name is missing.' }

    const runId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
    const threadId = request.threadId ?? runId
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
    const run: ActiveRun = { summary, changes: [], messages: [], abort: new AbortController(), approvals: new Map(), allowlist: new Set() }
    await repository.createRun({ summary, changes: [] })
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
    active = run
    emit({ kind: 'status', projectId, runId, status: 'running', step: 0, changeCount: 0 })

    const userMessage: LocalAgentMessage = { id: `user-${Date.now()}`, role: 'user', content: prompt, at: Date.now() }
    run.messages.push(userMessage)
    await repository.saveMessages(projectId, runId, run.messages)
    await repository.appendJournal(projectId, runId, 'user.message', { messageId: userMessage.id, contentLength: prompt.length })
    emit({ kind: 'message', projectId, runId, message: userMessage })

    void execute(run, request, prompt)
    return { ok: true, runId, threadId }
  }

  async function execute(run: ActiveRun, request: LocalAgentWorkerStartRequest, prompt: string): Promise<void> {
    const { id: runId } = run.summary
    const journal = async (type: string, data: Record<string, unknown> = {}) => repository.appendJournal(projectId, runId, type, data)
    const setStatus = async (
      status: LocalAgentRunStatus,
      extra: {
        step?: number
        error?: string | null
        contextTokens?: number
        usage?: LocalAgentUsageSummary
        contextBreakdown?: LocalAgentContextBreakdown
        compressedMessages?: number
        sentMessages?: number
        totalMessages?: number
      } = {},
    ): Promise<void> => {
      run.summary.status = status
      if (typeof extra.step === 'number') run.summary.step = extra.step
      if (extra.error !== undefined) run.summary.error = extra.error
      if (typeof extra.contextTokens === 'number') run.summary.contextTokens = extra.contextTokens
      if (extra.usage) run.summary.usage = extra.usage
      if (extra.contextBreakdown) run.summary.contextBreakdown = extra.contextBreakdown
      if (typeof extra.sentMessages === 'number') run.summary.sentMessages = extra.sentMessages
      if (typeof extra.totalMessages === 'number') run.summary.totalMessages = extra.totalMessages
      if (typeof extra.compressedMessages === 'number') run.summary.compressionCount = (run.summary.compressionCount ?? 0) + 1
      if (status === 'success' || status === 'failed' || status === 'cancelled' || status === 'stalled') {
        if (!run.summary.endedAt) run.summary.endedAt = Date.now()
        run.summary.pendingApproval = undefined
      }
      await repository.saveRunRecord(run.summary, run.changes)
      emit({
        kind: 'status',
        projectId,
        runId,
        status,
        step: run.summary.step,
        error: run.summary.error,
        changeCount: run.summary.changeCount,
        contextTokens: run.summary.contextTokens,
        contextBreakdown: run.summary.contextBreakdown,
        sentMessages: run.summary.sentMessages,
        totalMessages: run.summary.totalMessages,
      })
    }
    /** 消息落库失败不阻断运行：记一条审计日志即可，工具/模型结果照常推送。 */
    const persistMessages = async (target: ActiveRun): Promise<void> => {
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
    const recordChange = async (change: Omit<LocalAgentRunChange, 'seq'>, backupContent: string | null): Promise<void> => {
      const entry = await journal('write.applied', {
        path: change.path,
        kind: change.kind,
        beforeSha: change.beforeSha,
        afterSha: change.afterSha,
        added: change.added,
        removed: change.removed,
      })
      if (backupContent !== null) await repository.saveBackup(projectId, runId, entry.seq, change.path, backupContent)
      run.changes.push({ ...change, seq: entry.seq })
      run.summary.changeCount = run.changes.length
      await repository.saveRunRecord(run.summary, run.changes)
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

    const requestApproval = async (input: { command: string; cwd: string; timeoutSec: number }): Promise<boolean> => {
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
      const systemPrompt = await buildLocalAgentSystemPrompt(projectPath)
      const outcome = await runLocalAgentLoop({
        projectId,
        runId,
        projectPath,
        locale: request.locale ?? 'en-US',
        model: request.model,
        compression: request.compression,
        maxFileWriteBytes: request.maxFileWriteBytes,
        commandPolicy: request.commandPolicy,
        exclusions: request.exclusions,
        systemPrompt,
        userPrompt: prompt,
        priorMessages: request.priorMessages,
        signal: run.abort.signal,
        emitMessage,
        updateMessage,
        emitMessagePreview,
        setStatus,
        journal: async (type, data) => {
          await journal(type, data ?? {})
        },
        requestApproval,
        askUser,
        runCommand,
        callAppTool,
        recordChange,
        onContext: async (messages) => {
          await repository.saveContext(projectId, runId, messages)
        },
      })
      const finalStatus: LocalAgentRunStatus = run.abort.signal.aborted ? 'cancelled' : outcome === 'stalled' ? 'stalled' : 'success'
      await journal('run.finished', { status: finalStatus, step: run.summary.step })
      await setStatus(finalStatus)
    } catch (error) {
      const cancelled = run.abort.signal.aborted || errorMessage(error) === 'cancelled'
      const status: LocalAgentRunStatus = cancelled ? 'cancelled' : 'failed'
      const message = cancelled ? null : errorMessage(error)
      await journal('run.finished', { status, error: message, step: run.summary.step }).catch(() => undefined)
      await setStatus(status, { error: message }).catch(() => undefined)
    } finally {
      if (active === run) active = null
    }
  }

  function cancel(): boolean {
    if (!active) return false
    active.abort.abort()
    for (const [approvalId, pending] of active.approvals) {
      active.approvals.delete(approvalId)
      pending.resolve({ approved: false, remember: false })
    }
    return true
  }

  function resolveApproval(approvalId: string, approved: boolean, remember = false, answers?: string[][]): boolean {
    const pending = active?.approvals.get(approvalId)
    if (!pending) return false
    active?.approvals.delete(approvalId)
    pending.resolve({ approved, remember: approved && remember, ...(answers !== undefined ? { answers } : {}) })
    return true
  }

  function isActive(): boolean {
    return active !== null
  }

  function dispose(): void {
    if (!active) return
    active.abort.abort()
    for (const pending of active.approvals.values()) pending.resolve({ approved: false, remember: false })
    active.approvals.clear()
  }

  return {
    start,
    cancel,
    resolveApproval,
    isActive,
    dispose,
  }
}
