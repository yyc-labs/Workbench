import type { UnmatchedReason, WaitTarget } from '../types'
import type { ConditionContext, ConditionResult, WaitConditionInstance } from './common'
import { sinceOrStart } from './common'

export class DomQuietCondition implements WaitConditionInstance {
  readonly type = 'domQuiet'

  constructor(
    private readonly target: WaitTarget | undefined,
    private readonly quietMs: number,
  ) {}

  label(): string {
    return 'domQuiet'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    if (this.target) {
      const snapshot = await ctx.page.readText(this.target)
      if (!snapshot?.exists) {
        const reason: UnmatchedReason = this.target.ref ? 'ref_lost' : 'not_found'
        return { matched: false, satisfiable: !this.target.ref, reason }
      }
    }
    const activity = ctx.activity.snapshot()
    const lastChange = Math.max(sinceOrStart(activity.lastDomChangeAt, activity.bufferSince), ctx.waitStartedAt)
    const quietForMs = ctx.now - lastChange
    return { matched: quietForMs >= this.quietMs, satisfiable: true, observed: { dom: { quietForMs } } }
  }
}

export class NetworkQuietCondition implements WaitConditionInstance {
  readonly type = 'networkQuiet'

  constructor(
    private readonly quietMs: number,
    private readonly includeTypes: Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'> | undefined,
  ) {}

  label(): string {
    return 'networkQuiet'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const activity = ctx.activity.snapshot(this.includeTypes)
    const lastActivity = Math.max(sinceOrStart(activity.lastNetworkActivityAt, activity.bufferSince), ctx.waitStartedAt)
    const quietForMs = ctx.now - lastActivity
    const matched = activity.networkPending === 0 && quietForMs >= this.quietMs
    return {
      matched,
      satisfiable: true,
      observed: { network: { pendingCount: activity.networkPending, quietForMs, excludedPersistentCount: activity.excludedPersistentCount } },
    }
  }
}

export class WebSocketQuietCondition implements WaitConditionInstance {
  readonly type = 'websocketQuiet'

  constructor(private readonly quietMs: number) {}

  label(): string {
    return 'websocketQuiet'
  }

  async evaluate(ctx: ConditionContext): Promise<ConditionResult> {
    const activity = ctx.activity.snapshot()
    const lastFrame = Math.max(sinceOrStart(activity.lastWebsocketFrameAt, activity.bufferSince), ctx.waitStartedAt)
    const quietForMs = ctx.now - lastFrame
    const matched = activity.websocketOpenCount === 0 || quietForMs >= this.quietMs
    return { matched, satisfiable: true, observed: { websocket: { openCount: activity.websocketOpenCount, quietForMs } } }
  }
}
