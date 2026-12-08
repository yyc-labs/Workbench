import { randomUUID } from 'node:crypto'
import type { LocalAgentAppToolResult, LocalAgentMainToWorker, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerToMain } from '../protocol'
import { createProjectRuntime, type ProjectRuntime } from './project-runtime'

type ParentPortLike = {
  postMessage: (message: unknown) => void
  on: (event: 'message', listener: (messageEvent: { data?: unknown }) => void) => void
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort
if (!parentPort) {
  process.exit(1)
}

let runtime: ProjectRuntime | null = null
const pendingAppToolCalls = new Map<string, { resolve: (result: LocalAgentAppToolResult) => void; cleanup: () => void }>()
const pendingCommandCalls = new Map<string, (result: LocalAgentRunCommandResult) => void>()

function post(message: LocalAgentWorkerToMain): void {
  parentPort?.postMessage(message)
}

/** app 工具在主进程执行：发请求并等待结果；取消时立即回 CANCELLED 并通知主进程停止执行。 */
function callAppTool(name: string, args: Record<string, unknown>, context: { runId: string; threadId: string; browserScopeId?: string; subagent?: boolean }, signal?: AbortSignal): Promise<LocalAgentAppToolResult> {
  return new Promise<LocalAgentAppToolResult>((resolve) => {
    const callId = randomUUID()
    const cancelledResult = (): LocalAgentAppToolResult => ({ ok: false, summary: 'App tool call was cancelled.', error: 'cancelled', code: 'CANCELLED' })
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
      pendingAppToolCalls.delete(callId)
    }
    const onAbort = (): void => {
      if (!pendingAppToolCalls.has(callId)) return
      cleanup()
      post({ type: 'app-tool-cancel', callId })
      resolve(cancelledResult())
    }
    if (signal?.aborted) {
      post({ type: 'app-tool-cancel', callId })
      resolve(cancelledResult())
      return
    }
    pendingAppToolCalls.set(callId, { resolve, cleanup })
    signal?.addEventListener('abort', onAbort, { once: true })
    post({ type: 'app-tool-call', callId, runId: context.runId, threadId: context.threadId, ...(context.browserScopeId ? { browserScopeId: context.browserScopeId } : {}), ...(context.subagent ? { subagent: true } : {}), name, args })
  })
}

function settleAppToolCall(callId: string, result: LocalAgentAppToolResult): void {
  const pending = pendingAppToolCalls.get(callId)
  if (!pending) return
  pending.cleanup()
  pending.resolve(result)
}

function rejectPendingAppToolCalls(): void {
  for (const [callId, pending] of pendingAppToolCalls) {
    pending.resolve({ ok: false, summary: 'App tool call was cancelled.', error: 'cancelled', code: 'CANCELLED' })
    pending.cleanup()
    pendingAppToolCalls.delete(callId)
  }
}

function cancelledCommandResult(): LocalAgentRunCommandResult {
  return { exitCode: null, stdout: '', stderr: '', truncated: false, timedOut: false, cancelled: true, durationMs: 0 }
}

/** Approved run_command: executed by the main-process shell pool. */
function runCommand(request: LocalAgentRunCommandRequest, signal: AbortSignal): Promise<LocalAgentRunCommandResult> {
  const callId = randomUUID()
  return new Promise<LocalAgentRunCommandResult>((resolve) => {
    const settle = (result: LocalAgentRunCommandResult) => {
      pendingCommandCalls.delete(callId)
      signal.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const onAbort = () => post({ type: 'run-command-cancel', callId })
    pendingCommandCalls.set(callId, settle)
    if (signal.aborted) {
      onAbort()
      settle(cancelledCommandResult())
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    post({ type: 'run-command', callId, request })
  })
}

function rejectPendingCommandCalls(): void {
  for (const [callId, settle] of pendingCommandCalls) {
    pendingCommandCalls.delete(callId)
    settle(cancelledCommandResult())
  }
}

function fatal(error: unknown): void {
  post({ type: 'fatal', error: error instanceof Error ? (error.stack ?? error.message) : String(error) })
}

process.on('uncaughtException', (error) => {
  fatal(error)
  process.exit(1)
})
process.on('unhandledRejection', (error) => {
  fatal(error)
  process.exit(1)
})

async function handle(message: LocalAgentMainToWorker): Promise<void> {
  switch (message.type) {
    case 'init': {
      runtime?.dispose()
      const init = message.init
      runtime = createProjectRuntime({
        projectId: init.projectId,
        projectPath: init.projectPath,
        userDataPath: init.userDataPath,
        localAgentDataRoot: init.localAgentDataRoot,
        skillsRoot: init.skillsRoot,
        emitEvent: (event) => post({ type: 'event', event }),
        postApproval: (approval) => post({ type: 'approval-request', approval }),
        // auto 模式降级结果要落盘到模型配置：worker 不写配置，交给主进程。
        notifyReasoningReplayDowngrade: (modelId) => post({ type: 'reasoning-replay-downgrade', modelId }),
        callAppTool,
        runCommand,
      })
      post({ type: 'ready' })
      return
    }
    case 'start': {
      if (!runtime) {
        post({ type: 'start-result', ok: false, error: 'Agent worker is not initialized.' })
        return
      }
      try {
        const result = await runtime.start(message.request)
        if (result.ok) post({ type: 'start-result', ok: true, runId: result.runId, threadId: result.threadId })
        else post({ type: 'start-result', ok: false, error: result.error })
      } catch (error) {
        post({ type: 'start-result', ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    case 'cancel': {
      runtime?.cancel(message.runId)
      return
    }
    case 'steer': {
      const result = runtime?.steer(message.runId, { messageId: message.messageId, text: message.text, attachments: message.attachments, files: message.files, ...(message.contextNotes?.length ? { contextNotes: message.contextNotes } : {}) }) ?? { accepted: false as const, reason: 'no-active-run' as const }
      post({ type: 'steer-result', requestId: message.requestId, accepted: result.accepted, ...(result.reason ? { reason: result.reason } : {}) })
      return
    }
    case 'policy-update': {
      runtime?.updatePolicy(message.runId, message.policy, message.retry, message.runtime, message.images)
      return
    }
    case 'approval-response': {
      runtime?.resolveApproval(message.approvalId, message.approved, message.remember, message.answers, message.supplement)
      return
    }
    case 'rename': {
      runtime?.rename(message.runId, message.title, message.locked)
      return
    }
    case 'app-tool-result': {
      settleAppToolCall(message.callId, message.result)
      return
    }
    case 'run-command-result': {
      pendingCommandCalls.get(message.callId)?.(message.result)
      return
    }
    case 'shutdown': {
      runtime?.dispose()
      rejectPendingAppToolCalls()
      rejectPendingCommandCalls()
      runtime = null
      process.exit(0)
    }
  }
}

parentPort.on('message', (messageEvent) => {
  const message = (messageEvent && typeof messageEvent === 'object' && 'data' in messageEvent ? messageEvent.data : messageEvent) as LocalAgentMainToWorker
  if (!message || typeof message !== 'object' || !('type' in message)) return
  handle(message).catch((error) => fatal(error))
})
