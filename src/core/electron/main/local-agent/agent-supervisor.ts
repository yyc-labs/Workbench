import { type UtilityProcess, utilityProcess } from 'electron'
import type { ApprovalDecision, ApprovalRequest } from '../../../shared/approval/types'
import type { LocalAgentRunInterruption } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentCommandPolicySnapshot, LocalAgentInterjectionInput, LocalAgentLifecycleHookEvent, LocalAgentRetryConfig, LocalAgentRunEvent, LocalAgentRuntimeSettings, LocalAgentStartRunResult } from '../../../shared/localAgent/types'
import type { ApprovalService } from '../approval/approval-service'
import { resolveSkillsRoot } from '../skill/skills-root'
import type { LocalAgentAppToolExecutor, LocalAgentAppToolResult, LocalAgentImageLimitUpdate, LocalAgentMainToWorker, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest, LocalAgentWorkerToMain } from './protocol'

const READY_TIMEOUT_MS = 15_000
const START_TIMEOUT_MS = 20_000
const IDLE_TTL_MS = 10 * 60 * 1000

type PendingStart = {
  resolve: (result: LocalAgentStartRunResult) => void
  timer: NodeJS.Timeout
  /** 正在启动的 runId：取消要精确匹配，避免误伤同项目另一条启动中的 run。 */
  runId: string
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
  /** runId → threadId：同一项目可并行多个 run，线程内串行由服务层调度保证。 */
  runs: Map<string, string>
  lastFinalRunId: string | null
  pendingStart: PendingStart | null
  approvals: Map<string, ApprovalRequest>
  idleTimer: NodeJS.Timeout | null
  expectedExit: boolean
  /** 主动回收 worker 时记录的中断原因：让服务层把活动 run 落成真实原因，而不是「异常退出」。 */
  forcedInterruption: LocalAgentRunInterruption | null
  /** In-flight run_command executions (AbortController per call, tagged by run). */
  commands: Map<string, { runId: string; controller: AbortController }>
  /** In-flight app tool executions (browser waits/scripts): worker cancel must stop them for real. */
  appToolCalls: Map<string, { runId: string; controller: AbortController }>
  /** In-flight steer acknowledgements: requestId -> resolve. */
  steers: Map<string, (result: { accepted: boolean; reason?: string; messageId?: string }) => void>
  /** worker 启动窗口内到达的策略更新：start-result 后补发，避免启动瞬间的切换丢失。 */
  pendingPolicy: LocalAgentCommandPolicySnapshot | null
  /** 启动窗口内到达的重连配置；与策略一起补发。 */
  pendingRetry: LocalAgentRetryConfig | null
  /** 启动窗口内到达的子 Agent 运行时设置；与策略一起补发。 */
  pendingRuntime: LocalAgentRuntimeSettings | null
  /** 启动窗口内到达的图片预算；与策略一起补发。 */
  pendingImages: LocalAgentImageLimitUpdate | null
}

