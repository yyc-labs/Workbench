import type { CDPSession, Page } from 'playwright-core'
import type { BrowserPageExecutionState, LocalAgentBrowserErrorCode } from '../../../../shared/browserAgent/types'
import { EVAL_DONE_POLL_MS, EVAL_GUARD_GRACE_MS, EVAL_MAX_TIMEOUT_MS, EVAL_MIN_TIMEOUT_MS, EVAL_PROBE_TIMEOUT_MS, EVAL_QUEUE_MAX_DEPTH, EVAL_RESULT_MAX_BYTES, EVAL_SCRIPT_MAX_CHARS, EVAL_SESSION_ATTACH_TIMEOUT_MS, EVAL_TERMINATE_TIMEOUT_MS } from './constants'
import { buildEvaluateExpression, isFunctionExpression } from './serializer'

export type EvaluateErrorCode = LocalAgentBrowserErrorCode | 'INVALID_ARGS'

export interface EvaluateExecutionInput {
  page: Page
  script: string
  timeoutMs: number
  signal?: AbortSignal
}

export interface EvaluateOutcome {
  ok: boolean
  code?: EvaluateErrorCode
  result?: unknown
  truncated?: boolean
  originalBytes?: number
  preview?: string
  elapsedMs: number
  queueMs: number
  pageExecutionState: BrowserPageExecutionState
  error?: string
}

interface EvaluateJob {
  script: string
  timeoutMs: number
  signal?: AbortSignal
  queuedAt: number
  started: boolean
  resolve: (outcome: EvaluateOutcome) => void
}

interface PageQueue {
  active: EvaluateJob | null
  queue: EvaluateJob[]
  state: BrowserPageExecutionState
  donePoll: NodeJS.Timeout | null
  polling: boolean
}

type GuardedResult = { kind: 'value'; value: unknown } | { kind: 'guard' } | { kind: 'aborted' } | { kind: 'error'; error: unknown }

