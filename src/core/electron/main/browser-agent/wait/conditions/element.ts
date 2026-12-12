import type { UnmatchedReason, WaitElementState, WaitTarget } from '../types'
import type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'

export class ElementCondition implements WaitConditionInstance {
  readonly type = 'element'

  constructor(
    private readonly target: WaitTarget,
    private readonly state: WaitElementState,
  ) {}

  label(): string {
    return `element:${this.state}`
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const result = await ctx.page.elementState(this.target, this.state)
    if (result.matched) return { matched: true, satisfiable: true }
    const reason: UnmatchedReason = result.reason ?? (this.state === 'enabled' ? 'not_enabled' : this.state === 'visible' ? 'not_visible' : 'not_found')
    // hidden / detached 对 ref 失效视为满足（适配层处理）；其余 ref 丢失不可恢复。
    const satisfiable = !(reason === 'ref_lost')
    return { matched: false, satisfiable, reason, ...(result.detail ? { detail: result.detail } : {}) }
  }
}
