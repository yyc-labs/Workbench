/**
 * ACP initialize 能力 → AgentCapabilitySnapshot（docs/reference/agent-runtime-architecture.md §4.2 / §9.2）。
 *
 * 映射只读取明确声明的字段；未验证的 steer / subagents / plan 一律保守。
 * v2 的 elicitation / subagents / plan 属于协议默认能力（§2.5），仅在 v2 下放开。
 */
import { conservativeCapabilities, intersectCapabilities, normalizeCapabilities } from '../../../../../shared/agentRuntime/capabilities'
import type { AgentCapabilitySnapshot, HostCapabilityAdvertisement, AgentProtocolVersion } from '../../../../../shared/agentRuntime/types'

interface AcpSessionCapabilitiesLike {
  list?: unknown
  load?: unknown
  resume?: unknown
  fork?: unknown
  close?: unknown
  steer?: unknown
  /** 官方能力名是 title（session/set_title）；rename 是早期草案名，保留兼容。 */
  title?: unknown
  rename?: unknown
  modes?: unknown
  configOptions?: unknown
  subagents?: unknown
  elicitation?: unknown
  plan?: unknown
}

interface AcpAgentCapabilitiesLike {
  loadSession?: unknown
  sessionCapabilities?: AcpSessionCapabilitiesLike
  modes?: unknown
  configOptions?: unknown
  subagents?: unknown
  elicitation?: unknown
  authMethods?: unknown
  mcpCapabilities?: { http?: unknown; sse?: unknown }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asBool(value: unknown): boolean {
  return value === true
}

/**
 * 能力声明有两种风格：布尔（CodeBuddy）与「出现即支持」的对象（Qoder CN 的 sessionCapabilities）。
 * 空对象也是一条明确声明，不能按 falsy 处理，否则会把 list/close/fork 之类的真实能力吞掉。
 */
function capabilityFlag(value: unknown): boolean {
  return value === true || (typeof value === 'object' && value !== null)
}

function authMethodIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const entry = record(item)
    if (!entry) return []
    const id = typeof entry.id === 'string' ? entry.id.toLowerCase() : ''
    const name = typeof entry.name === 'string' ? entry.name.toLowerCase() : ''
    const type = typeof entry.type === 'string' ? entry.type.toLowerCase() : ''
    return [`${id} ${name} ${type}`.trim()]
  })
}

export function mapAcpCapabilities(protocolVersion: AgentProtocolVersion, rawCapabilities: unknown): AgentCapabilitySnapshot {
  const raw = (record(rawCapabilities) ?? {}) as AcpAgentCapabilitiesLike
  const session = record(raw.sessionCapabilities) as AcpSessionCapabilitiesLike | null
  const base = conservativeCapabilities('acp')
  const v2 = protocolVersion === 'v2'
  const authText = authMethodIds(raw.authMethods).join(' | ')
  const capabilities = normalizeCapabilities(
    {
      protocol: 'acp',
      protocolVersion,
      actions: {
        send: true,
        cancel: true,
        // ACP 没有稳定的 steer 方法；Adapter 未完整实现前一律保守关闭
        steer: false,
        // 官方能力位是 sessionCapabilities.title（session/set_title）；早期草案名 rename 一并兼容。
        rename: capabilityFlag(session?.title) || capabilityFlag(session?.rename),
      },
      history: {
        list: capabilityFlag(session?.list),
        load: capabilityFlag(raw.loadSession) || capabilityFlag(session?.load),
        resume: capabilityFlag(session?.resume),
        fork: capabilityFlag(session?.fork),
        close: capabilityFlag(session?.close),
        subscribe: true,
      },
      interactions: {
        permission: true,
        question: false,
        elicitation: v2 || capabilityFlag(session?.elicitation) || capabilityFlag(raw.elicitation),
        plan: v2 || capabilityFlag(session?.plan),
        modes: capabilityFlag(session?.modes) || capabilityFlag(raw.modes),
        configOptions: capabilityFlag(session?.configOptions) || capabilityFlag(raw.configOptions),
      },
      subagents: {
        visible: v2 || capabilityFlag(session?.subagents) || capabilityFlag(raw.subagents),
        cancel: v2 || capabilityFlag(session?.subagents) || capabilityFlag(raw.subagents),
      },
      authentication: {
        terminal: /terminal|cli|command/.test(authText),
        browser: /browser|oauth|url/.test(authText),
      },
      mcp: {
        http: capabilityFlag(raw.mcpCapabilities?.http),
        sse: capabilityFlag(raw.mcpCapabilities?.sse),
      },
    },
    base,
  )
  return capabilities
}

/** 我方策略只能收窄 Agent 声明；Adapter 用它把自身限制叠加到能力快照上。 */
export function applyCapabilityPolicy(declared: AgentCapabilitySnapshot, policy?: AgentCapabilitySnapshot | null): AgentCapabilitySnapshot {
  return policy ? intersectCapabilities(declared, policy) : declared
}

/**
 * 向 Agent 如实声明 Workbench 的 client 能力。
 * 只声明 Host Services 真实实现的部分，不能多报（§8.1）。
 */
export function buildAcpClientCapabilities(advertisement: HostCapabilityAdvertisement): Record<string, unknown> {
  const capabilities: Record<string, unknown> = {
    fs: {
      readTextFile: advertisement.filesystem.readTextFile,
      writeTextFile: advertisement.filesystem.writeTextFile,
    },
    terminal: advertisement.terminal.create,
    mcp: advertisement.mcp.forward,
  }
  // 实测差异：Qoder CN 要求 elicitation 是对象（布尔会被判 Invalid params），CodeBuddy 两种都收；
  // 统一发空对象，表示支持但未细分表单/URL 能力，兼容两端。
  if (advertisement.elicitation.form || advertisement.elicitation.url) capabilities.elicitation = {}
  return capabilities
}
