import type { UnmatchedReason, WaitTarget } from '../types'
import type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'
import { fingerprintText, targetSignature } from './common'

/**
 * 文本稳定：指纹 + 基线 + 可选活动门槛。
 * - requireActivity=true 时，目标必须先偏离基线一次，才开始累计 stableMs；
 *   startTimeoutMs 内一次都没变 → no_activity（all 模式下整次等待提前结束）。
 * - 基线优先使用 Action Marker 的“操作前基线”，解决点击后才等待的竞态。
 */
export class TextStableCondition implements WaitConditionInstance {
  readonly type = 'textStable'
  private lastFingerprint: string | null = null
  private baselineFingerprint: string | null | undefined
  private seenActivity = false
  private lastChangeAt: number | null = null
  private bodyChecked = false

  constructor(
    private readonly target: WaitTarget | undefined,
    private readonly stableMs: number,
    private readonly requireActivity: boolean,
    private readonly startTimeoutMs: number,
  ) {}

  label(): string {
    return 'textStable'
  }

  private resolveBaseline(ctx: ConditionContext, currentFingerprint: string): string | null {
    if (this.baselineFingerprint !== undefined) return this.baselineFingerprint
    if (!this.requireActivity) {
      this.baselineFingerprint = null
      return null
    }
    const targetBaseline = ctx.marker?.textBaselines?.[targetSignature(this.target)]
    if (targetBaseline !== undefined) {
      this.baselineFingerprint = targetBaseline
      return targetBaseline
    }
    // marker 只记录了操作本身的文本基线；没有该目标时以等待开始时的文本为基线，
    // “操作与等待之间内容已到达”另由整页文本对比判定（见 evaluate）。
    this.baselineFingerprint = currentFingerprint
    return currentFingerprint
  }

  /** 目标不在 marker 基线里时，用操作前整页文本判断内容是否在等待开始前就已经到达。 */
  private async detectLateBaselineActivity(ctx: ConditionContext): Promise<void> {
    if (!ctx.marker || this.bodyChecked) return
    this.bodyChecked = true
    if (ctx.marker.textBaselines?.[targetSignature(this.target)] !== undefined) return
    const body = await ctx.page.readText(undefined)
    if (body?.exists && fingerprintText(body.text) !== ctx.marker.bodyTextBaseline) {
      this.seenActivity = true
      this.lastChangeAt = ctx.now
    }
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const snapshot = await ctx.page.readText(this.target)
    if (!snapshot?.exists) {
      const reason: UnmatchedReason = this.target?.ref ? 'ref_lost' : 'not_found'
      return { matched: false, satisfiable: !this.target?.ref, reason }
    }
    const text = snapshot.text
    const fingerprint = fingerprintText(text)
    const baseline = this.resolveBaseline(ctx, fingerprint)
    if (this.lastFingerprint !== null && this.lastFingerprint !== fingerprint) {
      this.seenActivity = true
      this.lastChangeAt = ctx.now
    }
    this.lastFingerprint = fingerprint

    if (this.requireActivity) {
      if (!this.seenActivity && baseline !== null && fingerprint !== baseline) {
        this.seenActivity = true
        this.lastChangeAt = ctx.now
      }
      if (!this.seenActivity) await this.detectLateBaselineActivity(ctx)
      if (!this.seenActivity) {
        if (ctx.now - ctx.waitStartedAt >= this.startTimeoutMs) {
          return { matched: false, satisfiable: false, reason: 'no_activity', observed: { text: { changed: false, length: text.length, stableForMs: 0 } } }
        }
        return { matched: false, satisfiable: true }
      }
    } else if (this.lastChangeAt === null) {
      this.lastChangeAt = ctx.waitStartedAt
    }

    const stableForMs = ctx.now - (this.lastChangeAt ?? ctx.waitStartedAt)
    const matched = stableForMs >= this.stableMs
    return {
      matched,
      satisfiable: true,
      ...(matched ? { observed: { text: { changed: this.seenActivity, length: text.length, stableForMs } } } : {}),
    }
  }
}
