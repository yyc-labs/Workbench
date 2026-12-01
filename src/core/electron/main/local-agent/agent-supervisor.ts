import { type UtilityProcess, utilityProcess } from 'electron'
import type { LocalAgentApprovalRequest, LocalAgentRunEvent, LocalAgentStartRunResult } from '../../../shared/localAgent/types'
import type { LocalAgentMainToWorker, LocalAgentWorkerStartRequest, LocalAgentWorkerToMain } from './protocol'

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
  approvals: Map<string, LocalAgentApprovalRequest>
  idleTimer: NodeJS.Timeout | null
  expectedExit: boolean
}

export interface LocalAgentSupervisorDependencies {
  workerPath: string
  getUserDataPath: () => string
  emitEvent: (event: LocalAgentRunEvent) => void
  onInterrupted: (projectId: string, runId: string, reason: string) => void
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
        }
        if (message.event.kind === 'status' && (message.event.status === 'success' || message.event.status === 'failed' || message.event.status === 'cancelled' || message.event.status === 'undone')) {
          handle.activeRunId = null
          handle.lastFinalRunId = message.event.runId
          handle.approvals.clear()
          scheduleIdleShutdown(handle)
        }
        return
      case 'approval-request':
        handle.approvals.set(message.approval.approvalId, message.approval)
        dependencies.emitEvent({ kind: 'approval', projectId: message.approval.projectId, runId: message.approval.runId, approval: message.approval })
        return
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
    handle.approvals.clear()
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
    })
  }

  function cancel(projectId: string): boolean {
    const handle = workers.get(projectId)
    if (!handle) return false
    if (!handle.activeRunId && !handle.pendingStart) return false
    handle.child.postMessage({ type: 'cancel' } satisfies LocalAgentMainToWorker)
    return true
  }

  function respondApproval(projectId: string, approvalId: string, approved: boolean): boolean {
    const handle = workers.get(projectId)
    if (!handle || !handle.approvals.has(approvalId)) return false
    handle.approvals.delete(approvalId)
    handle.child.postMessage({ type: 'approval-response', approvalId, approved } satisfies LocalAgentMainToWorker)
    return true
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
    respondApproval,
    hasActiveRun,
    disposeAll,
  }
}
