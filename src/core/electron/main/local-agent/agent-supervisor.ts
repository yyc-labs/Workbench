import { type UtilityProcess, utilityProcess } from 'electron'
import type { ApprovalRequest } from '../../../shared/approval/types'
import type { LocalAgentRunEvent, LocalAgentStartRunResult } from '../../../shared/localAgent/types'
import type { ApprovalService } from '../approval/approval-service'
import type { LocalAgentAppToolExecutor, LocalAgentMainToWorker, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest, LocalAgentWorkerToMain } from './protocol'

const READY_TIMEOUT_MS = 15_000
const START_TIMEOUT_MS = 20_000
const IDLE_TTL_MS = 10 * 60 * 1000

type PendingStart = {
  resolve: (result: LocalAgentStartRunResult) => void
  timer: NodeJS.Timeout
}

type WorkerHandle = {
  projectId: string
  projectPath: string
  child: UtilityProcess
  ready: Promise<void>
  resolveReady: () => void
  rejectReady: (error: Error) => void
  readySettled: boolean
  readyTimer: NodeJS.Timeout | null
  activeRunId: string | null
  lastFinalRunId: string | null
  pendingStart: PendingStart | null
  approvals: Map<string, ApprovalRequest>
  idleTimer: NodeJS.Timeout | null
  expectedExit: boolean
  /** In-flight run_command executions (AbortController per call). */
  commands: Map<string, AbortController>
}

export interface LocalAgentSupervisorDependencies {
  workerPath: string
  getUserDataPath: () => string
  emitEvent: (event: LocalAgentRunEvent) => void
  onInterrupted: (projectId: string, runId: string, reason: string) => void
  /** 公共审批通道：worker 的审批请求经主进程广播给窗口并回收决定。 */
  approvals: ApprovalService
  /** app 工具在主进程执行，worker 通过消息代理调用。 */
  appTools: LocalAgentAppToolExecutor
  /** Approved shell commands: shell pool first, one-shot runner as fallback. */
  runCommand: (request: LocalAgentRunCommandRequest, signal: AbortSignal) => Promise<LocalAgentRunCommandResult>
  /** Optional pool hooks: warm one shell per project, release shells with the worker. */
  warmShell?: (projectId: string, projectPath: string, wslDistro: string, preferredShell?: string) => void
  releaseShells?: (projectId: string) => void
}

export type LocalAgentSupervisor = ReturnType<typeof createLocalAgentSupervisor>