export interface LocalAgentSupervisorDependencies {
  workerPath: string
  getUserDataPath: () => string
  /** 会话数据根（home 下）：随 init 交给 worker，repository 与文件工具只读闸都用它。 */
  getLocalAgentDataRoot: () => string
  emitEvent: (event: LocalAgentRunEvent) => void
  onInterrupted: (projectId: string, runId: string, interruption: LocalAgentRunInterruption) => void
  /** 首次观察到某 run 进入终态：服务层据此释放占槽并推进队列（worker 已保证终态事件只发一次）。 */
  onRunTerminal?: (projectId: string, runId: string) => void
  /** auto 模式思考回传被端点拒收：服务层把该模型改成合并并落盘（每次降级只报一次）。 */
  onReasoningReplayDowngrade?: (input: { projectId: string; modelId: string }) => void
  /** 公共审批通道：worker 的审批请求经主进程广播给窗口并回收决定。 */
  approvals: ApprovalService
  /** 命令审批出结果（含审批卡上的「不再询问」勾选）：服务层据此在危险命令被批准后收集候选规则。 */
  onCommandApprovalResolved?: (input: { projectId: string; projectPath: string; approval: ApprovalRequest; decision: ApprovalDecision }) => void
  /** 生命周期钩子（提问/审批/终态）：由装配层转发到 Agent Hook 网关，不参与运行编排。 */
  onLifecycleEvent?: (event: LocalAgentLifecycleHookEvent) => void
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
      if (handle.runs.size > 0 || handle.pendingStart) return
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
          handle.runs.set(message.runId, message.threadId)
          if (handle.pendingPolicy) {
            try {
              handle.child.postMessage({
                type: 'policy-update',
                runId: message.runId,
                policy: handle.pendingPolicy,
                ...(handle.pendingRetry ? { retry: handle.pendingRetry } : {}),
                ...(handle.pendingRuntime ? { runtime: handle.pendingRuntime } : {}),
                ...(handle.pendingImages ? { images: handle.pendingImages } : {}),
              } satisfies LocalAgentMainToWorker)
            } catch {
              // worker 已退出：这条 run 会按启动失败/中断处理，丢掉策略补发即可。
            }
            handle.pendingPolicy = null
            handle.pendingRetry = null
            handle.pendingRuntime = null
            handle.pendingImages = null
          }
        } else if (message.ok) {
          // start-result 晚于终态事件到达：槽位没有登记，但服务层的占槽记录必须释放，否则队列卡死。
          scheduleIdleShutdown(handle)
          dependencies.onRunTerminal?.(handle.projectId, message.runId)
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
        if (message.event.kind === 'status' && (message.event.status === 'success' || message.event.status === 'failed' || message.event.status === 'cancelled' || message.event.status === 'undone' || message.event.status === 'stalled')) {
          const runId = message.event.runId
          const released = handle.runs.delete(runId)
          handle.lastFinalRunId = runId
          // 终态：停止该 run 仍在执行的 app 工具（浏览器等待/脚本立刻取消）。
          for (const [callId, entry] of handle.appToolCalls) {
            if (entry.runId !== runId) continue
            handle.appToolCalls.delete(callId)
            entry.controller.abort()
          }
          // 只回收该 run 的挂起审批；其他并发 run 的审批卡必须保留。
          for (const [approvalId, approval] of handle.approvals) {
            if (approval.context?.runId !== runId) continue
            handle.approvals.delete(approvalId)
            dependencies.approvals.discard(approvalId)
          }
          scheduleIdleShutdown(handle)
          if (released) {
            dependencies.onRunTerminal?.(handle.projectId, runId)
            dependencies.onLifecycleEvent?.({
              kind: 'run-finished',
              projectId: handle.projectId,
              projectPath: handle.projectPath,
              runId,
              ...(message.event.threadId ? { threadId: message.event.threadId } : {}),
              status: message.event.status,
              error: message.event.error ?? null,
            })
          }
        }
        return
      case 'app-tool-call': {
        const { callId, runId, threadId, browserScopeId, subagent, name, args } = message
        const controller = new AbortController()
        handle.appToolCalls.set(callId, { runId, controller })
        const settle = (result: LocalAgentAppToolResult): void => {
          // worker 已取消：迟迟才到达的结果不再回包。
          if (!handle.appToolCalls.has(callId)) return
          handle.appToolCalls.delete(callId)
          try {
            handle.child.postMessage({ type: 'app-tool-result', callId, result } satisfies LocalAgentMainToWorker)
          } catch {
            // worker 已退出：结果无人接收。
          }
        }
        void dependencies.appTools
          .execute({
            projectId: handle.projectId,
            projectPath: handle.projectPath,
            runId,
            threadId,
            ...(browserScopeId ? { browserScopeId } : {}),
            ...(subagent ? { subagent: true } : {}),
            name,
            args,
            signal: controller.signal,
          })
          .then((result) => settle(result))
          .catch((error) => {
            settle({ ok: false, summary: 'App tool failed.', error: error instanceof Error ? error.message : String(error), code: controller.signal.aborted ? 'CANCELLED' : 'APP_TOOL_FAILED' })
          })
        return
      }
      case 'app-tool-cancel': {
        const pending = handle.appToolCalls.get(message.callId)
        if (pending) {
          handle.appToolCalls.delete(message.callId)
          pending.controller.abort()
        }
        return
      }
      case 'approval-request': {
        const approval = message.approval
        handle.approvals.set(approval.id, approval)
        dependencies.onLifecycleEvent?.({
          kind: approval.kind === 'question' ? 'ask-user' : 'approval',
          projectId: handle.projectId,
          projectPath: handle.projectPath,
          approval,
        })
        void dependencies.approvals.request(approval).then((decision) => {
          handle.approvals.delete(approval.id)
          dependencies.onCommandApprovalResolved?.({ projectId: handle.projectId, projectPath: handle.projectPath, approval, decision })
          try {
            handle.child.postMessage({ type: 'approval-response', approvalId: approval.id, approved: decision.approved, remember: decision.remember, answers: decision.answers, supplement: decision.supplement } satisfies LocalAgentMainToWorker)
          } catch {
            // worker 已退出：审批结果无人接收也无副作用。
          }
        })
        return
      }
      case 'run-command': {
        const { callId, request } = message
        const controller = new AbortController()
        handle.commands.set(callId, { runId: request.runId, controller })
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
        handle.commands.get(message.callId)?.controller.abort()
        return
      }
      case 'steer-result': {
        const settle = handle.steers.get(message.requestId)
        if (settle) {
          handle.steers.delete(message.requestId)
          settle({ accepted: message.accepted, reason: message.reason })
        }
        return
      }
      case 'reasoning-replay-downgrade': {
        dependencies.onReasoningReplayDowngrade?.({ projectId: handle.projectId, modelId: message.modelId })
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
    if (!handle.expectedExit && handle.runs.size > 0) {
      const interruption = handle.forcedInterruption ?? ({ kind: 'worker-exit', code } satisfies LocalAgentRunInterruption)
      for (const runId of handle.runs.keys()) {
        dependencies.onInterrupted(handle.projectId, runId, interruption)
      }
    }
    handle.runs.clear()
    for (const approvalId of handle.approvals.keys()) dependencies.approvals.discard(approvalId)
    handle.approvals.clear()
    for (const entry of handle.commands.values()) entry.controller.abort()
    handle.commands.clear()
    for (const entry of handle.appToolCalls.values()) entry.controller.abort()
    handle.appToolCalls.clear()
    for (const settle of handle.steers.values()) settle({ accepted: false, reason: 'no-worker' })
    handle.steers.clear()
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
      runs: new Map(),
      lastFinalRunId: null,
      pendingStart: null,
      approvals: new Map(),
      idleTimer: null,
      expectedExit: false,
      forcedInterruption: null,
      commands: new Map(),
      appToolCalls: new Map(),
      steers: new Map(),
      pendingPolicy: null,
      pendingRetry: null,
      pendingRuntime: null,
      pendingImages: null,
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
    child.postMessage({
      type: 'init',
      init: {
        userDataPath: dependencies.getUserDataPath(),
        localAgentDataRoot: dependencies.getLocalAgentDataRoot(),
        projectId,
        projectPath,
        skillsRoot: resolveSkillsRoot(),
      },
    } satisfies LocalAgentMainToWorker)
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
    return await new Promise<LocalAgentStartRunResult>((resolve) => {
      handle.lastFinalRunId = null
      const timer = setTimeout(() => {
        resolveDropPendingStart(handle, { ok: false, error: 'Agent worker did not respond in time.' })
      }, START_TIMEOUT_MS)
      handle.pendingStart = { resolve, timer, runId: request.runId ?? '' }
      handle.child.postMessage({ type: 'start', request } satisfies LocalAgentMainToWorker)
      dependencies.warmShell?.(projectId, projectPath, request.wslDistro, request.preferredShell)
    })
  }

  /** 转发 steering 注入并等 worker 回执；worker 失联时 5s 超时按拒收处理。 */
  function steer(projectId: string, runId: string | undefined, input: LocalAgentInterjectionInput): Promise<{ accepted: boolean; reason?: string; messageId?: string }> {
    const handle = workers.get(projectId)
    if (!handle) return Promise.resolve({ accepted: false, reason: 'no-worker' })
    const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    return new Promise((resolve) => {
      let settled = false
      const settle = (result: { accepted: boolean; reason?: string; messageId?: string }) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        handle.steers.delete(requestId)
        resolve(result.accepted ? { ...result, messageId: input.messageId } : result)
      }
      const timer = setTimeout(() => settle({ accepted: false, reason: 'timeout' }), 5_000)
      handle.steers.set(requestId, settle)
      try {
        handle.child.postMessage({ type: 'steer', requestId, runId, messageId: input.messageId, text: input.text, attachments: input.attachments, files: input.files, ...(input.contextNotes?.length ? { contextNotes: input.contextNotes } : {}) } satisfies LocalAgentMainToWorker)
      } catch {
        settle({ accepted: false, reason: 'no-worker' })
      }
    })
  }

  /** 把最新命令策略/重连配置/子 Agent 设置/图片预算推给所有在跑的 worker；启动中的 worker 先暂存，start-result 后补发。 */
  function applyPolicy(policy: LocalAgentCommandPolicySnapshot, retry?: LocalAgentRetryConfig, runtime?: LocalAgentRuntimeSettings, images?: LocalAgentImageLimitUpdate): void {
    for (const handle of workers.values()) {
      for (const runId of handle.runs.keys()) {
        try {
          handle.child.postMessage({ type: 'policy-update', runId, policy, ...(retry ? { retry } : {}), ...(runtime ? { runtime } : {}), ...(images ? { images } : {}) } satisfies LocalAgentMainToWorker)
        } catch {
          // worker 正在退出，运行侧自然不会再发起新命令。
        }
      }
      if (handle.pendingStart) {
        handle.pendingPolicy = policy
        if (retry) handle.pendingRetry = retry
        if (runtime) handle.pendingRuntime = runtime
        if (images) handle.pendingImages = images
      }
    }
  }

  /** 重命名同步给在跑的 worker：worker 内存摘要会反复落盘，不同步会把新标题盖掉。locked 透传用户命名/AI 命名，决定是否上锁。 */
  function rename(projectId: string, runId: string, title: string, locked: boolean): void {
    const handle = workers.get(projectId)
    if (!handle) return
    try {
      handle.child.postMessage({ type: 'rename', runId, title, locked } satisfies LocalAgentMainToWorker)
    } catch {
      // worker 已退出：磁盘记录已由服务层写好。
    }
  }

  function cancel(projectId: string, runId: string): boolean {
    const handle = workers.get(projectId)
    if (!handle) return false
    const pendingMatches = Boolean(handle.pendingStart && (!handle.pendingStart.runId || handle.pendingStart.runId === runId))
    if (!handle.runs.has(runId) && !pendingMatches) return false
    // 只中止这条 run 发起的命令，其他并发 run 的命令继续执行。
    for (const entry of handle.commands.values()) {
      if (entry.runId === runId) entry.controller.abort()
    }
    for (const [callId, entry] of handle.appToolCalls) {
      if (entry.runId !== runId) continue
      handle.appToolCalls.delete(callId)
      entry.controller.abort()
    }
    try {
      handle.child.postMessage({ type: 'cancel', runId } satisfies LocalAgentMainToWorker)
    } catch {
      return false
    }
    return true
  }

  function hasActiveRun(projectId: string): boolean {
    const handle = workers.get(projectId)
    return Boolean(handle && (handle.runs.size > 0 || handle.pendingStart))
  }

  function disposeAll(): void {
    for (const handle of workers.values()) {
      handle.expectedExit = true
      handle.child.kill()
    }
    workers.clear()
  }

  /**
   * 用户停用内置 Agent：立即回收所有 worker（连带释放该项目预热的 shell），
   * 并把进行中的 run 按给定原因中断落库——驻留内存不该以「悄悄跑完」为代价。
   */
  function stopAll(interruption: LocalAgentRunInterruption): void {
    for (const handle of workers.values()) {
      handle.forcedInterruption = interruption
      handle.child.kill()
    }
    workers.clear()
  }

  return {
    start,
    cancel,
    rename,
    steer,
    applyPolicy,
    hasActiveRun,
    stopAll,
    disposeAll,
  }
}
