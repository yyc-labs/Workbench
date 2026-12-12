import { statSync } from 'node:fs'
import type { Locator, Page } from 'playwright-core'
import type { LocalAgentBrowserErrorCode } from '../../../../shared/browserAgent/types'
import { clickWithNoChangeFallback, describeClickRetry } from '../click-effect'
import { cleanErrorMessage } from '../error-text'
import type { InteractionSignature } from '../snapshot-types'
import { WAIT_DEFAULT_TIMEOUT_MS } from '../wait/constants'
import type { BrowserActionMarker, BrowserWaitInput, BrowserWaitResult, WaitCondition, WaitTarget } from '../wait/types'
import type { BrowserStep, BrowserStepTarget } from './schema'

const DEFAULT_ACTION_TIMEOUT_MS = 8_000
const SCROLL_AMOUNT = 600

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0KB'
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`
}

/** 本机解析出的上传文件 → 名字 + 大小：页面把原生 input 清空时，回执只能靠这份本地信息。 */
function describeLocalUploadFiles(paths: readonly string[]): { name: string; size: number }[] {
  return paths.map((filePath) => {
    const name = filePath.split(/[\\/]/).pop() || filePath
    try {
      return { name, size: statSync(filePath).size }
    } catch {
      return { name, size: 0 }
    }
  })
}

/**
 * accept 只是提示，不是页面自己的拦：上传后没反应时，这条能帮模型分辨
 * 「文件选错了」还是「页面还在解析」。
 */
function acceptWarning(accept: string, files: readonly { name: string }[]): string {
  const rules = accept
    .split(',')
    .map((rule) => rule.trim().toLowerCase())
    .filter(Boolean)
  if (rules.length === 0 || files.length === 0) return ''
  const rejected = files.filter((file) => {
    const lower = file.name.toLowerCase()
    const dot = lower.lastIndexOf('.')
    const ext = dot >= 0 ? lower.slice(dot) : ''
    return !rules.some((rule) => (rule.startsWith('.') ? rule === ext : rule.endsWith('/*') ? true : lower.endsWith(rule.split('/')[1] ?? '')))
  })
  return rejected.length > 0 ? ` · accept mismatch: ${rejected.map((file) => file.name).join(', ')} not in ${accept}` : ''
}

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
  /** 非 ref 目标的统一解析（role/label/text/placeholder/selector/xpath）。 */
  resolveTarget: (target: WaitTarget, options?: { allowHidden?: boolean }) => Locator
  /** 目标短名（用于摘要里的 `clicked "学历类型"`）；拿不到返回空串。 */
  describeTarget: (locator: Locator) => Promise<string>
  /** 点击：带可操作性失败的退路（force 合成点击 → JS click）。position 给「换祖先容器再点一次」用。 */
  click: (locator: Locator, options: { timeout: number; clickCount?: number; force?: boolean; position?: { x: number; y: number } }) => Promise<void>
  /** 输入：带原生 setter 退路（受控表单/被遮挡的伪输入框）。 */
  fill: (locator: Locator, text: string, options?: { timeout?: number; force?: boolean }) => Promise<void>
  /** upload：把本机文件解析成 Playwright 可用的绝对路径（项目内相对路径或绝对路径）。 */
  resolveUploadFiles: (files: readonly string[]) => Promise<string[]>
  /** 统一走 URL 策略的导航。 */
  navigate: (url: string) => Promise<void>
  /** 有副作用的步骤执行前记录 Action Marker；返回的 marker 供后续 waitFor 使用。 */
  createMarker: (target?: WaitTarget) => Promise<BrowserActionMarker>
  /** 与 browser_wait_for 共用的等待引擎。 */
  runWait: (input: BrowserWaitInput) => Promise<BrowserWaitResult>
  /** 交互签名：点击前后各采一次，用差值解释「这次点击改变了什么」。 */
  interactionSignature: () => Promise<InteractionSignature | null>
  /** 滚动页面（自动识别真正的滚动容器），返回一行说明。 */
  scrollDocument: (options: { direction: 'up' | 'down' | 'top' | 'bottom'; amount: number }) => Promise<string>
  /** 滚动到元素（align 控制停在视口位置）。 */
  scrollToElement: (locator: Locator, align: 'start' | 'center' | 'end', timeoutMs: number) => Promise<void>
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
    ...(target.xpath ? { xpath: target.xpath } : {}),
    ...(target.role ? { role: target.role } : {}),
    ...(target.name ? { name: target.name } : {}),
    ...(target.label ? { label: target.label } : {}),
    ...(target.placeholder ? { placeholder: target.placeholder } : {}),
    ...(target.text ? { text: target.text } : {}),
    ...(target.exact !== undefined ? { exact: target.exact } : {}),
  }
}

function stepForce(step: BrowserStep): boolean {
  return step.force === true || step.target?.force === true
}

async function locatorFor(ctx: StepsExecutionContext, action: string, target: BrowserStepTarget | undefined, options: { allowHidden?: boolean } = {}): Promise<Locator> {
  if (!target) throw new BrowserStepError('INVALID_ARGS', `${action} needs a target.`)
  if (hasRef(target)) {
    if (!ctx.snapshotId) throw new BrowserStepError('INVALID_ARGS', 'Using a ref requires snapshotId (call browser_snapshot first).')
    return ctx.resolveRef(ctx.snapshotId, target.ref)
  }
  const waitTarget = stepTargetToWaitTarget(target)
  if (!waitTarget) throw new BrowserStepError('INVALID_ARGS', `${action} needs ref / selector / xpath / role+name / label / text / placeholder.`)
  return ctx.resolveTarget(waitTarget, options)
}

/** 摘要里的目标名：`clicked "学历类型" · …`；拿不到名字时直接空串。 */
async function targetLabel(ctx: StepsExecutionContext, locator: Locator): Promise<string> {
  const label = await ctx.describeTarget(locator).catch(() => '')
  const clean = label.replace(/\s+/g, ' ').trim()
  return clean ? ` "${clean}"` : ''
}

/**
 * 上传目标下沉到真正的 `input[type=file]`：美化过的上传框（`span[role=button]` 里包一个隐藏 input）
 * 才是模型的自然目标，直接拿外层容器去 setInputFiles 会报「Node is not an <input>」。
 * 同时隐藏 input 本来就是常态，所以 upload 不走「可见优先」。
 */
async function fileInputFor(locator: Locator, stepLabel: string, timeout: number): Promise<Locator> {
  const matches = await locator.count().catch(() => 0)
  if (matches === 0) throw new BrowserStepError('TARGET_NOT_FOUND', `No element matched the upload target (step ${stepLabel}); point at input[type="file"] or its upload box.`)
  const shape = await locator
    .evaluate(
      (element) => {
        const el = element as Element
        return {
          isFile: el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'file',
          nested: Boolean(el.querySelector?.('input[type="file"]')),
        }
      },
      undefined,
      { timeout },
    )
    .catch(() => null)
  if (shape?.isFile) return locator
  if (shape?.nested) return locator.locator('input[type="file"]').first()
  throw new BrowserStepError('TARGET_NOT_FOUND', `The upload target (step ${stepLabel}) is not a file input and contains none; pass a selector like input[type="file"].`)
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
      const condition = step.target ? await locatorFor(ctx, step.action, step.target).then((locator) => locator.isVisible().catch(() => false)) : false
      const branch = condition ? (step.then ?? []) : (step.else ?? [])
      for (const child of branch) await runStep(child, indexLabel)
      results.push({ action: 'if', summary: condition ? 'then' : 'else', durationMs: Date.now() - startedAt })
      return
    }

    switch (step.action) {
      case 'click': {
        const locator = await locatorFor(ctx, step.action, step.target)
        const force = stepForce(step)
        if (!force) {
          // 定位本来就是可见优先，所以「0 匹配」和「匹配到但不可见」的下一步完全不同：
          // 前者要改 selector / 先 waitFor，后者才该 force 或等它显形。
          if ((await locator.count().catch(() => 0)) === 0) {
            // `locateVisible` 是 `all.filter({visible}).first()`：隐藏匹配在它上面也数 0 个，
            // 所以 0 命中要再问一次「有没有隐藏的匹配」，否则隐藏模板 / 隐藏 file input
            // 会被误报成「选择器没命中」。
            const hidden = await locatorFor(ctx, step.action, step.target, { allowHidden: true })
              .then((any) => any.count())
              .catch(() => 0)
            if (hidden === 0) {
              throw new BrowserStepError('TARGET_NOT_FOUND', `Nothing matched the click target (step ${indexLabel}); check the selector or waitFor it first.`)
            }
            throw new BrowserStepError('ACTION_FAILED', `Target is not visible for click (step ${indexLabel}); it exists but is hidden or zero-size — pass force:true to click it anyway.`)
          }
          // 到这里仍不可见就是真的不可见（隐藏模板 / 零尺寸 / display:none）。
          if (!(await locator.isVisible().catch(() => false))) {
            throw new BrowserStepError('ACTION_FAILED', `Target is not visible for click (step ${indexLabel}); pass force:true to click it anyway.`)
          }
        }
        const label = await targetLabel(ctx, locator)
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        const before = await ctx.interactionSignature()
        // 无可见变化时自动「同目标重试 → 换祖先容器」：实测里 8–9s 的首点无效，隔 344ms 再点就成。
        const clicked = await clickWithNoChangeFallback(before, locator, {
          timeoutMs: timeout,
          clickCount: 1,
          ...(force ? { force: true } : {}),
          remainingMs: remainingMs(ctx),
          click: ctx.click,
          signature: ctx.interactionSignature,
        })
        // 没有任何可见变化时不啰唈；真做了兜底才补一句，否则每一步 click 都缀一句。
        const effectNote = clicked.effect && clicked.effect !== 'no visible change' ? ` · ${clicked.effect}` : ''
        const retryNote = describeClickRetry(clicked)
        summary = `clicked${label}${force ? ' (force)' : ''}${effectNote}${retryNote ? ` ${retryNote}` : ''}`
        break
      }
      case 'fill': {
        const locator = await locatorFor(ctx, step.action, step.target)
        const force = stepForce(step)
        const label = await targetLabel(ctx, locator)
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        await ctx.fill(locator, step.value ?? '', { timeout, ...(force ? { force: true } : {}) })
        summary = `filled${label} ${String((step.value ?? '').length)} chars${force ? ' (force)' : ''}`
        break
      }
      case 'fillFields': {
        // 表单读模型（mode="form"）读出整张表后，一次调用就能按 label/ref 批量写值。
        // 每个字段算一次动作（与 countStepNodes 口径一致），失败时要说清「谁失败、前面填了什么」。
        const fields = step.fields ?? []
        if (fields.length === 0) throw new BrowserStepError('INVALID_ARGS', 'fillFields needs fields: [{ target, value }].')
        actionId = (await ctx.createMarker(undefined)).actionId
        const done: string[] = []
        for (let index = 0; index < fields.length; index += 1) {
          if (ctx.signal?.aborted) throw new BrowserStepError('CANCELLED', 'The browser_steps call was cancelled.')
          if (executed >= ctx.maxSteps) throw new BrowserStepError('ACTION_FAILED', `Step limit reached (${ctx.maxSteps}) after filling ${done.length} field(s).`)
          if (remainingMs(ctx) <= 0) throw new BrowserStepError('ACTION_TIMEOUT', `fillFields timed out after filling ${done.length} field(s).`)
          if (index > 0) executed += 1
          const field = fields[index]
          const fieldTimeout = Math.min(timeout, Math.max(500, remainingMs(ctx)))
          const fieldForce = step.force === true || field.target.force === true
          const locator = await locatorFor(ctx, 'fillFields', field.target)
          // 先快判 0 匹配：不然会等满 8s 再回一段 Playwright 的等待日志（批量里每个字段都这么烧一次更贵）。
          if ((await locator.count().catch(() => 0)) === 0) {
            const hidden = await locatorFor(ctx, 'fillFields', field.target, { allowHidden: true })
              .then((any) => any.count())
              .catch(() => -1)
            const already = done.length > 0 ? ` · already filled: ${done.join(', ')}` : ''
            // hidden < 0 表示连探测都没跑起来（定位本身炸了），按「没命中」报，不要编一个原因。
            if (hidden === 0 || hidden < 0) {
              throw new BrowserStepError('TARGET_NOT_FOUND', `fillFields failed at field ${index + 1}/${fields.length}: nothing matched this field's target; check the selector or waitFor it first.${already}`)
            }
            throw new BrowserStepError('ACTION_FAILED', `fillFields failed at field ${index + 1}/${fields.length}: the target is hidden or zero-size; pass force:true to write into it anyway.${already}`)
          }
          const name = await targetLabel(ctx, locator)
          const shown = name.trim()
          try {
            await ctx.fill(locator, field.value, { timeout: fieldTimeout, ...(fieldForce ? { force: true } : {}) })
          } catch (caught) {
            const reason = caught instanceof Error ? caught.message : String(caught)
            const already = done.length > 0 ? ` · already filled: ${done.join(', ')}` : ''
            const code = caught instanceof BrowserStepError ? caught.code : 'ACTION_FAILED'
            throw new BrowserStepError(code, `fillFields failed at field ${index + 1}/${fields.length}${name}: ${reason}${already}`)
          }
          done.push(`${shown ? `${shown} ` : ''}${field.value.length} chars`)
        }
        summary = `filled ${done.length} field(s): ${done.join(' · ')}`
        break
      }
      case 'press': {
        if (!step.key) throw new BrowserStepError('INVALID_ARGS', 'press needs key.')
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        if (step.target) {
          const locator = await locatorFor(ctx, step.action, step.target)
          const label = await targetLabel(ctx, locator)
          await locator.press(step.key, { timeout })
          summary = `pressed ${step.key}${label}`
        } else {
          await ctx.page.keyboard.press(step.key)
          summary = `pressed ${step.key}`
        }
        break
      }
      case 'select': {
        const locator = await locatorFor(ctx, step.action, step.target)
        const label = await targetLabel(ctx, locator)
        await locator.selectOption(step.values ?? (step.value ? [step.value] : []), { timeout, ...(stepForce(step) ? { force: true } : {}) })
        summary = `selected${label}`
        break
      }
      case 'hover': {
        const locator = await locatorFor(ctx, step.action, step.target)
        const label = await targetLabel(ctx, locator)
        await locator.hover({ timeout, ...(stepForce(step) ? { force: true } : {}) })
        summary = `hovered${label}`
        break
      }
      case 'upload': {
        // 文件输入框几乎总是隐藏的（跑美化上传框），所以 upload 不走可见优先。
        const locator = await locatorFor(ctx, step.action, step.target, { allowHidden: true })
        const files = step.files ?? (step.value ? [step.value] : [])
        if (files.length === 0) throw new BrowserStepError('INVALID_ARGS', 'upload needs files (project-relative or absolute paths).')
        const label = await targetLabel(ctx, locator)
        actionId = (await ctx.createMarker(stepTargetToWaitTarget(step.target))).actionId
        const input = await fileInputFor(locator, indexLabel, timeout)
        const resolved = await ctx.resolveUploadFiles(files)
        await input.setInputFiles(resolved, { timeout })
        // 回带页面实际收到的文件：没有这条，模型无法区分「没选中文件」和「页面还在解析」。
        const info = await input
          .evaluate((element) => {
            const input = element as HTMLInputElement
            return {
              accept: input.getAttribute('accept') || '',
              multiple: input.multiple,
              files: Array.from(input.files ?? []).map((file) => ({ name: file.name, size: file.size })),
            }
          })
          .catch(() => null)
        // 不少上传框拿到文件后会把原生 input 的 value 清掉（ByteDance 的 atsx-upload 就是），
        // 此时 input.files 已经空了。回执不能因此退化成只说「1 file(s)」：
        // 用本机解析到的路径补名字/大小，并说明是页面接管了（否则模型会以为没选中文件）。
        const received = info?.files ?? []
        const cleared = info !== null && received.length === 0 && resolved.length > 0
        const listed = received.length > 0 ? received : describeLocalUploadFiles(resolved)
        const clearedNote = cleared ? ' · input cleared by the page after change (it already read the file)' : ''
        const names = listed.map((file) => `${file.name} (${formatBytes(file.size)})`).join(', ')
        const single = info && !info.multiple && resolved.length > 1 ? ' · input is single-file: only the last one sticks' : ''
        summary = `uploaded${label} ${resolved.length} file(s)${names ? `: ${names}` : ''}${info ? acceptWarning(info.accept, listed) : ''}${single}${clearedNote}`
        break
      }
      case 'scroll': {
        const direction = step.direction ?? 'down'
        const amount = Math.max(50, Math.min(10_000, step.amount ?? SCROLL_AMOUNT))
        if (step.target) {
          const align = step.align ?? 'center'
          const locator = await locatorFor(ctx, step.action, step.target)
          // 不要直接把定位丢给 Playwright：目标不存在时它会等满页面默认 30s，并抛一段带
          // 内部 locator 表示的原文。先快判一次，失败立即可读。
          if ((await locator.count().catch(() => 0)) === 0) {
            throw new BrowserStepError('TARGET_NOT_FOUND', `Nothing matched the scroll target (step ${indexLabel}); check the selector or waitFor it first.`)
          }
          const label = await targetLabel(ctx, locator)
          await ctx.scrollToElement(locator, align, timeout)
          summary = `scrolled to element${label} (align ${align})`
        } else {
          const note = await ctx.scrollDocument({ direction, amount })
          summary = `scrolled ${direction}${note ? ` · ${note}` : ''}`
        }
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
        const locator = await locatorFor(ctx, step.action, step.target)
        if (!(await locator.isVisible().catch(() => false))) throw new BrowserStepError('ACTION_FAILED', `assertVisible failed (step ${indexLabel}): the target is not visible.`)
        summary = 'visible'
        break
      }
      case 'assertText': {
        const locator = await locatorFor(ctx, step.action, step.target)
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
      error = cleanErrorMessage(caught.message)
    } else if (caught instanceof Error && caught.name === 'TimeoutError') {
      code = 'ACTION_TIMEOUT'
      // Playwright 原文带 ANSI 高亮和内部 locator 表示，进工具结果会变成乱码。
      error = cleanErrorMessage(`${caught.message}\n(tip: pass an explicit target or a larger timeoutMs)`)
    } else {
      code = 'ACTION_FAILED'
      error = cleanErrorMessage(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const finalUrl = ctx.page.url()
  const title = await ctx.page.title().catch(() => '')
  return { ok: !error, finalUrl, title, steps: results, screenshots, ...(failedStep !== undefined ? { failedStep } : {}), ...(error ? { error } : {}), ...(code ? { code } : {}) }
}
