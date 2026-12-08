import { compileGlob } from '../glob'
import type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'

export class UrlCondition implements WaitConditionInstance {
  readonly type = 'url'
  private readonly glob: RegExp | null

  constructor(
    private readonly match: 'changed' | 'contains' | 'equals' | 'glob',
    private readonly value: string | undefined,
  ) {
    this.glob = match === 'glob' && value ? compileGlob(value) : null
  }

  label(): string {
    return `url:${this.match}`
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const current = ctx.page.url()
    const baseline = ctx.marker?.urlBefore || ctx.urlAtStart
    const matched = this.match === 'changed' ? current !== baseline : this.match === 'contains' ? Boolean(this.value && current.includes(this.value)) : this.match === 'equals' ? current === (this.value ?? '') : Boolean(this.glob?.test(current))
    return { matched, satisfiable: true, observed: { url: current } }
  }
}

export class LoadStateCondition implements WaitConditionInstance {
  readonly type = 'loadState'
  private quietSince: number | null = null

  constructor(private readonly state: 'load' | 'domcontentloaded' | 'networkidle') {}

  label(): string {
    return `loadState:${this.state}`
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const readyState = await ctx.page.readyState()
    if (this.state === 'load') return { matched: readyState === 'complete', satisfiable: true }
    if (this.state === 'domcontentloaded') return { matched: readyState !== 'loading', satisfiable: true }
    // networkidle 仅旧会话冻结参数使用：complete + 无在途请求持续 500ms。
    const activity = ctx.activity.snapshot()
    if (readyState === 'complete' && activity.networkPending === 0) {
      this.quietSince ??= ctx.now
      return { matched: ctx.now - this.quietSince >= 500, satisfiable: true }
    }
    this.quietSince = null
    return { matched: false, satisfiable: true }
  }
}
