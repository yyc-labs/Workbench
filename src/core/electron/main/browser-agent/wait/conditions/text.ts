import type { UnmatchedReason, WaitTarget } from '../types'
import type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'

export class TextCondition implements WaitConditionInstance {
  readonly type = 'text'

  constructor(
    private readonly target: WaitTarget | undefined,
    private readonly match: 'contains' | 'notContains' | 'equals',
    private readonly value: string,
  ) {}

  label(): string {
    return `text:${this.match}`
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const snapshot = await ctx.page.readText(this.target)
    if (!snapshot?.exists) {
      return { matched: false, satisfiable: !this.target?.ref, reason: this.target?.ref ? 'ref_lost' : 'not_found' }
    }
    const text = snapshot.text
    const matched = this.match === 'contains' ? text.includes(this.value) : this.match === 'notContains' ? !text.includes(this.value) : text.trim() === this.value
    if (matched) return { matched: true, satisfiable: true, ...(this.target ? {} : { observed: { text: { changed: false, length: text.length, stableForMs: 0 } } }) }
    return { matched: false, satisfiable: true }
  }
}

export class TextLengthCondition implements WaitConditionInstance {
  readonly type = 'textLength'

  constructor(
    private readonly target: WaitTarget | undefined,
    private readonly greaterThan: number | undefined,
    private readonly lessThan: number | undefined,
  ) {}

  label(): string {
    return 'textLength'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const snapshot = await ctx.page.readText(this.target)
    if (!snapshot?.exists) {
      const reason: UnmatchedReason = this.target?.ref ? 'ref_lost' : 'not_found'
      return { matched: false, satisfiable: !this.target?.ref, reason }
    }
    const length = snapshot.text.length
    const matchesGreater = this.greaterThan === undefined || length > this.greaterThan
    const matchesLess = this.lessThan === undefined || length < this.lessThan
    return { matched: matchesGreater && matchesLess, satisfiable: true, observed: { text: { changed: false, length, stableForMs: 0 } } }
  }
}
