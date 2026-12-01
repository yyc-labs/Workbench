import { randomUUID } from 'node:crypto'
import type { LocalAgentApprovalRequest, LocalAgentMessage, LocalAgentModelConfig, LocalAgentRunChange, LocalAgentRunEvent, LocalAgentRunStatus, LocalAgentRunSummary } from '../../../../shared/localAgent/types'
import type { LocalAgentWorkerStartRequest } from '../protocol'
import { runLocalAgentLoop } from '../react-loop'
import { createLocalAgentRunRepository } from '../run-repository'
import { buildLocalAgentSystemPrompt } from '../system-prompt'

const MAX_PROMPT_CHARS = 20_000

type PendingApproval = {
  resolve: (approved: boolean) => void
}

type ActiveRun = {
  summary: LocalAgentRunSummary
  changes: LocalAgentRunChange[]
  messages: LocalAgentMessage[]
  abort: AbortController
  approvals: Map<string, PendingApproval>
}

export interface ProjectRuntimeOptions {
  projectId: string
  projectPath: string
  userDataPath: string
  emitEvent: (event: LocalAgentRunEvent) => void
  postApproval: (approval: LocalAgentApprovalRequest) => void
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
      maxSteps: request.maxSteps,
      startedAt: Date.now(),
      endedAt: null,
      error: null,
      changeCount: 0,
      commandCount: 0,
    }
    const run: ActiveRun = { summary, changes: [], messages: [], abort: new AbortController(), approvals: new Map() }
    await repository.createRun({ summary, changes: [] })
    await repository.appendJournal(projectId, runId, 'run.started', {
      title: summary.title,
      modelId: model.id,
      model: model.model,
      baseUrl: model.baseUrl,
      protocol: model.protocol,
      maxSteps: request.maxSteps,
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
    const setStatus = async (status: LocalAgentRunStatus, extra: { step?: number; error?: string | null; contextTokens?: number } = {}): Promise<void> => {
      run.summary.status = status
      if (typeof extra.step === 'number') run.summary.step = extra.step
      if (extra.error !== undefined) run.summary.error = extra.error
      if (typeof extra.contextTokens === 'number') run.summary.contextTokens = extra.contextTokens
      if (status === 'success' || status === 'failed' || status === 'cancelled') {
        if (!run.summary.endedAt) run.summary.endedAt = Date.now()
        run.summary.pendingApproval = undefined
      }
      await repository.saveRunRecord(run.summary, run.changes)
      emit({ kind: 'status', projectId, runId, status, step: run.summary.step, error: run.summary.error, changeCount: run.summary.changeCount, contextTokens: run.summary.contextTokens })
    }
    const emitMessage = async (message: LocalAgentMessage): Promise<void> => {
      run.messages.push(message)
      await repository.saveMessages(projectId, runId, run.messages)
      emit({ kind: 'message', projectId, runId, message })
    }
    const updateMessage = async (message: LocalAgentMessage): Promise<void> => {
      const index = run.messages.findIndex((item) => item.id === message.id)
      if (index >= 0) run.messages[index] = message
      else run.messages.push(message)
      await repository.saveMessages(projectId, runId, run.messages)
      emit({ kind: 'message', projectId, runId, message })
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
    const requestApproval = async (input: { command: string; cwd: string; timeoutSec: number }): Promise<boolean> => {
      const approval: LocalAgentApprovalRequest = {
        approvalId: randomUUID(),
        runId,
        projectId,
        command: input.command,
        cwd: input.cwd,
        timeoutSec: input.timeoutSec,
        createdAt: Date.now(),
      }
      await journal('approval.request', { approvalId: approval.approvalId, command: approval.command, cwd: approval.cwd, timeoutSec: approval.timeoutSec })
      run.summary.pendingApproval = approval
      await setStatus('waiting-approval')
      options.postApproval(approval)
      const approved = await new Promise<boolean>((resolve) => {
        const onAbort = () => {
          const pending = run.approvals.get(approval.approvalId)
          if (!pending) return
          run.approvals.delete(approval.approvalId)
          pending.resolve(false)
        }
        run.approvals.set(approval.approvalId, {
          resolve: (value) => {
            run.abort.signal.removeEventListener('abort', onAbort)
            resolve(value)
          },
        })
        if (run.abort.signal.aborted) onAbort()
        else run.abort.signal.addEventListener('abort', onAbort, { once: true })
      })
      await journal('approval.result', { approvalId: approval.approvalId, approved })
      run.summary.pendingApproval = undefined
      emit({ kind: 'approval-resolved', projectId, runId, approvalId: approval.approvalId, approved })
      await setStatus('running')
      return approved
    }

    try {
      const systemPrompt = await buildLocalAgentSystemPrompt(projectPath)
      await runLocalAgentLoop({
        projectId,
        runId,
        projectPath,
        model: request.model,
        maxSteps: request.maxSteps,
        maxFileWriteBytes: request.maxFileWriteBytes,
        commandPolicy: request.commandPolicy,
        exclusions: request.exclusions,
        wslDistro: request.wslDistro,
        preferredShell: request.preferredShell,
        systemPrompt,
        userPrompt: prompt,
        priorMessages: request.priorMessages,
        signal: run.abort.signal,
        emitMessage,
        updateMessage,
        setStatus,
        journal: async (type, data) => {
          await journal(type, data ?? {})
        },
        requestApproval,
        recordChange,
        onContext: async (messages) => {
          await repository.saveContext(projectId, runId, messages)
        },
      })
      const finalStatus: LocalAgentRunStatus = run.abort.signal.aborted ? 'cancelled' : 'success'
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
      pending.resolve(false)
    }
    return true
  }

  function resolveApproval(approvalId: string, approved: boolean): boolean {
    const pending = active?.approvals.get(approvalId)
    if (!pending) return false
    active?.approvals.delete(approvalId)
    pending.resolve(approved)
    return true
  }

  function isActive(): boolean {
    return active !== null
  }

  function dispose(): void {
    if (!active) return
    active.abort.abort()
    for (const pending of active.approvals.values()) pending.resolve(false)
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
