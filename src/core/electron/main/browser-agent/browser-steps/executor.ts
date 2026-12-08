import type { Locator, Page } from 'playwright-core'
import type { BrowserStep } from './schema'

const DEFAULT_ACTION_TIMEOUT_MS = 8_000
const SCROLL_AMOUNT = 600

export type BrowserStepErrorCode = 'TARGET_NOT_FOUND' | 'STALE_REF' | 'INVALID_ARGS' | 'ACTION_TIMEOUT' | 'ACTION_FAILED'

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
}

export interface StepsExecutionContext {
  page: Page
  snapshotId?: string
  timeoutMs: number
  maxSteps: number
  startedAt: number
  /** 用 snapshotId + ref 做节点身份校验并返回 Locator。 */
  resolveRef: (snapshotId: string, ref: string) => Promise<Locator>
  /** 统一走 URL 策略的导航。 */
  navigate: (url: string) => Promise<void>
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

async function locatorFor(ctx: StepsExecutionContext, step: BrowserStep): Promise<Locator> {
  const target = step.target
  if (!target) throw new BrowserStepError('INVALID_ARGS', `${step.action} needs a target.`)
  if (hasRef(target)) {
    if (!ctx.snapshotId) throw new BrowserStepError('INVALID_ARGS', 'Using a ref requires snapshotId (call browser_snapshot first).')
    return ctx.resolveRef(ctx.snapshotId, target.ref)
  }
  const exact = target.exact === true
  if (target.role && target.name) return ctx.page.getByRole(target.role as Parameters<Page['getByRole']>[0], { name: target.name, exact }).first()
  if (target.label) return ctx.page.getByLabel(target.label, { exact }).first()
  if (target.placeholder) return ctx.page.getByPlaceholder(target.placeholder, { exact }).first()
  if (target.text) return ctx.page.getByText(target.text, { exact }).first()
  if (target.selector) return ctx.page.locator(target.selector).first()
  throw new BrowserStepError('INVALID_ARGS', `${step.action} needs ref / role+name / label / text / placeholder / selector.`)
}

export async function executeBrowserSteps(ctx: StepsExecutionContext, steps: readonly BrowserStep[]): Promise<StepsExecutionOutcome> {
  const results: StepExecutionResult[] = []
  const screenshots: Buffer[] = []
  let executed = 0
  let failedStep: number | undefined
  let error: string | undefined
  let code: BrowserStepErrorCode | undefined

  const runStep = async (step: BrowserStep, indexLabel: string): Promise<void> => {
    if (executed >= ctx.maxSteps) throw new BrowserStepError('ACTION_FAILED', `Step limit reached (${ctx.maxSteps}).`)
    if (remainingMs(ctx) <= 0) throw new BrowserStepError('ACTION_TIMEOUT', 'The browser_steps call timed out.')
    executed += 1
    const startedAt = Date.now()
    const timeout = actionTimeout(ctx, step)
    let summary = ''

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
        await locator.click({ timeout, clickCount: 1 })
        summary = 'clicked'
        break
      }
      case 'fill': {
        const locator = await locatorFor(ctx, step)
        await locator.fill(step.value ?? '', { timeout })
        summary = `filled ${String((step.value ?? '').length)} chars`
        break
      }
      case 'press': {
        if (!step.key) throw new BrowserStepError('INVALID_ARGS', 'press needs key.')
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
        if (step.target) await (await locatorFor(ctx, step)).waitFor({ state: 'visible', timeout })
        else if (step.text) await ctx.page.getByText(step.text, { exact: false }).first().waitFor({ state: 'visible', timeout })
        else throw new BrowserStepError('INVALID_ARGS', 'waitFor needs target or text.')
        summary = 'visible'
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
        await ctx.navigate(step.url)
        summary = step.url
        break
      }
      default:
        throw new BrowserStepError('INVALID_ARGS', `Unsupported action: ${String(step.action)}`)
    }
    results.push({ action: step.action, summary, durationMs: Date.now() - startedAt })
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