export function createLocalAgentSupervisor(dependencies: LocalAgentSupervisorDependencies) {
  const workers = new Map<string, WorkerHandle>()

  function resolveDropPendingStart(handle: WorkerHandle, result: LocalAgentStartRunResult): void {
    const pending = handle.pendingStart
    if (!pending) return
    clearTimeout(pending.timer)
    handle.pendingStart = null
    pending.resolve(result)
  }

  function scheduleIdleShutdown(handle: WorkerHandle): void {
    if (handle.idleTimer) clearTimeout(handle.idleTimer)
    handle.idleTimer = setTimeout(() => {
      handle.idleTimer = null
      if (handle.activeRunId || handle.pendingStart) return
      handle.expectedExit = true
      handle.child.kill()
    }, IDLE_TTL_MS)
  }

  function handleMessage(handle: WorkerHandle, message: LocalAgentWorkerToMain): void {
    switch (message.type) {
      case 'ready':
        if (handle.readyTimer) {
          clearTimeout(handle.readyTimer)
          handle.readyTimer = null
        }
        if (!handle.readySettled) {
          handle.readySettled = true
          handle.resolveReady()
        }
        return
      case 'start-result':
        if (message.ok && handle.lastFinalRunId !== message.runId) {
          handle.activeRunId = message.runId
        } else if (message.ok) {
          scheduleIdleShutdown(handle)
        }
        resolveDropPendingStart(handle, message.ok ? { ok: true, runId: message.runId, threadId: message.threadId } : { ok: false, error: message.error })
        return
      case 'event':
        dependencies.emitEvent(message.event)
        if (message.event.kind === 'approval-resolved') {
          handle.approvals.delete(message.event.approvalId)
          // worker 自行结束（取消/异常）时，回收公共通道里的挂起项。
          dependencies.approvals.discard(message.event.approvalId)
        }
        if (message.event.kind === 'status' && (message.event.status === 'success' || message.event.status === 'failed' || message.event.status === 'cancelled' || message.event.status === 'undone' || message.event.status === 'max-steps')) {
          handle.activeRunId = null
          handle.lastFinalRunId = message.event.runId
          for (const approvalId of handle.approvals.keys()) dependencies.approvals.discard(approvalId)
          handle.approvals.clear()
          scheduleIdleShutdown(handle)
        }
        return
      case 'app-tool-call': {
        const { callId, name, args } = message
        void dependencies.appTools
          .execute({ projectId: handle.projectId, projectPath: handle.projectPath, runId: handle.activeRunId ?? '', name, args })
          .then((result) => {
            try {
              handle.child.postMessage({ type: 'app-tool-result', callId, result } satisfies LocalAgentMainToWorker)
            } catch {
              // worker 已退出：结果无人接收。
            }
          })
          .catch((error) => {
            const result = { ok: false, summary: 'App tool failed.', error: error instanceof Error ? error.message : String(error), code: 'APP_TOOL_FAILED' }
            try {
              handle.child.postMessage({ type: 'app-tool-result', callId, result } satisfies LocalAgentMainToWorker)
            } catch {
              // worker 已退出：结果无人接收。
            }
          })
        return
      }
      case 'approval-request': {
        const approval = message.approval
        handle.approvals.set(approval.id, approval)
        void dependencies.approvals.request(approval).then((decision) => {
          handle.approvals.delete(approval.id)
          try {
            handle.child.postMessage({ type: 'approval-response', approvalId: approval.id, approved: decision.approved, remember: decision.remember } satisfies LocalAgentMainToWorker)
          } catch {
            // worker 已退出：审批结果无人接收也无副作用。
          }
        })
        return
      }
      case 'run-command': {
        const { callId, request } = message
        const controller = new AbortController()
        handle.commands.set(callId, controller)
        const startedAt = Date.now()
        let settled = false
        let watchdog: NodeJS.Timeout | null = null
        const reply = (result: LocalAgentRunCommandResult) => {
          if (settled) return
          settled = true
          if (watchdog) clearTimeout(watchdog)
          watchdog = null
          handle.commands.delete(callId)
          try {
            handle.child.postMessage({ type: 'run-command-result', callId, result } satisfies LocalAgentMainToWorker)
          } catch {
            // worker 已退出：结果无人接收。
          }
        }
        // Hard ceiling: the worker must never wait on a wedged shell/pool forever.
        const budgetMs = Math.min(300, Math.max(5, Math.trunc(request.timeoutSec || 120))) * 1000 + 15_000
        watchdog = setTimeout(() => {
          controller.abort()
          reply({
            exitCode: null,
            stdout: '',
            stderr: 'The command did not return within its time budget.',
            truncated: false,
            timedOut: true,
            cancelled: false,
            durationMs: Date.now() - startedAt,
          })
        }, budgetMs)
        void dependencies.runCommand(request, controller.signal).then(reply, (error: unknown) => {
          const cancelled = controller.signal.aborted
          reply({
            exitCode: null,
            stdout: '',
            stderr: cancelled ? '' : error instanceof Error ? error.message : String(error),
            truncated: false,
            timedOut: false,
            cancelled,
            durationMs: Date.now() - startedAt,
          })
        })
        return
      }
      case 'run-command-cancel': {
        handle.commands.get(message.callId)?.abort()
        return
      }
      case 'fatal':
        if (handle.pendingStart) resolveDropPendingStart(handle, { ok: false, error: message.error })
        return
    }
  }

  function handleExit(handle: WorkerHandle, code: number): void {
    if (handle.readyTimer) {
      clearTimeout(handle.readyTimer)
      handle.readyTimer = null
    }
    if (handle.idleTimer) {
      clearTimeout(handle.idleTimer)
      handle.idleTimer = null
    }
    if (!handle.readySettled) {
      handle.readySettled = true
      handle.rejectReady(new Error(`Agent worker exited before it was ready (code ${code}).`))
    }
    if (handle.pendingStart) resolveDropPendingStart(handle, { ok: false, error: 'Agent worker exited unexpectedly.' })
    if (!handle.expectedExit && handle.activeRunId) {
      dependencies.onInterrupted(handle.projectId, handle.activeRunId, `Agent worker exited unexpectedly (code ${code}).`)
    }
    for (const approvalId of handle.approvals.keys()) dependencies.approvals.discard(approvalId)
    handle.approvals.clear()
    for (const controller of handle.commands.values()) controller.abort()
    handle.commands.clear()
    dependencies.releaseShells?.(handle.projectId)
    if (workers.get(handle.projectId) === handle) {
      workers.delete(handle.projectId)
    }
  }

  function spawn(projectId: string, projectPath: string): WorkerHandle {
    const child = utilityProcess.fork(dependencies.workerPath, [], { serviceName: `local-agent-${projectId.slice(0, 8)}` })
    let resolveReady: () => void = () => undefined
    let rejectReady: (error: Error) => void = () => undefined
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    const handle: WorkerHandle = {
      projectId,
      projectPath,
      child,
      ready,
      resolveReady,
      rejectReady,
      readySettled: false,
      readyTimer: null,
      activeRunId: null,
      lastFinalRunId: null,
      pendingStart: null,
      approvals: new Map(),
      idleTimer: null,
      expectedExit: false,
      commands: new Map(),
    }
    handle.readyTimer = setTimeout(() => {
      if (handle.readySettled) return
      handle.readySettled = true
      handle.rejectReady(new Error('Agent worker did not become ready in time.'))
      handle.expectedExit = true
      child.kill()
    }, READY_TIMEOUT_MS)

    child.on('message', (message: LocalAgentWorkerToMain) => handleMessage(handle, message))
    child.on('exit', (code) => handleExit(handle, code))
    child.postMessage({ type: 'init', init: { userDataPath: dependencies.getUserDataPath(), projectId, projectPath } } satisfies LocalAgentMainToWorker)
    workers.set(projectId, handle)
    return handle
  }

  function ensure(projectId: string, projectPath: string): WorkerHandle {
    const existing = workers.get(projectId)
    if (existing && existing.projectPath === projectPath) return existing
    if (existing) {
      existing.child.kill()
      workers.delete(projectId)
    }
    return spawn(projectId, projectPath)
  }

  async function start(projectId: string, projectPath: string, request: LocalAgentWorkerStartRequest): Promise<LocalAgentStartRunResult> {
    const handle = ensure(projectId, projectPath)
    try {
      await handle.ready
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (handle.idleTimer) {
      clearTimeout(handle.idleTimer)
      handle.idleTimer = null
    }
    if (handle.activeRunId || handle.pendingStart) {
      return { ok: false, error: 'This project already has a running Agent.' }
    }
    return await new Promise<LocalAgentStartRunResult>((resolve) => {
      handle.lastFinalRunId = null
      const timer = setTimeout(() => {
        resolveDropPendingStart(handle, { ok: false, error: 'Agent worker did not respond in time.' })
      }, START_TIMEOUT_MS)
      handle.pendingStart = { resolve, timer }
      handle.child.postMessage({ type: 'start', request } satisfies LocalAgentMainToWorker)
      dependencies.warmShell?.(projectId, projectPath, request.wslDistro, request.preferredShell)
    })
  }

  function cancel(projectId: string): boolean {
    const handle = workers.get(projectId)
    if (!handle) return false
    if (!handle.activeRunId && !handle.pendingStart) return false
    for (const controller of handle.commands.values()) controller.abort()
    handle.child.postMessage({ type: 'cancel' } satisfies LocalAgentMainToWorker)
    return true
  }

  /** 设置变更即时下发到已启动的 worker，正在跑的一轮也会按新上限继续。 */
  function updateMaxSteps(maxSteps: number): void {
    for (const handle of workers.values()) {
      try {
        handle.child.postMessage({ type: 'config-update', maxSteps } satisfies LocalAgentMainToWorker)
      } catch {
        // worker 已退出。
      }
    }
  }

  function hasActiveRun(projectId: string): boolean {
    const handle = workers.get(projectId)
    return Boolean(handle && (handle.activeRunId || handle.pendingStart))
  }

  function disposeAll(): void {
    for (const handle of workers.values()) {
      handle.expectedExit = true
      handle.child.kill()
    }
    workers.clear()
  }

  return {
    start,
    cancel,
    updateMaxSteps,
    hasActiveRun,
    disposeAll,
  }
}
