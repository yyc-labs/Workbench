import type { Locator, Page } from 'playwright-core'
import type { LocalAgentBrowserErrorCode } from '../../../../shared/browserAgent/types'
import { WAIT_DEFAULT_TIMEOUT_MS } from '../wait/constants'
import type { BrowserActionMarker, BrowserWaitInput, BrowserWaitResult, WaitCondition, WaitTarget } from '../wait/types'
import type { BrowserStep, BrowserStepTarget } from './schema'

const DEFAULT_ACTION_TIMEOUT_MS = 8_000
const SCROLL_AMOUNT = 600

/** 步骤层透传服务层的细码（REF_STALE / SNAPSHOT_* 等），否则模型按错误码分支重试会退化。 */
export type BrowserStepErrorCode = LocalAgentBrowserErrorCode | 'INVALID_ARGS'

export class BrowserStepError extends Error {
  constructor(
    public readonly code: BrowserStepErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface StepExecutionResult {
  action: string
  summary: string
  durationMs: number
  actionId?: string
  wait?: BrowserWaitResult
}

export interface StepsExecutionContext {
  page: Page
  snapshotId?: string
  timeoutMs: number
  maxSteps: number
  startedAt: number
  signal?: AbortSignal
  /** 用 snapshotId + ref 做节点身份校验并返回 Locator。 */
  resolveRef: (snapshotId: string, ref: string) => Promise<Locator>
  /** 非 ref 目标的统一解析（role/label/text/placeholder/selector）。 */
  resolveTarget: (target: WaitTarget) => Locator
  /** 统一走 URL 策略的导航。 */
  navigate: (url: string) => Promise<void>
  /** 有副作用的步骤执行前记录 Action Marker；返回的 marker 供后续 waitFor 使用。 */
  createMarker: (target?: WaitTarget) => Promise<BrowserActionMarker>
  /** 与 browser_wait_for 共用的等待引擎。 */
  runWait: (input: BrowserWaitInput) => Promise<BrowserWaitResult>
}

export interface StepsExecutionOutcome {
  ok: boolean
  finalUrl: string
  title: string
  steps: StepExecutionResult[]
  screenshots: Buffer[]
  failedStep?: number
  error?: string
  code?: BrowserStepErrorCode
}

function remainingMs(ctx: StepsExecutionContext): number {
  return ctx.timeoutMs - (Date.now() - ctx.startedAt)
}

function actionTimeout(ctx: StepsExecutionContext, step: BrowserStep): number {
  return Math.min(step.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS, Math.max(500, remainingMs(ctx)))
}

function hasRef(target: BrowserStep['target']): target is NonNullable<BrowserStep['target']> & { ref: string } {
  return Boolean(target?.ref)
}

export function stepTargetToWaitTarget(target: BrowserStepTarget | undefined): WaitTarget | undefined {
  if (!target) return undefined
  return {
    ...(target.ref ? { ref: target.ref } : {}),
    ...(target.selector ? { selector: target.selector } : {}),
    ...(target.role ? { role: target.role } : {}),
    ...(target.name ? { name: target.name } : {}),
    ...(target.label ? { label: target.label } : {}),
    ...(target.placeholder ? { placeholder: target.placeholder } : {}),
    ...(target.text ? { text: target.text } : {}),
    ...(target.exact !== undefined ? { exact: target.exact } : {}),
  }
}

async function locatorFor(ctx: StepsExecutionContext, step: BrowserStep): Promise<Locator> {
  const target = step.target
  if (!target) throw new BrowserStepError('INVALID_ARGS', `${step.action} needs a target.`)
  if (hasRef(target)) {
    if (!ctx.snapshotId) throw new BrowserStepError('INVALID_ARGS', 'Using a ref requires snapshotId (call browser_snapshot first).')
    return ctx.resolveRef(ctx.snapshotId, target.ref)
  }
  const waitTarget = stepTargetToWaitTarget(target)
  if (!waitTarget) throw new BrowserStepError('INVALID_ARGS', `${step.action} needs ref / role+name / label / text / placeholder / selector.`)
  return ctx.resolveTarget(waitTarget)
}

function waitConditionsForStep(step: BrowserStep): WaitCondition[] {
  if (step.conditions && step.conditions.length > 0) return step.conditions
  const target = stepTargetToWaitTarget(step.target)
  if (target) return [{ type: 'element', target, state: 'visible' }]
  if (step.text) return [{ type: 'text', match: 'contains', value: step.text }]
  throw new BrowserStepError('INVALID_ARGS', 'waitFor needs conditions, target or text.')
}

function waitFailure(result: BrowserWaitResult, total: number): BrowserStepError {
  const matched = result.matched.length
  const detail = result.unmatched.length > 0 ? ` (${result.unmatched.join(', ')})` : ''
  if (result.status === 'aborted') return new BrowserStepError('CANCELLED', 'The wait was cancelled.')
  if (result.status === 'condition_unreachable') return new BrowserStepError('ACTION_FAILED', `waitFor became unreachable after ${matched}/${total} condition(s)${detail}`)
  if (result.status === 'timeout') return new BrowserStepError('ACTION_TIMEOUT', `waitFor timed out after ${matched}/${total} condition(s)${detail}`)
  return new BrowserStepError('ACTION_FAILED', `waitFor ended with status ${result.status}${detail}`)
}

async function verifyWaitRefs(ctx: StepsExecutionContext, conditions: WaitCondition[]): Promise<void> {
  for (const condition of conditions) {
    const target = 'target' in condition ? condition.target : undefined
    if (!target?.ref || !ctx.snapshotId) continue
    await ctx.resolveRef(ctx.snapshotId, target.ref)
  }
}

export async function executeBrowserSteps(ctx: StepsExecutionContext, steps: readonly BrowserStep[]): Promise<StepsExecutionOutcome> {
  const results: StepExecutionResult[] = []
  const screenshots: Buffer[] = []
  let executed = 0
  let failedStep: number | undefined
  let error: string | undefined
  let code: BrowserStepErrorCode | undefined

  const runStep = async (step: BrowserStep, indexLabel: string): Promise<void> => {
    if (ctx.signal?.aborted) throw new BrowserStepError('CANCELLED', 'The browser_steps call was cancelled.')
    if (executed >= ctx.maxSteps) throw new BrowserStepError('ACTION_FAILED', `Step limit reached (${ctx.maxSteps}).`)
    if (remainingMs(ctx) <= 0) throw new BrowserStepError('ACTION_TIMEOUT', 'The browser_steps call timed out.')
    executed += 1
    const startedAt = Date.now()
    const timeout = actionTimeout(ctx, step)
    let summary = ''
    let actionId: string | undefined
    let waitResult: BrowserWaitResult | undefined

    if (step.action === 'repeat') {
      const times = Math.min(20, Math.max(1, step.times ?? 1))
      const children = step.steps ?? []
      for (let i = 0; i < times; i += 1) {
        for (const child of children) await runStep(child, `${indexLabel}.${i + 1}`)
      }
      results.push({ action: 'repeat', summary: `${times}×`, durationMs: Date.now() - startedAt })
      return
    }

    if (step.action === 'if') {
      const condition = step.target ? await locatorFor(ctx, step).then((locator) => locator.isVisible().catch(() => false)) : false
      const branch = condition ? (step.then ?? []) : (step.else ?? [])
      for (const child of branch) await runStep(child, indexLabel)
      results.push({ action: 'if', summary: condition ? 'then' : 'else', durationMs: Date.now() - startedAt })
      return
    }

    switch (step.action) {
      case 'click': {
        const locator = await locatorFor(ctx, step)
        if (!(await locator.isVisible().catch(() => false))) throw new BrowserStepError('TARGET_NOT_FOUND', `Target is not visible for click (${indexLabel}).`)
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        await locator.click({ timeout, clickCount: 1 })
        summary = 'clicked'
        break
      }
      case 'fill': {
        const locator = await locatorFor(ctx, step)
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        await locator.fill(step.value ?? '', { timeout })
        summary = `filled ${String((step.value ?? '').length)} chars`
        break
      }
      case 'press': {
        if (!step.key) throw new BrowserStepError('INVALID_ARGS', 'press needs key.')
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        if (step.target) await (await locatorFor(ctx, step)).press(step.key, { timeout })
        else await ctx.page.keyboard.press(step.key)
        summary = `pressed ${step.key}`
        break
      }
      case 'select': {
        const locator = await locatorFor(ctx, step)
        await locator.selectOption(step.values ?? (step.value ? [step.value] : []), { timeout })
        summary = 'selected'
        break
      }
      case 'hover': {
        await (await locatorFor(ctx, step)).hover({ timeout })
        summary = 'hovered'
        break
      }
      case 'scroll': {
        const direction = step.direction ?? 'down'
        const amount = Math.max(50, Math.min(10_000, step.amount ?? SCROLL_AMOUNT))
        if (direction === 'top') await ctx.page.evaluate(() => window.scrollTo(0, 0))
        else if (direction === 'bottom') await ctx.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        else await ctx.page.evaluate((delta) => window.scrollBy(0, delta), direction === 'up' ? -amount : amount)
        summary = `scrolled ${direction}`
        break
      }
      case 'waitFor': {
        const conditions = waitConditionsForStep(step)
        await verifyWaitRefs(ctx, conditions)
        const waitTimeout = Math.min(step.timeoutMs ?? WAIT_DEFAULT_TIMEOUT_MS, Math.max(500, remainingMs(ctx)))
        waitResult = await ctx.runWait({
          conditions,
          match: step.match === 'any' ? 'any' : 'all',
          timeoutMs: waitTimeout,
          includeTail: false,
          ...(ctx.snapshotId ? { snapshotId: ctx.snapshotId } : {}),
        })
        if (waitResult.status !== 'satisfied') {
          results.push({
            action: 'waitFor',
            summary: `${waitResult.status} (${waitResult.matched.length}/${conditions.length})`,
            durationMs: Date.now() - startedAt,
            wait: waitResult,
          })
          throw waitFailure(waitResult, conditions.length)
        }
        summary = `waited (${waitResult.matched.length}/${conditions.length})`
        break
      }
      case 'waitForURL': {
        if (!step.url) throw new BrowserStepError('INVALID_ARGS', 'waitForURL needs url.')
        await ctx.page.waitForURL(step.url, { timeout })
        summary = 'url reached'
        break
      }
      case 'assertVisible': {
        const locator = await locatorFor(ctx, step)
        if (!(await locator.isVisible().catch(() => false))) throw new BrowserStepError('TARGET_NOT_FOUND', `assertVisible failed (${indexLabel}).`)
        summary = 'visible'
        break
      }
      case 'assertText': {
        const locator = await locatorFor(ctx, step)
        const expected = step.text ?? step.value ?? ''
        const actual = (await locator.innerText().catch(() => '')) || (await locator.textContent().catch(() => '')) || ''
        if (expected && !actual.includes(expected)) throw new BrowserStepError('ACTION_FAILED', `assertText failed: expected "${expected}".`)
        summary = 'text matched'
        break
      }
      case 'screenshot': {
        if (screenshots.length >= 3) throw new BrowserStepError('ACTION_FAILED', 'Screenshot budget reached (3).')
        screenshots.push(await ctx.page.screenshot({ fullPage: false, animations: 'disabled', timeout }))
        summary = 'screenshot'
        break
      }
      case 'goto': {
        if (!step.url) throw new BrowserStepError('INVALID_ARGS', 'goto needs url.')
        actionId = (await ctx.createMarker(undefined)).actionId
        await ctx.navigate(step.url)
        summary = step.url
        break
      }
      default:
        throw new BrowserStepError('INVALID_ARGS', `Unsupported action: ${String(step.action)}`)
    }
    results.push({ action: step.action, summary, durationMs: Date.now() - startedAt, ...(actionId ? { actionId } : {}), ...(waitResult ? { wait: waitResult } : {}) })
  }

  let index = 0
  try {
    for (const step of steps) {
      index += 1
      await runStep(step, String(index))
    }
  } catch (caught) {
    failedStep = index
    if (caught instanceof BrowserStepError) {
      code = caught.code
      error = caught.message
    } else if (caught instanceof Error && caught.name === 'TimeoutError') {
      code = 'ACTION_TIMEOUT'
      error = caught.message
    } else {
      code = 'ACTION_FAILED'
      error = caught instanceof Error ? caught.message : String(caught)
    }
  }

  const finalUrl = ctx.page.url()
  const title = await ctx.page.title().catch(() => '')
  return { ok: !error, finalUrl, title, steps: results, screenshots, ...(failedStep !== undefined ? { failedStep } : {}), ...(error ? { error } : {}), ...(code ? { code } : {}) }
}
