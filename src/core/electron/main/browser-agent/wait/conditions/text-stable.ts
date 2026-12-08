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
    if (targetBaseline) {
      this.baselineFingerprint = targetBaseline
      return targetBaseline
    }
    // 有 marker 但目标当时不存在：任何非空内容都算已发生活动（回复在等待前已完成）。
    // 没有 marker：以等待开始时的文本为基线，之后的变化才算活动。
    this.baselineFingerprint = ctx.marker ? '' : currentFingerprint
    return this.baselineFingerprint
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
      if (!this.seenActivity) {
        if (baseline !== null && fingerprint !== baseline) {
          this.seenActivity = true
          this.lastChangeAt = ctx.now
        } else if (baseline === '' && text.trim().length > 0) {
          // marker 时代目标为空：现在已有内容，活动已经发生。
          this.seenActivity = true
          this.lastChangeAt = ctx.now
        }
      }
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
