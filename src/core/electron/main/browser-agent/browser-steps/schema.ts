/** 结构化步骤 DSL：默认自动化入口，由宿主解释执行，不跑模型代码。 */

import { normalizeWaitCondition } from '../wait/schema'
import type { WaitCondition } from '../wait/types'

export type BrowserStepAction = 'click' | 'fill' | 'fillFields' | 'press' | 'select' | 'hover' | 'scroll' | 'upload' | 'waitFor' | 'waitForURL' | 'assertVisible' | 'assertText' | 'screenshot' | 'goto' | 'repeat' | 'if'

export interface BrowserStepTarget {
  /** 必须搭配 snapshotId，走节点身份校验。 */
  ref?: string
  role?: string
  name?: string
  label?: string
  text?: string
  placeholder?: string
  selector?: string
  /** Playwright XPath（不用写 xpath= 前缀）。 */
  xpath?: string
  exact?: boolean
  /** 跳过可操作性检查（被浮层遮挡、零尺寸输入框）：给合成点击/直接设值留的退路。 */
  force?: boolean
}

/**
 * fillFields 的一个字段：目标 + 要写入的文本。表单读模型（`mode:"form"`）读出来以后，
 * 一次调用就能按 label/ref 把整张表填完，不必为每个输入框写一步 fill。
 */
export interface BrowserStepField {
  target: BrowserStepTarget
  value: string
}

export interface BrowserStep {
  action: BrowserStepAction
  target?: BrowserStepTarget
  value?: string
  values?: string[]
  /** fillFields：要批量填写的字段（每个字段算一次动作，占 maxSteps 预算）。 */
  fields?: BrowserStepField[]
  key?: string
  direction?: 'up' | 'down' | 'top' | 'bottom'
  amount?: number
  /** scroll + target：滚动到该元素；align 控制停在视口哪个位置。 */
  align?: 'start' | 'center' | 'end'
  text?: string
  url?: string
  /** upload：要上传的本机文件（项目内相对路径或绝对路径）。 */
  files?: string[]
  /** 步骤级 force，等价于 target.force。 */
  force?: boolean
  timeoutMs?: number
  /** waitFor：与 browser_wait_for 相同条件的子集；缺省回退 target / text。 */
  conditions?: WaitCondition[]
  match?: 'all' | 'any'
  /** 步骤声明的副作用等级（0–3）；宿主检测可能提升。 */
  sideEffects?: 0 | 1 | 2 | 3
  /** repeat：子步骤与次数。 */
  steps?: BrowserStep[]
  times?: number
  /** if：then / else 子步骤。 */
  then?: BrowserStep[]
  else?: BrowserStep[]
}

export interface BrowserStepsLimits {
  timeoutMs: number
  maxSteps: number
}

export interface BrowserStepsInput {
  steps: BrowserStep[]
  snapshotId?: string
  limits: BrowserStepsLimits
}

export const DEFAULT_STEPS_LIMITS: BrowserStepsLimits = { timeoutMs: 30_000, maxSteps: 50 }
export const MAX_STEPS_TIMEOUT_MS = 120_000
export const MAX_STEPS_COUNT = 200
export const MAX_UPLOAD_FILES = 5
export const MAX_STEP_FIELDS = 20

