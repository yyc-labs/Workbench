import type { ConditionContext, ConditionResult, WaitConditionInstance } from './conditions'
import { createCondition } from './conditions'
import { WAIT_TAIL_CHARS, WAIT_TICK_MS } from './constants'
import type { BrowserActionMarker, BrowserWaitInput, BrowserWaitResult, WaitActivityProvider, WaitPage, WaitTarget } from './types'

export interface RunWaitOptions {
  page: WaitPage
  activity: WaitActivityProvider
  tabId: string
  marker?: BrowserActionMarker
  signal?: AbortSignal
  /** 每次 tick 前刷新活动探针（DOM observer 绑定不可用时轮询）。 */
  onTick?: () => Promise<void>
  /** 等待期间系统休眠/恢复：仅在 observed 里标注。 */
  suspended?: () => boolean
}

interface EvaluatedCondition {
  instance: WaitConditionInstance
  result: ConditionResult
}

function formatUnmatched(entry: EvaluatedCondition): string {
  const label = entry.result.reason ? `${entry.instance.label()}:${entry.result.reason}` : entry.instance.label()
  return entry.result.detail ? `${label} (${entry.result.detail})` : label
}

/** includeTail 优先取文本类条件的目标；element/url 等条件的目标只是退路。 */
const TAIL_CONDITION_TYPES = new Set(['textStable', 'text', 'textLength'])

function tailTarget(conditions: BrowserWaitInput['conditions']): WaitTarget | undefined {
  const targeted = conditions.filter((condition) => 'target' in condition && condition.target)
  const textual = targeted.find((condition) => TAIL_CONDITION_TYPES.has(condition.type))
  const chosen = textual ?? targeted[0]
  return chosen && 'target' in chosen ? chosen.target : undefined
}

async function readTail(page: WaitPage, target: WaitTarget | undefined): Promise<string | undefined> {
  try {
    const snapshot = await page.readText(target)
    if (!snapshot?.exists || !snapshot.text) return undefined
    const text = snapshot.text
    return text.length > WAIT_TAIL_CHARS ? text.slice(-WAIT_TAIL_CHARS) : text
  } catch {
    return undefined
  }
}

/**
 * 等待条件与工具接口分离：`browser_wait_for` 与 `browser_steps.waitFor` 共用本实现。
 * `settled: true` 只表示声明的条件已满足，不代表业务成功；超时是正常结果。
 */
