/**
 * 自定义 ACP Agent 的跨层纯函数：解析（Zed `agent_servers` / `acpAgents` 数组 / 裸数组）、
 * id 派生与 `agent_servers.json` 序列化。main 的文件存储与 renderer 的导入弹窗共用这一份规则。
 */
import type { AgentRuntimeAcpAgentConfig } from './types'

/** 内置 Agent 与协议名保留：内置固定，自定义只追加，不能覆盖。 */
export const RESERVED_ACP_AGENT_IDS: ReadonlySet<string> = new Set(['native', 'transcript', 'qodercn', 'codebuddy'])
/** 自定义 ACP Agent 上限：避免文件里堆出无意义的探测风暴。 */
export const MAX_CUSTOM_ACP_AGENTS = 32
export const MAX_ACP_AGENT_ID_LENGTH = 64

/** 内置 ACP Agent 条目定义：文件里只承载展示字段与默认模式，command/args 仍以代码定义为准。 */
export interface AcpBuiltinAgentDefinition {
  agentId: string
  label: string
  command: string
  args?: string[]
  /** 文件缺失该条目 / 条目没有 mode 时写入的默认模式。 */
  defaultModeId?: string
}

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as UnknownRecord) : null
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  return items.length ? items : undefined
}

function envRecord(value: unknown): Record<string, string> | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const env: Record<string, string> = {}
  for (const [key, item] of Object.entries(record)) {
    const name = key.trim()
    if (!name || typeof item !== 'string') continue
    env[name] = item
  }
  return Object.keys(env).length ? env : undefined
}

export function slugifyAcpAgentId(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_ACP_AGENT_ID_LENGTH)
}

/** 显示名 → 新 id：小写 slug，冲突追加 -2/-3…。 */
export function acpAgentIdFor(label: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((id) => id.toLowerCase()))
  const base = slugifyAcpAgentId(label) || 'acp-agent'
  let id = base
  for (let index = 2; used.has(id.toLowerCase()); index += 1) id = `${base}-${index}`
  return id
}

/**
 * 单个条目归一化：显式 id 优先（保留 id 命中内置时整条跳过），缺失按名称派生；
 * `default_config_options.mode` 映射为 defaultModeId，其余 Zed 字段忽略。
 */
export function normalizeAcpAgentEntry(entry: unknown, fallbackLabel: string | undefined, used: Set<string>): AgentRuntimeAcpAgentConfig | null {
  const record = asRecord(entry)
  if (!record) return null
  const label = stringValue(record.label) ?? stringValue(fallbackLabel)
  const command = stringValue(record.command)
  if (!label || !command) return null
  const rawId = stringValue(record.id)
  if (rawId && RESERVED_ACP_AGENT_IDS.has(rawId.toLowerCase())) return null
  const base = (rawId || slugifyAcpAgentId(label) || 'acp-agent').slice(0, MAX_ACP_AGENT_ID_LENGTH)
  if (!base) return null
  let id = base
  for (let index = 2; used.has(id.toLowerCase()); index += 1) {
    const suffix = `-${index}`
    id = `${base.slice(0, MAX_ACP_AGENT_ID_LENGTH - suffix.length)}${suffix}`
  }
  used.add(id.toLowerCase())
  const args = stringList(record.args)
  const env = envRecord(record.env)
  const options = asRecord(record.default_config_options)
  const defaultModeId = stringValue(record.defaultModeId) ?? stringValue(options?.mode)
  return {
    id,
    label,
    command,
    ...(args ? { args } : {}),
    ...(env ? { env } : {}),
    ...(record.enableV2 === true ? { enableV2: true } : {}),
    ...(defaultModeId ? { defaultModeId } : {}),
    ...(record.disabled === true ? { disabled: true } : {}),
  }
}

/** 批量归一化；`fallbackLabel` 用于 `agent_servers` 的 map key。 */
export function normalizeAcpAgentEntries(entries: Iterable<{ value: unknown; fallbackLabel?: string }>, taken: Iterable<string> = RESERVED_ACP_AGENT_IDS): AgentRuntimeAcpAgentConfig[] {
  const used = new Set([...taken].map((id) => id.toLowerCase()))
  const agents: AgentRuntimeAcpAgentConfig[] = []
  for (const { value, fallbackLabel } of entries) {
    if (agents.length >= MAX_CUSTOM_ACP_AGENTS) break
    const agent = normalizeAcpAgentEntry(value, fallbackLabel, used)
    if (agent) agents.push(agent)
  }
  return agents
}

/**
 * 从 `agent_servers` 文件值里取内置 Agent 的默认模式（按保留 id 识别，command/args 不读回）。
 * 内置条目与自定义条目同文件：mode 是全局默认，旧对话重开与新建会话都按它兜底。
 */
export function parseAcpBuiltinDefaults(value: unknown): Map<string, string> {
  const result = new Map<string, string>()
  const root = asRecord(value)
  const servers = asRecord(root?.agent_servers)
  const entries: unknown[] = servers ? Object.values(servers) : Array.isArray(value) ? value : Array.isArray(root?.acpAgents) ? root.acpAgents : []
  for (const entry of entries) {
    const record = asRecord(entry)
    const id = stringValue(record?.id)?.toLowerCase()
    if (!id || !RESERVED_ACP_AGENT_IDS.has(id)) continue
    const options = asRecord(record?.default_config_options)
    const mode = stringValue(record?.defaultModeId) ?? stringValue(options?.mode)
    if (mode) result.set(id, mode)
  }
  return result
}

export type AcpAgentsImportResult = { ok: true; agents: AgentRuntimeAcpAgentConfig[] } | { ok: false; code: 'invalid-json' | 'no-agents' }