const STEP_ACTIONS = new Set<BrowserStepAction>(['click', 'fill', 'fillFields', 'press', 'select', 'hover', 'scroll', 'upload', 'waitFor', 'waitForURL', 'assertVisible', 'assertText', 'screenshot', 'goto', 'repeat', 'if'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeTarget(value: unknown): BrowserStepTarget | undefined {
  if (!isRecord(value)) return undefined
  const target: BrowserStepTarget = {}
  for (const key of ['ref', 'role', 'name', 'label', 'text', 'placeholder', 'selector', 'xpath'] as const) {
    if (typeof value[key] === 'string' && (value[key] as string).trim()) target[key] = (value[key] as string).trim()
  }
  if (typeof value.exact === 'boolean') target.exact = value.exact
  if (typeof value.force === 'boolean') target.force = value.force
  return Object.keys(target).length > 0 ? target : undefined
}

function normalizeStep(value: unknown, depth: number): BrowserStep | null {
  if (!isRecord(value) || depth > 3) return null
  const action = typeof value.action === 'string' && STEP_ACTIONS.has(value.action as BrowserStepAction) ? (value.action as BrowserStepAction) : null
  if (!action) return null
  const step: BrowserStep = { action }
  const target = normalizeTarget(value.target)
  if (target) step.target = target
  if (typeof value.value === 'string') step.value = value.value
  if (Array.isArray(value.values)) step.values = value.values.filter((item): item is string => typeof item === 'string')
  if (Array.isArray(value.fields)) {
    // 逐个字段自己解析目标：没有 target 的条目直接跳过（宁少填一个，也不要猜它指哪）。
    const fields: BrowserStepField[] = []
    for (const raw of value.fields.slice(0, MAX_STEP_FIELDS)) {
      if (!isRecord(raw)) continue
      const fieldTarget = normalizeTarget(raw.target)
      if (!fieldTarget) continue
      fields.push({ target: fieldTarget, value: typeof raw.value === 'string' ? raw.value : '' })
    }
    if (fields.length > 0) step.fields = fields
  }
  if (typeof value.key === 'string') step.key = value.key
  if (value.direction === 'up' || value.direction === 'down' || value.direction === 'top' || value.direction === 'bottom') step.direction = value.direction
  if (value.align === 'start' || value.align === 'center' || value.align === 'end') step.align = value.align
  if (Number.isFinite(Number(value.amount))) step.amount = Math.trunc(Number(value.amount))
  if (typeof value.text === 'string') step.text = value.text
  if (typeof value.url === 'string') step.url = value.url
  if (Array.isArray(value.files)) {
    const files = value.files.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, MAX_UPLOAD_FILES)
    if (files.length > 0) step.files = files
  }
  if (typeof value.force === 'boolean') step.force = value.force
  if (Number.isFinite(Number(value.timeoutMs))) step.timeoutMs = Math.trunc(Number(value.timeoutMs))
  if (Array.isArray(value.conditions)) {
    const timeout = Number.isFinite(Number(value.timeoutMs)) ? Math.trunc(Number(value.timeoutMs)) : DEFAULT_STEPS_LIMITS.timeoutMs
    const conditions: WaitCondition[] = []
    for (const raw of value.conditions.slice(0, 8)) {
      const normalized = normalizeWaitCondition(raw, timeout)
      if (!normalized.ok) return null
      conditions.push(normalized.condition)
    }
    if (conditions.length > 0) step.conditions = conditions
    if (value.match === 'any' || value.match === 'all') step.match = value.match
  }
  if (value.sideEffects === 0 || value.sideEffects === 1 || value.sideEffects === 2 || value.sideEffects === 3) step.sideEffects = value.sideEffects
  if (Array.isArray(value.steps)) step.steps = value.steps.map((item) => normalizeStep(item, depth + 1)).filter((item): item is BrowserStep => Boolean(item))
  if (Array.isArray(value.then)) step.then = value.then.map((item) => normalizeStep(item, depth + 1)).filter((item): item is BrowserStep => Boolean(item))
  if (Array.isArray(value.else)) step.else = value.else.map((item) => normalizeStep(item, depth + 1)).filter((item): item is BrowserStep => Boolean(item))
  if (Number.isFinite(Number(value.times))) step.times = Math.min(20, Math.max(1, Math.trunc(Number(value.times))))
  return step
}

export function normalizeBrowserStepsInput(value: unknown): BrowserStepsInput | null {
  if (!isRecord(value) || !Array.isArray(value.steps)) return null
  const steps = value.steps.map((item) => normalizeStep(item, 0)).filter((item): item is BrowserStep => Boolean(item))
  if (steps.length === 0) return null
  const limits = isRecord(value.limits) ? value.limits : {}
  return {
    steps,
    ...(typeof value.snapshotId === 'string' && value.snapshotId.trim() ? { snapshotId: value.snapshotId.trim() } : {}),
    limits: {
      timeoutMs: Math.min(MAX_STEPS_TIMEOUT_MS, Math.max(1_000, Number(limits.timeoutMs) || DEFAULT_STEPS_LIMITS.timeoutMs)),
      maxSteps: Math.min(MAX_STEPS_COUNT, Math.max(1, Math.trunc(Number(limits.maxSteps) || DEFAULT_STEPS_LIMITS.maxSteps))),
    },
  }
}

/** 展开 repeat/if 之前先做一次粗略计数，避免嵌套把步数炸开。 */
export function countStepNodes(steps: readonly BrowserStep[]): number {
  let count = 0
  for (const step of steps) {
    count += 1
    // fillFields 的每个字段都是一次动作（executor 也跟着逐个计数）：整步算一个会把 maxSteps 预算算虚。
    if (step.fields) count += Math.max(0, step.fields.length - 1)
    if (step.steps) count += countStepNodes(step.steps) * (step.times ?? 1)
    if (step.then) count += countStepNodes(step.then)
    if (step.else) count += countStepNodes(step.else)
  }
  return count
}