export async function runWait(input: BrowserWaitInput, options: RunWaitOptions): Promise<BrowserWaitResult> {
  const startedAt = Date.now()
  const urlAtStart = options.page.url()
  const conditions = input.conditions.map(createCondition)
  const activity = options.activity
  let lastEvaluated: EvaluatedCondition[] = []
  let lastSnapshot = activity.snapshot()
  let wake: (() => void) | null = null
  const onAbort = (): void => wake?.()
  const unsubscribe = activity.onActivity(() => wake?.())
  options.signal?.addEventListener('abort', onAbort, { once: true })

  const waitForTick = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(done, ms)
      function done(): void {
        clearTimeout(timer)
        wake = null
        resolve()
      }
      wake = done
    })

  const baseObserved = async (): Promise<BrowserWaitResult['observed']> => {
    const observed: BrowserWaitResult['observed'] = {}
    try {
      observed.url = options.page.url()
    } catch {
      // ignore
    }
    try {
      const title = await options.page.title()
      if (title) observed.title = title
    } catch {
      // ignore
    }
    try {
      observed.pageVisibility = await options.page.visibility()
    } catch {
      // ignore
    }
    try {
      const viewport = await options.page.viewport()
      if (viewport) observed.viewport = viewport
    } catch {
      // ignore
    }
    lastSnapshot = activity.snapshot()
    observed.network = {
      pendingCount: lastSnapshot.networkPending,
      quietForMs: lastSnapshot.lastNetworkActivityAt === null ? 0 : Date.now() - lastSnapshot.lastNetworkActivityAt,
      excludedPersistentCount: lastSnapshot.excludedPersistentCount,
    }
    observed.websocket = {
      openCount: lastSnapshot.websocketOpenCount,
      quietForMs: lastSnapshot.lastWebsocketFrameAt === null ? 0 : Date.now() - lastSnapshot.lastWebsocketFrameAt,
    }
    observed.dom = { quietForMs: lastSnapshot.lastDomChangeAt === null ? 0 : Date.now() - lastSnapshot.lastDomChangeAt }
    if (options.suspended?.()) observed.suspended = true
    return observed
  }

  const settle = async (status: BrowserWaitResult['status'], finishReason: BrowserWaitResult['finishReason'], extraUnmatched: string[] = []): Promise<BrowserWaitResult> => {
    unsubscribe()
    options.signal?.removeEventListener('abort', onAbort)
    const matched = lastEvaluated.filter((entry) => entry.result.matched).map((entry) => entry.instance.label())
    const unmatched = lastEvaluated
      .filter((entry) => !entry.result.matched)
      .map(formatUnmatched)
      .concat(extraUnmatched)
    const observed = await baseObserved()
    for (const entry of lastEvaluated) {
      if (entry.result.observed) Object.assign(observed, entry.result.observed)
    }
    if (input.includeTail) {
      const tail = await readTail(options.page, tailTarget(input.conditions))
      // 没读过文本就不编造：以前没有文本条件时也会写 `changed:true, length:0`，
      // 看起来像「文本变了但读到空」，实际上什么都没观测。
      if (observed.text || tail) {
        const textObserved = observed.text ?? { changed: Boolean(tail), length: tail?.length ?? 0, stableForMs: 0 }
        observed.text = { ...textObserved, ...(tail ? { tail } : {}) }
      }
    }
    return {
      status,
      settled: status === 'satisfied',
      elapsedMs: Date.now() - startedAt,
      matched,
      unmatched,
      ...(finishReason ? { finishReason } : {}),
      observed,
    }
  }

  if (options.signal?.aborted) return settle('aborted', 'aborted')
  if (options.page.isClosed()) return settle('page_closed', 'page_closed')

  try {
    for (;;) {
      if (options.signal?.aborted) return await settle('aborted', 'aborted')
      if (options.page.isClosed()) return await settle('page_closed', 'page_closed')
      if (options.onTick) await options.onTick().catch(() => undefined)

      const now = Date.now()
      const context: ConditionContext = {
        page: options.page,
        activity,
        now,
        waitStartedAt: startedAt,
        urlAtStart,
        tabId: options.tabId,
        ...(options.marker ? { marker: options.marker } : {}),
      }
      lastEvaluated = await Promise.all(
        conditions.map(async (instance) => {
          try {
            return { instance, result: await instance.evaluate(context) }
          } catch {
            // 单次评估失败按“尚未满足”处理；页面关闭/取消在下一轮统一收口。
            return { instance, result: { matched: false, satisfiable: true } as ConditionResult }
          }
        }),
      )

      const satisfiable = lastEvaluated.filter((entry) => entry.result.satisfiable)
      const matchedCount = lastEvaluated.filter((entry) => entry.result.matched).length
      if (input.match === 'all') {
        if (matchedCount === lastEvaluated.length) return await settle('satisfied', undefined)
        if (satisfiable.length < lastEvaluated.length) return await settle('condition_unreachable', 'condition_unreachable')
      } else {
        if (matchedCount > 0) return await settle('satisfied', undefined)
        if (satisfiable.length === 0) return await settle('condition_unreachable', 'condition_unreachable')
      }

      if (Date.now() - startedAt >= input.timeoutMs) {
        const visibility = await options.page.visibility().catch(() => 'visible' as const)
        return await settle('timeout', 'deadline', visibility === 'hidden' ? ['page_hidden'] : [])
      }

      await waitForTick(WAIT_TICK_MS)
    }
  } finally {
    unsubscribe()
    options.signal?.removeEventListener('abort', onAbort)
  }
}
