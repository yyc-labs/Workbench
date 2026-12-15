/**
 * Adapter 注册表与探测缓存（docs/reference/agent-runtime-architecture.md §9）。
 *
 * Adapter 差异（命令、能力、探测结果）是这一层的职责；Session / IPC / Remote 只消费统一契约。
 */
import { canonicalJson } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentConnectionKey, AgentProbeResult, AgentRuntimeEnv, AgentRuntimeProtocol } from '../../../../shared/agentRuntime/types'

export class AgentUnsupportedError extends Error {
  readonly code = 'unsupported'

  constructor(feature: string) {
    super(`Agent does not support ${feature}`)
    this.name = 'AgentUnsupportedError'
  }
}

export interface AgentAdapterDescriptor {
  agentId: string
  label: string
  protocol: AgentRuntimeProtocol
  command: string
  args?: string[]
  env?: Record<string, string>
  /** 默认 false：v2 必须显式开启 */
  enableV2?: boolean
  /**
   * Agent 私有相位通知 → 轮次相位（缺省不启用，仍以 session/prompt 响应为准）。
   * 仅用于「Agent 完成输出却不回 prompt 响应」时的兜底收尾。
   */
  turnPhaseOf?: (update: Record<string, unknown>) => { phase: 'active' | 'idle'; turnKey?: string } | null
  /**
   * Agent 私有历史回放边界：`session/load` 响应之后才流式推送的整段历史。
   * 命中 start/end 时，中间的通知按「回放」处理——本地已有正文就丢弃，避免恢复会话时重复追加。
   */
  historyReplayOf?: (update: Record<string, unknown>) => 'start' | 'end' | null
  /** 自定义 Agent 的默认模式：没有用户偏好、且 Agent 声明了该模式时在新建会话后套用。 */
  defaultModeId?: string
  /**
   * 取消后的发送冷却（ms）：ACP `session/cancel` 是异步通知，部分 Agent（如 CodeBuddy 有 500ms
   * cancel barrier）在取消刚结束时会把紧接着到达的新 prompt 直接短路为 `cancelled`。
   * 声明后同一会话的下一条 prompt 会等到冷却结束再发出。
   */
  cancelCooldownMs?: number
}

/** 配置指纹：command / args / env / v2 开关任一变化即视为新连接。 */
export function buildConfigFingerprint(descriptor: Pick<AgentAdapterDescriptor, 'command' | 'args' | 'env' | 'enableV2'>): string {
  return canonicalJson({
    command: descriptor.command,
    args: descriptor.args ?? [],
    env: descriptor.env ?? {},
    enableV2: descriptor.enableV2 === true,
  })
}

export function buildConnectionKey(descriptor: AgentAdapterDescriptor, input: { projectId: string | null; env: AgentRuntimeEnv; cwd: string }): AgentConnectionKey {
  return {
    agentId: descriptor.agentId,
    projectId: input.projectId,
    env: input.env,
    cwd: input.cwd,
    configFingerprint: buildConfigFingerprint(descriptor),
  }
}

export interface AgentAdapterLike {
  readonly agentId: string
  probe(): Promise<AgentProbeResult>
}

export class AgentAdapterRegistry {
  private readonly adapters = new Map<string, AgentAdapterLike>()

  register(adapter: AgentAdapterLike): void {
    this.adapters.set(adapter.agentId, adapter)
  }

  get(agentId: string): AgentAdapterLike | null {
    return this.adapters.get(agentId) ?? null
  }

  list(): AgentAdapterLike[] {
    return [...this.adapters.values()]
  }
}

/** 探测结果缓存；每次连接前应重新校验版本（调用方传 force=true）。 */
export class ProbeCache {
  private result: AgentProbeResult | null = null
  private at = 0
  private inflight: Promise<AgentProbeResult> | null = null

  constructor(
    private readonly probe: () => Promise<AgentProbeResult>,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async get(force = false): Promise<AgentProbeResult> {
    if (!force && this.result && this.now() - this.at < this.ttlMs) return this.result
    if (this.inflight) return this.inflight
    this.inflight = (async () => {
      try {
        const result = await this.probe()
        this.result = result
        this.at = this.now()
        return result
      } finally {
        this.inflight = null
      }
    })()
    return this.inflight
  }
}
