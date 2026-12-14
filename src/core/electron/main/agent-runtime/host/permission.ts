/**
 * Host 权限服务（docs/reference/agent-runtime-architecture.md §8.1 / §8.2 / §13.5）。
 *
 * ACP 权限选项映射为审批决定；`always` 只在当前会话记住；重复请求幂等；
 * 取消 / 断线后按会话作废，危险动作不允许「始终允许」。
 */
import { sessionRefKey } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentPermissionOutcome, AgentPermissionRequest, AgentSessionRef } from '../../../../shared/agentRuntime/types'

export interface HostPermissionDecision {
  outcome: AgentPermissionOutcome
  optionId?: string
}

export interface HostPermissionDeps {
  /** 交给统一审批通道；null 表示取消 */
  request: (request: AgentPermissionRequest) => Promise<HostPermissionDecision | null>
  /** 危险动作：不允许「始终允许」 */
  isDangerous?: (request: AgentPermissionRequest) => boolean
  now?: () => number
  /** 决策幂等缓存时长，默认 5 分钟 */
  decisionTtlMs?: number
}

interface CachedDecision {
  sessionKey: string
  decision: HostPermissionDecision | null
  expiresAt: number
}

const DEFAULT_DECISION_TTL = 5 * 60 * 1000

function resourceKey(request: AgentPermissionRequest): string {
  return `${request.toolKind ?? ''}\u0000${request.title}`
}

export class HostPermissionService {
  private readonly deps: HostPermissionDeps
  private readonly now: () => number
  private readonly decisionTtlMs: number
  private readonly decisions = new Map<string, CachedDecision>()
  private readonly remembered = new Map<string, Set<string>>()

  constructor(deps: HostPermissionDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.decisionTtlMs = Math.max(1000, Math.floor(deps.decisionTtlMs ?? DEFAULT_DECISION_TTL))
  }

  private isDangerous(request: AgentPermissionRequest): boolean {
    return this.deps.isDangerous?.(request) === true
  }

  /** 过滤危险动作的「始终允许」选项，供 UI 展示。 */
  visibleOptions(request: AgentPermissionRequest): AgentPermissionRequest['options'] {
    if (!this.isDangerous(request)) return request.options
    return request.options.filter((option) => option.kind !== 'allow-always')
  }

  private rememberedDecision(request: AgentPermissionRequest): HostPermissionDecision | null {
    const set = this.remembered.get(sessionRefKey(request.sessionRef))
    if (!set?.has(resourceKey(request))) return null
    const always = request.options.find((option) => option.kind === 'allow-always')
    const allowOnce = request.options.find((option) => option.kind === 'allow-once')
    const option = always ?? allowOnce
    return option ? { outcome: option.kind === 'allow-always' ? 'allow-always' : 'allow-once', optionId: option.optionId } : null
  }

  async handle(request: AgentPermissionRequest): Promise<HostPermissionDecision | null> {
    const cached = this.decisions.get(request.requestId)
    if (cached && cached.expiresAt > this.now()) return cached.decision

    let decision = this.rememberedDecision(request)
    if (!decision) decision = await this.deps.request(request)
    if (decision?.outcome === 'allow-always' && !this.isDangerous(request)) {
      const key = sessionRefKey(request.sessionRef)
      const set = this.remembered.get(key) ?? new Set<string>()
      set.add(resourceKey(request))
      this.remembered.set(key, set)
    }
    this.decisions.set(request.requestId, { sessionKey: sessionRefKey(request.sessionRef), decision, expiresAt: this.now() + this.decisionTtlMs })
    return decision
  }

  /** 取消 / 断线：该会话的审批与「始终允许」全部作废。 */
  invalidateSession(ref: AgentSessionRef): void {
    const key = sessionRefKey(ref)
    this.remembered.delete(key)
    for (const [requestId, cached] of this.decisions) {
      if (cached.sessionKey === key) this.decisions.delete(requestId)
    }
  }

  invalidateAll(): void {
    this.decisions.clear()
    this.remembered.clear()
  }

  get rememberedSessions(): number {
    return this.remembered.size
  }
}