function withTimeout<T>(task: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false }> {
  return new Promise((resolve) => {
    // 定时器必须保持 ref：任务永不 settle 时它是唯一待处理句柄，unref 后事件循环会直接排空。
    const timer = setTimeout(() => resolve({ ok: false }), ms)
    task.then(
      (value) => {
        clearTimeout(timer)
        resolve({ ok: true, value })
      },
      () => {
        clearTimeout(timer)
        resolve({ ok: false })
      },
    )
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 页面脚本执行器：按 Page 串行的 FIFO 队列 + 执行状态机。
 * - 异步超时但 Promise 未结束：占槽，新调用 EVAL_BUSY；
 * - 同步死循环：CDP Runtime.terminateExecution 终止后探活；
 * - 所有结果都经页面侧预算序列化，不把原始对象跨 CDP 传输。
 */
export function createEvaluateExecutor() {
  const queues = new WeakMap<Page, PageQueue>()
  const sessions = new WeakMap<Page, CDPSession>()
  const closedPages = new WeakSet<Page>()

  function stateFor(page: Page): PageQueue {
    let queue = queues.get(page)
    if (!queue) {
      queue = { active: null, queue: [], state: 'idle', donePoll: null, polling: false }
      queues.set(page, queue)
    }
    return queue
  }

  function baseOutcome(page: Page, input: { startedAt: number; queueMs: number }): { elapsedMs: number; queueMs: number; pageExecutionState: BrowserPageExecutionState } {
    return { elapsedMs: Date.now() - input.startedAt, queueMs: input.queueMs, pageExecutionState: stateFor(page).state }
  }

  async function sessionFor(page: Page): Promise<CDPSession | null> {
    const cached = sessions.get(page)
    if (cached) return cached
    const attached = await withTimeout(page.context().newCDPSession(page), EVAL_SESSION_ATTACH_TIMEOUT_MS)
    if (!attached.ok) return null
    sessions.set(page, attached.value)
    return attached.value
  }

  function detachSession(session: CDPSession): void {
    const detached = session.detach?.()
    if (detached) void detached.catch(() => undefined)
  }

  // allowAttach=false 表示执行前的预建 attach 已超时：终止路径不再重复等待 attach，直接探活降级。
  async function terminateExecution(page: Page, allowAttach: boolean): Promise<boolean> {
    console.debug('[browser-eval] terminate', { closed: page.isClosed(), allowAttach })
    const session = allowAttach ? await sessionFor(page) : (sessions.get(page) ?? null)
    if (!session) return false
    const sent = await withTimeout(session.send('Runtime.terminateExecution'), EVAL_TERMINATE_TIMEOUT_MS)
    if (!sent.ok) {
      sessions.delete(page)
      detachSession(session)
      return false
    }
    return true
  }

  function dropSession(page: Page): void {
    const session = sessions.get(page)
    if (!session) return
    sessions.delete(page)
    detachSession(session)
  }

  async function probe(page: Page): Promise<boolean> {
    const result = await withTimeout(
      page.evaluate(() => 1),
      EVAL_PROBE_TIMEOUT_MS,
    )
    return result.ok
  }

  async function isDone(page: Page): Promise<boolean> {
    const result = await withTimeout(
      page.evaluate(() => Boolean((globalThis as { __wbEvalState?: { done?: boolean } }).__wbEvalState?.done)),
      EVAL_PROBE_TIMEOUT_MS,
    )
    return result.ok && result.value === true
  }

  function stopPoll(queue: PageQueue): void {
    if (queue.donePoll) clearInterval(queue.donePoll)
    queue.donePoll = null
  }

  function failQueued(queue: PageQueue, code: EvaluateErrorCode, error: string): void {
    const pending = queue.queue.splice(0)
    for (const job of pending) {
      job.resolve({ ok: false, code, error, elapsedMs: 0, queueMs: Date.now() - job.queuedAt, pageExecutionState: queue.state })
    }
  }

  function drain(page: Page, queue: PageQueue): void {
    if (queue.active || queue.queue.length === 0) return
    if (queue.state === 'timed_out_still_running' || queue.state === 'unresponsive') {
      failQueued(queue, queue.state === 'unresponsive' ? 'PAGE_UNRESPONSIVE' : 'EVAL_BUSY', 'The page is still executing a previous script.')
      return
    }
    const next = queue.queue.shift()
    if (next) void startJob(page, queue, next)
  }

  function startDonePoll(page: Page, queue: PageQueue): void {
    if (queue.donePoll) return
    queue.donePoll = setInterval(() => {
      if (queue.polling) return
      queue.polling = true
      void (async () => {
        try {
          if (queue.state !== 'timed_out_still_running') {
            stopPoll(queue)
            return
          }
          if (page.isClosed()) {
            stopPoll(queue)
            queue.state = 'idle'
            drain(page, queue)
            return
          }
          if (await isDone(page)) {
            stopPoll(queue)
            queue.state = 'idle'
            drain(page, queue)
          }
        } finally {
          queue.polling = false
        }
      })()
    }, EVAL_DONE_POLL_MS)
    queue.donePoll.unref?.()
  }

  async function runGuarded(page: Page, expression: string, timeoutMs: number, signal?: AbortSignal): Promise<GuardedResult> {
    let abortListener: (() => void) | null = null
    const aborted = new Promise<GuardedResult>((resolve) => {
      if (!signal) return
      if (signal.aborted) {
        resolve({ kind: 'aborted' })
        return
      }
      abortListener = () => resolve({ kind: 'aborted' })
      signal.addEventListener('abort', abortListener, { once: true })
    })
    const execute = (async (): Promise<GuardedResult> => {
      const evaluation = page.evaluate(expression).then(
        (value) => ({ kind: 'value' as const, value }),
        (error) => ({ kind: 'error' as const, error }),
      )
      let guardTimer: NodeJS.Timeout | null = null
      const guard = new Promise<GuardedResult>((resolve) => {
        guardTimer = setTimeout(() => resolve({ kind: 'guard' }), timeoutMs + EVAL_GUARD_GRACE_MS)
      })
      try {
        return await Promise.race([evaluation, guard])
      } finally {
        if (guardTimer) clearTimeout(guardTimer)
      }
    })()
    try {
      return await Promise.race([execute, aborted])
    } finally {
      if (abortListener) signal?.removeEventListener('abort', abortListener)
    }
  }

  type EvaluateOutcomePatch = Omit<EvaluateOutcome, 'elapsedMs' | 'queueMs' | 'pageExecutionState'>

  async function startJob(page: Page, queue: PageQueue, job: EvaluateJob): Promise<void> {
    job.started = true
    queue.active = job
    queue.state = 'running'
    const startedAt = Date.now()
    const queueMs = startedAt - job.queuedAt
    let settled = false
    const finish = (outcome: EvaluateOutcomePatch): void => {
      if (settled) return
      settled = true
      queue.active = null
      job.resolve({ ...outcome, ...baseOutcome(page, { startedAt, queueMs }) })
    }

    // 先建立（或复用）CDP session：终止路径不能在渲染主线程阻塞时现建，否则 attach 永不返回。
    const sessionReady = (await sessionFor(page)) !== null
    const expression = buildEvaluateExpression(job.script, job.timeoutMs)
    let outcome: GuardedResult
    try {
      outcome = await runGuarded(page, expression, job.timeoutMs, job.signal)
    } catch (error) {
      outcome = { kind: 'error', error }
    }

    if (outcome.kind === 'aborted') {
      await terminateExecution(page, sessionReady)
      const alive = await probe(page)
      queue.state = alive ? 'idle' : 'unresponsive'
      if (!alive) failQueued(queue, 'PAGE_UNRESPONSIVE', 'The page stopped responding after the script was cancelled.')
      finish({ ok: false, code: 'CANCELLED', error: 'The page script was cancelled.' })
      if (alive) drain(page, queue)
      return
    }

    if (outcome.kind === 'guard') {
      // 同步死循环：页面定时器也无法运行，race 永不返回。
      await terminateExecution(page, sessionReady)
      const alive = await probe(page)
      queue.state = alive ? 'idle' : 'unresponsive'
      if (!alive) failQueued(queue, 'PAGE_UNRESPONSIVE', 'The page became unresponsive; reload the tab to recover.')
      finish({
        ok: false,
        code: alive ? 'EVAL_TERMINATED' : 'PAGE_UNRESPONSIVE',
        error: alive ? 'The page script was terminated after exceeding its time budget.' : 'The page is unresponsive; reload the tab.',
      })
      if (alive) drain(page, queue)
      return
    }

    if (outcome.kind === 'error') {
      const closed = page.isClosed() || closedPages.has(page)
      queue.state = closed ? 'idle' : 'idle'
      finish({ ok: false, code: closed ? 'PAGE_CLOSED' : 'ACTION_FAILED', error: errorMessage(outcome.error) })
      drain(page, queue)
      return
    }

    const value = outcome.value
    if (value && typeof value === 'object' && '__wbEvalTimeout' in value) {
      const done = await isDone(page)
      if (done) {
        queue.state = 'idle'
        finish({ ok: false, code: 'EVAL_TIMEOUT', error: `The script did not finish within ${job.timeoutMs}ms.` })
        drain(page, queue)
        return
      }
      queue.state = 'timed_out_still_running'
      finish({ ok: false, code: 'EVAL_TIMEOUT', error: `The script did not finish within ${job.timeoutMs}ms and is still running.` })
      startDonePoll(page, queue)
      return
    }

    if (!value || typeof value !== 'object') {
      queue.state = 'idle'
      finish({ ok: false, code: 'RESULT_NOT_SERIALIZABLE', error: 'The page did not return a serializable value.' })
      drain(page, queue)
      return
    }
    const payload = value as { json?: unknown; error?: unknown; message?: unknown; truncated?: unknown; originalBytes?: unknown; preview?: unknown }
    if (typeof payload.error === 'string') {
      queue.state = 'idle'
      if (payload.error === 'SCRIPT_INVALID') {
        finish({ ok: false, code: 'INVALID_ARGS', error: typeof payload.message === 'string' ? payload.message : 'The script must be a function expression.' })
      } else if (payload.error === 'SCRIPT_ERROR') {
        finish({ ok: false, code: 'ACTION_FAILED', error: typeof payload.message === 'string' ? payload.message : 'The script threw an error.' })
      } else {
        finish({ ok: false, code: 'RESULT_NOT_SERIALIZABLE', error: 'The result could not be serialized (DOM node, function, cycle or BigInt).' })
      }
      drain(page, queue)
      return
    }
    queue.state = 'idle'
    if (payload.truncated === true) {
      finish({
        ok: true,
        truncated: true,
        originalBytes: Number(payload.originalBytes) || 0,
        preview: typeof payload.preview === 'string' ? payload.preview : '',
        error: `${EVAL_RESULT_MAX_BYTES} byte budget exceeded; a preview was returned.`,
      })
      drain(page, queue)
      return
    }
    if (typeof payload.json !== 'string') {
      finish({ ok: false, code: 'RESULT_NOT_SERIALIZABLE', error: 'The page did not return a serializable value.' })
      drain(page, queue)
      return
    }
    try {
      const parsed = payload.json === 'null' ? null : JSON.parse(payload.json)
      finish({ ok: true, result: parsed })
    } catch {
      finish({ ok: false, code: 'RESULT_NOT_SERIALIZABLE', error: 'The serialized result could not be parsed.' })
    }
    drain(page, queue)
  }

  function execute(input: EvaluateExecutionInput): Promise<EvaluateOutcome> {
    const { page, script, timeoutMs } = input
    if (input.signal?.aborted) {
      return Promise.resolve({ ok: false, code: 'CANCELLED', error: 'The page script was cancelled.', elapsedMs: 0, queueMs: 0, pageExecutionState: stateFor(page).state })
    }
    if (typeof script !== 'string' || script.length === 0) {
      return Promise.resolve({ ok: false, code: 'INVALID_ARGS', error: 'script is required.', elapsedMs: 0, queueMs: 0, pageExecutionState: stateFor(page).state })
    }
    if (script.length > EVAL_SCRIPT_MAX_CHARS) {
      return Promise.resolve({ ok: false, code: 'INVALID_ARGS', error: `script is longer than ${EVAL_SCRIPT_MAX_CHARS} characters.`, elapsedMs: 0, queueMs: 0, pageExecutionState: stateFor(page).state })
    }
    if (!isFunctionExpression(script)) {
      return Promise.resolve({ ok: false, code: 'INVALID_ARGS', error: 'script must be a function expression like () => { ... }.', elapsedMs: 0, queueMs: 0, pageExecutionState: stateFor(page).state })
    }
    const clampedTimeout = Math.min(EVAL_MAX_TIMEOUT_MS, Math.max(EVAL_MIN_TIMEOUT_MS, Math.trunc(timeoutMs) || 30_000))
    if (page.isClosed() || closedPages.has(page)) {
      return Promise.resolve({ ok: false, code: 'PAGE_CLOSED', error: 'The page was closed.', elapsedMs: 0, queueMs: 0, pageExecutionState: 'idle' })
    }
    const queue = stateFor(page)
    if (queue.state === 'timed_out_still_running' || queue.state === 'unresponsive') {
      return Promise.resolve({
        ok: false,
        code: queue.state === 'unresponsive' ? 'PAGE_UNRESPONSIVE' : 'EVAL_BUSY',
        error: queue.state === 'unresponsive' ? 'The page is unresponsive; reload the tab.' : 'The page is still executing a previous script; retry later.',
        elapsedMs: 0,
        queueMs: 0,
        pageExecutionState: queue.state,
      })
    }
    if (queue.active) {
      if (queue.queue.length >= EVAL_QUEUE_MAX_DEPTH) {
        return Promise.resolve({ ok: false, code: 'EVAL_QUEUE_FULL', error: `The page queue is full (${EVAL_QUEUE_MAX_DEPTH}).`, elapsedMs: 0, queueMs: 0, pageExecutionState: queue.state })
      }
      return new Promise<EvaluateOutcome>((resolve) => {
        const job: EvaluateJob = { script, timeoutMs: clampedTimeout, ...(input.signal ? { signal: input.signal } : {}), queuedAt: Date.now(), started: false, resolve }
        const onAbort = (): void => {
          const index = queue.queue.indexOf(job)
          if (index >= 0) queue.queue.splice(index, 1)
          if (!job.started) resolve({ ok: false, code: 'CANCELLED', error: 'The page script was cancelled before it started.', elapsedMs: 0, queueMs: Date.now() - job.queuedAt, pageExecutionState: queue.state })
        }
        if (input.signal) {
          if (input.signal.aborted) {
            onAbort()
            return
          }
          input.signal.addEventListener('abort', onAbort, { once: true })
        }
        queue.queue.push(job)
      })
    }
    return new Promise<EvaluateOutcome>((resolve) => {
      const job: EvaluateJob = { script, timeoutMs: clampedTimeout, ...(input.signal ? { signal: input.signal } : {}), queuedAt: Date.now(), started: false, resolve }
      queue.queue.push(job)
      drain(page, queue)
    })
  }

  function getPageExecutionState(page: Page): BrowserPageExecutionState {
    return stateFor(page).state
  }

  /** 标签重载/恢复后重置执行状态（未结束的异步脚本视为已放弃）。 */
  function resetPage(page: Page): void {
    const queue = stateFor(page)
    stopPoll(queue)
    queue.state = 'idle'
    failQueued(queue, 'CANCELLED', 'The page was reloaded; the queued script was cancelled.')
  }

  function disposePage(page: Page): void {
    const queue = queues.get(page)
    if (queue) {
      stopPoll(queue)
      failQueued(queue, 'PAGE_CLOSED', 'The page was closed.')
      queue.state = 'idle'
    }
    dropSession(page)
    closedPages.add(page)
    queues.delete(page)
  }

  return { execute, getPageExecutionState, resetPage, disposePage }
}

export type EvaluateExecutor = ReturnType<typeof createEvaluateExecutor>
