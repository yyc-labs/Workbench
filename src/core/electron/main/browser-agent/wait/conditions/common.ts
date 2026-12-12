import type { BrowserActionMarker, BrowserWaitObserved, UnmatchedReason, WaitActivityProvider, WaitPage, WaitTarget } from '../types'

export interface ConditionContext {
  page: WaitPage
  activity: WaitActivityProvider
  now: number
  waitStartedAt: number
  urlAtStart: string
  tabId: string
  marker?: BrowserActionMarker
}

export interface ConditionResult {
  matched: boolean
  satisfiable: boolean
  reason?: UnmatchedReason
  /** 给模型的补充信息（例如「3 个匹配、0 个可见」），跟 reason 一起拼成 unmatched 字串。 */
  detail?: string
  observed?: Partial<BrowserWaitObserved>
}

export interface WaitConditionInstance {
  readonly type: string
  label(): string
  evaluate(ctx: ConditionContext): Promise<ConditionResult>
}

/** 目标签名：区分目标与整页（body）。 */
export function targetSignature(target: WaitTarget | undefined): string {
  if (!target) return '<body>'
  return JSON.stringify({
    ref: target.ref ?? '',
    selector: target.selector ?? '',
    role: target.role ?? '',
    name: target.name ?? '',
    label: target.label ?? '',
    placeholder: target.placeholder ?? '',
    text: target.text ?? '',
    exact: target.exact === true,
    frame: target.frame ?? [],
  })
}

/**
 * 文本指纹：长度 + 头 64 + 尾 256；小文本（< 8KB）直接全量比较。
 * 只看长度会漏掉等长替换。
 */
export function fingerprintText(text: string): string {
  if (text.length < 8 * 1024) return `${text.length}:${text}`
  return `${text.length}:${text.slice(0, 64)}:${text.slice(-256)}`
}

export function clipTail(text: string, max = 400): string {
  if (text.length <= max) return text
  return text.slice(-max)
}

export function sinceOrStart(activityAt: number | null, fallback: number): number {
  return activityAt !== null && activityAt > 0 ? activityAt : fallback
}
