import type { LocalAgentRunStatus } from './types'

/**
 * Run 生命周期单一事实来源：状态集合、合法转移、幂等与准入谓词。
 * 主进程调度器、worker、renderer 判定都必须走这里，禁止各处再写状态比较。
 */

/** 运行内相位（不落库）：steering 与调度用它判断能否接受注入。 */
export type LocalAgentRunPhase = 'model-streaming' | 'tool-executing' | 'awaiting-interjection' | 'finalizing'

export const LOCAL_AGENT_TERMINAL_STATUSES: readonly LocalAgentRunStatus[] = ['success', 'failed', 'cancelled', 'stalled', 'undone']

/** 占槽状态：存在这些状态的 run 时，同项目不得再启动下一个 run（waiting-approval 必须占槽）。 */
export const LOCAL_AGENT_ACTIVE_STATUSES: readonly LocalAgentRunStatus[] = ['running', 'waiting-approval', 'retrying']

export function isTerminalLocalAgentStatus(status: LocalAgentRunStatus): boolean {
  return LOCAL_AGENT_TERMINAL_STATUSES.includes(status)
}

export function isActiveLocalAgentStatus(status: LocalAgentRunStatus): boolean {
  return LOCAL_AGENT_ACTIVE_STATUSES.includes(status)
}

const TRANSITIONS: Partial<Record<LocalAgentRunStatus, readonly LocalAgentRunStatus[]>> = {
  queued: ['running', 'cancelled', 'failed'],
  running: ['waiting-approval', 'retrying', 'success', 'failed', 'cancelled', 'stalled'],
  'waiting-approval': ['running', 'retrying', 'success', 'failed', 'cancelled', 'stalled'],
  retrying: ['running', 'waiting-approval', 'success', 'failed', 'cancelled', 'stalled'],
  success: ['undone'],
  failed: ['undone'],
  cancelled: ['undone'],
  stalled: ['undone'],
  undone: [],
}

export function canLocalAgentTransition(from: LocalAgentRunStatus, to: LocalAgentRunStatus): boolean {
  if (from === to) return true
  return TRANSITIONS[from]?.includes(to) ?? false
}

export class LocalAgentTransitionError extends Error {
  constructor(from: LocalAgentRunStatus, to: LocalAgentRunStatus) {
    super(`invalid run status transition: ${from} -> ${to}`)
    this.name = 'LocalAgentTransitionError'
  }
}

export function assertLocalAgentTransition(from: LocalAgentRunStatus, to: LocalAgentRunStatus): void {
  if (!canLocalAgentTransition(from, to)) throw new LocalAgentTransitionError(from, to)
}

/**
 * 队列推进判定：真正发生「占槽 → 终态」的转变才算一次释放。
 * queued 直接终态（撤回）没有占过槽，不触发推进。
 */
export function shouldAdvanceQueueOnTransition(from: LocalAgentRunStatus, to: LocalAgentRunStatus): boolean {
  return isActiveLocalAgentStatus(from) && isTerminalLocalAgentStatus(to)
}

/** steering 准入：只有进入 finalizing 之前的活动态能接受注入。 */
export function canSteerLocalAgentRun(status: LocalAgentRunStatus, phase: LocalAgentRunPhase | null): boolean {
  if (!isActiveLocalAgentStatus(status)) return false
  return phase !== 'finalizing'
}

export function canCancelLocalAgentRun(status: LocalAgentRunStatus): boolean {
  return isActiveLocalAgentStatus(status) || status === 'queued'
}

/**
 * 运行被外部中断的原因：应用重启回收活动态、worker 异常退出、内置 Agent 被停用。
 * 落库为稳定错误码（而非英文原文），渲染端据此本地化；旧记录里的英文原文继续可解析。
 */
export type LocalAgentRunInterruption = { kind: 'app-restart' } | { kind: 'worker-exit'; code?: number } | { kind: 'agent-disabled' }

const INTERRUPTION_APP_RESTART = 'interrupted:app-restart'
const INTERRUPTION_WORKER_EXIT_PREFIX = 'interrupted:worker-exit:'
const INTERRUPTION_AGENT_DISABLED = 'interrupted:agent-disabled'
const LEGACY_APP_RESTART = 'Interrupted by app restart.'
const LEGACY_WORKER_EXIT = /^Agent worker exited unexpectedly \(code (-?\d+)\)\.$/

export function serializeLocalAgentRunInterruption(interruption: LocalAgentRunInterruption): string {
  if (interruption.kind === 'app-restart') return INTERRUPTION_APP_RESTART
  if (interruption.kind === 'agent-disabled') return INTERRUPTION_AGENT_DISABLED
  return `${INTERRUPTION_WORKER_EXIT_PREFIX}${interruption.code ?? 'unknown'}`
}

export function parseLocalAgentRunInterruption(error: string | null | undefined): LocalAgentRunInterruption | null {
  if (!error) return null
  if (error === INTERRUPTION_APP_RESTART || error === LEGACY_APP_RESTART) return { kind: 'app-restart' }
  if (error === INTERRUPTION_AGENT_DISABLED) return { kind: 'agent-disabled' }
  if (error.startsWith(INTERRUPTION_WORKER_EXIT_PREFIX)) {
    const code = Number(error.slice(INTERRUPTION_WORKER_EXIT_PREFIX.length))
    return { kind: 'worker-exit', ...(Number.isFinite(code) ? { code } : {}) }
  }
  const legacy = LEGACY_WORKER_EXIT.exec(error)
  if (legacy) return { kind: 'worker-exit', code: Number(legacy[1]) }
  return null
}