/** 解析任意已解析的 JSON 值：Zed `agent_servers`、`{ acpAgents: [...] }` 或裸数组。 */
export function parseAcpAgentsValue(value: unknown, taken: Iterable<string> = RESERVED_ACP_AGENT_IDS): AgentRuntimeAcpAgentConfig[] {
  const root = asRecord(value)
  const servers = asRecord(root?.agent_servers)
  if (servers) {
    return normalizeAcpAgentEntries(
      Object.entries(servers).map(([name, entry]) => ({ value: entry, fallbackLabel: name })),
      taken,
    )
  }
  const list = Array.isArray(value) ? value : Array.isArray(root?.acpAgents) ? root.acpAgents : null
  if (!list) return []
  return normalizeAcpAgentEntries(
    list.map((entry) => ({ value: entry })),
    taken,
  )
}

/** 解析导入文本；taken 为当前已有 id（内置 + 已配置），避免生成的新 id 撞车。 */
export function parseAcpAgentsJson(text: string, taken: Iterable<string> = RESERVED_ACP_AGENT_IDS): AcpAgentsImportResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, code: 'invalid-json' }
  }
  const agents = parseAcpAgentsValue(parsed, taken)
  return agents.length ? { ok: true, agents } : { ok: false, code: 'no-agents' }
}

export function mergeAcpAgents(current: readonly AgentRuntimeAcpAgentConfig[], imported: readonly AgentRuntimeAcpAgentConfig[]): AgentRuntimeAcpAgentConfig[] {
  const byId = new Map(current.map((agent) => [agent.id.toLowerCase(), agent]))
  for (const agent of imported) byId.set(agent.id.toLowerCase(), agent)
  return [...byId.values()]
}

function uniqueServerKey(label: string, used: Set<string>): string {
  let key = label
  for (let index = 2; used.has(key); index += 1) key = `${label} (${index})`
  used.add(key)
  return key
}

/**
 * 生成 `agent_servers.json` 文本：保留用户手写的未知顶层键与条目字段
 * （`cli_default_open_behavior`、`favorite_config_option_values` 等），只覆盖我们认识的字段。
 * 内置 Agent 排在自定义之前一起写出：`default_config_options.mode` 是全应用共享的默认模式。
 */
export function serializeAcpAgentsFile(agents: readonly AgentRuntimeAcpAgentConfig[], previousText?: string | null, builtinAgents: readonly AcpBuiltinAgentDefinition[] = []): string {
  let previousRoot: UnknownRecord = {}
  if (previousText) {
    try {
      previousRoot = asRecord(JSON.parse(previousText.replace(/^\uFEFF/, ''))) ?? {}
    } catch {
      previousRoot = {}
    }
  }
  const previousServers = asRecord(previousRoot.agent_servers) ?? {}
  // 手写文件可能没有 `id`：按显式 id、名称 key / label 的 slug 都能认领旧条目。
  const previousByAgentId = new Map<string, UnknownRecord>()
  for (const [key, value] of Object.entries(previousServers)) {
    const entry = asRecord(value)
    if (!entry) continue
    const explicitId = stringValue(entry.id)
    if (explicitId) previousByAgentId.set(explicitId.toLowerCase(), entry)
    const derivedId = slugifyAcpAgentId(stringValue(entry.label) ?? key)
    if (derivedId) previousByAgentId.set(derivedId.toLowerCase(), entry)
  }
  const usedKeys = new Set<string>()
  const servers: Record<string, UnknownRecord> = {}
  // 内置条目只允许改默认模式：command/args/type 始终以代码定义为准，避免手改文件后启动对不上。
  for (const builtin of builtinAgents) {
    const previous = previousByAgentId.get(builtin.agentId.toLowerCase()) ?? asRecord(previousServers[builtin.label])
    const entry: UnknownRecord = previous ? { ...previous } : {}
    delete entry.label
    delete entry.defaultModeId
    entry.id = builtin.agentId
    entry.type = 'builtin'
    entry.command = builtin.command
    if (builtin.args?.length) entry.args = [...builtin.args]
    else delete entry.args
    const options: UnknownRecord = { ...(asRecord(previous?.default_config_options) ?? {}) }
    if (builtin.defaultModeId) options.mode = builtin.defaultModeId
    else delete options.mode
    if (Object.keys(options).length) entry.default_config_options = options
    else delete entry.default_config_options
    servers[uniqueServerKey(builtin.label, usedKeys)] = entry
  }
  for (const agent of agents) {
    const previous = previousByAgentId.get(agent.id.toLowerCase()) ?? asRecord(previousServers[agent.label])
    const entry: UnknownRecord = previous ? { ...previous } : {}
    delete entry.label
    delete entry.defaultModeId
    entry.id = agent.id
    entry.type = typeof entry.type === 'string' && entry.type.trim() ? entry.type : 'custom'
    entry.command = agent.command
    if (agent.args?.length) entry.args = [...agent.args]
    else delete entry.args
    if (agent.env && Object.keys(agent.env).length) entry.env = { ...agent.env }
    else delete entry.env
    const options: UnknownRecord = { ...(asRecord(previous?.default_config_options) ?? {}) }
    if (agent.defaultModeId) options.mode = agent.defaultModeId
    else delete options.mode
    if (Object.keys(options).length) entry.default_config_options = options
    else delete entry.default_config_options
    if (agent.enableV2) entry.enableV2 = true
    else delete entry.enableV2
    if (agent.disabled) entry.disabled = true
    else delete entry.disabled
    servers[uniqueServerKey(agent.label, usedKeys)] = entry
  }
  const root: UnknownRecord = { ...previousRoot, agent_servers: servers }
  delete root.acpAgents
  return `${JSON.stringify(root, null, 2)}\n`
}
