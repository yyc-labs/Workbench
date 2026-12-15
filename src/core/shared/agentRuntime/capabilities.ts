/**
 * 能力归一化与门控（纯函数，docs/reference/agent-runtime-architecture.md §4.2）。
 *
 * 两条红线：
 * 1. Agent 能力只能是「initialize 声明 ∩ 我方策略」，策略只能收窄不能放宽；
 * 2. 未验证的能力一律保守值，UI 与手机只读能力快照，不按 agent 名硬编码分支。
 */
import type { AgentCapabilityDraft, AgentCapabilitySnapshot, AgentRuntimeProtocol, AgentSubagentAssociation, HostCapabilityAdvertisement } from './types'

function emptyHostAdvertisement(value: boolean): HostCapabilityAdvertisement {
  return {
    filesystem: { readTextFile: value, writeTextFile: value },
    terminal: { create: value, output: value, waitForExit: value, kill: value, release: value },
    permissions: { request: value },
    elicitation: { form: value, url: value },
    mcp: { forward: value },
  }
}

/** Host 还没实现任何能力时的广告：一律 false，避免向 Agent 承诺做不到的事。 */
export const CONSERVATIVE_HOST_ADVERTISEMENT: HostCapabilityAdvertisement = emptyHostAdvertisement(false)

/** Host Services 全部实现后的广告（§8.1）。 */
export const FULL_HOST_ADVERTISEMENT: HostCapabilityAdvertisement = emptyHostAdvertisement(true)

/**
 * 未验证 Agent 的保守快照。
 * - native：现有 worker 的能力已知，按真实实现声明；
 * - transcript：只读，list / history / subscribe；
 * - acp：只声明 ACP 必有的 prompt / cancel，steer、load、子会话一律等实测。
 */
export function conservativeCapabilities(protocol: AgentRuntimeProtocol): AgentCapabilitySnapshot {
  const base: AgentCapabilitySnapshot = {
    protocol,
    actions: { send: false, steer: false, cancel: false, rename: false },
    history: { list: false, load: false, resume: false, fork: false, close: false, subscribe: false },
    interactions: { permission: false, question: false, elicitation: false, plan: false, modes: false, configOptions: false },
    subagents: { visible: false, cancel: false },
    authentication: { terminal: false, browser: false },
    mcp: { http: false, sse: false },
  }
  if (protocol === 'native') {
    return {
      ...base,
      actions: { send: true, steer: true, cancel: true, rename: true },
      history: { list: true, load: true, resume: false, fork: false, close: true, subscribe: true },
      interactions: { permission: true, question: true, elicitation: false, plan: true, modes: false, configOptions: false },
      subagents: { visible: true, cancel: true },
    }
  }
  if (protocol === 'transcript') {
    return {
      ...base,
      history: { list: true, load: true, resume: false, fork: false, close: false, subscribe: true },
    }
  }
  return {
    ...base,
    actions: { send: true, steer: false, cancel: true, rename: false },
    history: { list: true, load: false, resume: false, fork: false, close: false, subscribe: true },
  }
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function mergeGroup<T extends object>(base: T, patch: Partial<T> | undefined): T {
  const merged = { ...base } as Record<string, unknown>
  if (!patch) return merged as T
  const patchRecord = patch as Record<string, unknown>
  for (const key of Object.keys(base)) {
    merged[key] = pickBoolean(patchRecord[key], base[key as keyof T] as boolean)
  }
  return merged as T
}

/** 把 Adapter 的局部声明补成完整快照；未声明的字段沿用 base（保守值）。 */
export function normalizeCapabilities(input: AgentCapabilityDraft | null | undefined, base?: AgentCapabilitySnapshot): AgentCapabilitySnapshot {
  const seed = base ?? conservativeCapabilities(input?.protocol ?? 'acp')
  if (!input) return seed
  return {
    protocol: input.protocol ?? seed.protocol,
    protocolVersion: input.protocolVersion ?? seed.protocolVersion,
    actions: mergeGroup(seed.actions, input.actions),
    history: mergeGroup(seed.history, input.history),
    interactions: mergeGroup(seed.interactions, input.interactions),
    subagents: mergeGroup(seed.subagents, input.subagents),
    authentication: mergeGroup(seed.authentication, input.authentication),
    mcp: mergeGroup(seed.mcp, input.mcp),
  }
}

/** initialize 声明与我方策略逐项取交集；任意一侧 false 即为 false。 */
export function intersectCapabilities(declared: AgentCapabilitySnapshot, policy: AgentCapabilitySnapshot): AgentCapabilitySnapshot {
  const and = <T extends object>(left: T, right: T): T => {
    const merged = { ...left } as Record<string, unknown>
    const rightRecord = right as Record<string, unknown>
    for (const key of Object.keys(left)) {
      merged[key] = (left[key as keyof T] === true && rightRecord[key] === true) as unknown
    }
    return merged as T
  }
  return {
    protocol: declared.protocol,
    protocolVersion: declared.protocolVersion ?? policy.protocolVersion,
    actions: and(declared.actions, policy.actions),
    history: and(declared.history, policy.history),
    interactions: and(declared.interactions, policy.interactions),
    subagents: and(declared.subagents, policy.subagents),
    authentication: and(declared.authentication, policy.authentication),
    mcp: and(declared.mcp, policy.mcp),
  }
}

// ── 动作门控 ────────────────────────────────────────────────

export function canSend(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.actions.send === true
}

export function canSteer(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.actions.steer === true
}

export function canCancelTurn(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.actions.cancel === true
}

export function canRenameSession(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.actions.rename === true
}

export function canListSessions(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.history.list === true
}

export function canLoadSession(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.history.load === true
}

export function canResumeSession(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.history.resume === true
}

export function canForkSession(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.history.fork === true
}

export function canCloseSession(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.history.close === true
}

export function canSubscribeSession(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.history.subscribe === true
}

export function canRequestPermission(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.interactions.permission === true
}

export function canAskQuestion(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.interactions.question === true
}

export function canElicit(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.interactions.elicitation === true
}

export function canShowPlan(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.interactions.plan === true
}

export function canUseModes(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.interactions.modes === true
}

export function canUseConfigOptions(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.interactions.configOptions === true
}

export function canShowSubagents(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.subagents.visible === true
}

/** 子会话取消按钮：Agent 支持取消且该子会话自身允许取消（§7.2）。 */
export function canCancelSubagent(capabilities: AgentCapabilitySnapshot | null | undefined, association: AgentSubagentAssociation | null | undefined): boolean {
  return capabilities?.subagents.cancel === true && association?.canCancel === true
}

export function canAuthenticateTerminal(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.authentication.terminal === true
}

export function canAuthenticateBrowser(capabilities: AgentCapabilitySnapshot | null | undefined): boolean {
  return capabilities?.authentication.browser === true
}

// ── Host 能力门控 ───────────────────────────────────────────

export type HostCapabilityPath = 'filesystem.readTextFile' | 'filesystem.writeTextFile' | 'terminal.create' | 'terminal.output' | 'terminal.waitForExit' | 'terminal.kill' | 'terminal.release' | 'permissions.request' | 'elicitation.form' | 'elicitation.url' | 'mcp.forward'

export function hostSupports(advertisement: HostCapabilityAdvertisement | null | undefined, path: HostCapabilityPath): boolean {
  if (!advertisement) return false
  const [group, key] = path.split('.') as [keyof HostCapabilityAdvertisement, string]
  const section = advertisement[group] as Record<string, boolean> | undefined
  return section?.[key] === true
}
