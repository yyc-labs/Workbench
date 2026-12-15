/**
 * 自定义 ACP Agent 文件存储（`userData/agent_servers.json`，Zed `agent_servers` 同形）。
 *
 * 文件是唯一事实来源：设置页写入、用户手改后由目录监听自动重载。
 * 旧版存在 `config.agentRuntime.acpAgents` 的条目在文件首次创建时迁移进来一次。
 */
import { existsSync, type FSWatcher, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { type AcpBuiltinAgentDefinition, normalizeAcpAgentEntries, parseAcpAgentsValue, parseAcpBuiltinDefaults, serializeAcpAgentsFile } from '../../../shared/acpAgents'
import type { AgentRuntimeCustomAgentsSnapshot } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentRuntimeAcpAgentConfig } from '../../../shared/types'

export type CustomAcpAgentsChangeOrigin = 'save' | 'external'

export type CustomAcpAgentsStoreOptions = {
  filePath: string
  /** 文件缺失时的一次性迁移来源（旧版 config.agentRuntime.acpAgents）。 */
  legacyAgents?: () => readonly AgentRuntimeAcpAgentConfig[]
  /** 内置 ACP Agent：与自定义条目同文件写出，默认模式（default_config_options.mode）全局生效。 */
  builtinAgents?: () => readonly AcpBuiltinAgentDefinition[]
  onChanged?: (origin: CustomAcpAgentsChangeOrigin) => void
  /** 单测关闭监听；默认开启。 */
  watch?: boolean
}

const WATCH_DEBOUNCE_MS = 150

function cloneAgents(agents: readonly AgentRuntimeAcpAgentConfig[]): AgentRuntimeAcpAgentConfig[] {
  return agents.map((agent) => ({
    ...agent,
    ...(agent.args ? { args: [...agent.args] } : {}),
    ...(agent.env ? { env: { ...agent.env } } : {}),
  }))
}

export class CustomAcpAgentsStore {
  private agents: AgentRuntimeAcpAgentConfig[] = []
  /** 内置 Agent 的当前默认模式（id → mode），读写自同一个 agent_servers.json。 */
  private builtinDefaults = new Map<string, string>()
  private builtinDefs: readonly AcpBuiltinAgentDefinition[] = []
  private watcher: FSWatcher | null = null
  private reloadTimer: NodeJS.Timeout | null = null
  private readonly options: CustomAcpAgentsStoreOptions

  constructor(options: CustomAcpAgentsStoreOptions) {
    this.options = options
  }

  /** 同步初始化：确保目录/文件存在并读入缓存；返回是否从旧配置迁移了条目。 */
  init(): { migrated: boolean } {
    const { filePath } = this.options
    mkdirSync(dirname(filePath), { recursive: true })
    this.builtinDefs = this.options.builtinAgents?.() ?? []
    const existed = existsSync(filePath)
    let migrated = false
    let readOk = !existed
    if (!existed) {
      const legacy = normalizeAcpAgentEntries((this.options.legacyAgents?.() ?? []).map((value) => ({ value })))
      this.agents = legacy
      migrated = legacy.length > 0
    } else {
      const parsed = this.readFile()
      if (parsed) {
        this.agents = parsed.agents
        this.builtinDefaults = parsed.builtins
        readOk = true
      }
    }
    const seeded = this.seedBuiltinDefaults()
    // 首次创建，或旧文件里还没有内置条目：把内置写进去，全局默认模式随后从这里读取。
    // 文件正在手改（解析失败）时绝不回写，避免覆盖用户还没保存完的内容。
    if (readOk && (!existed || seeded)) this.writeFile(this.agents)
    if (this.options.watch !== false) this.startWatch()
    return { migrated }
  }

  snapshot(): AgentRuntimeCustomAgentsSnapshot {
    return { path: this.options.filePath, agents: cloneAgents(this.agents) }
  }

  /** 内置 Agent 当前声明的默认模式（agent_servers.json 的 default_config_options.mode）。 */
  builtinDefaultMode(agentId: string): string | undefined {
    return this.builtinDefaults.get(agentId.toLowerCase())
  }

  /**
   * 用户切换模式后把全局默认写回文件：内置与自定义 Agent 共用同一个 mode 字段，
   * 这样旧对话重开、新建会话与手机端都读到同一份默认值。
   */
  setDefaultMode(agentId: string, modeId: string): void {
    if (!agentId || !modeId) return
    const key = agentId.toLowerCase()
    if (this.builtinDefs.some((def) => def.agentId.toLowerCase() === key)) {
      if (this.builtinDefaults.get(key) === modeId) return
      this.builtinDefaults.set(key, modeId)
      this.writeFile(this.agents)
      this.options.onChanged?.('save')
      return
    }
    const index = this.agents.findIndex((agent) => agent.id.toLowerCase() === key)
    if (index < 0 || this.agents[index].defaultModeId === modeId) return
    const next = this.agents.map((agent, itemIndex) => (itemIndex === index ? { ...agent, defaultModeId: modeId } : agent))
    this.agents = next
    this.writeFile(next)
    this.options.onChanged?.('save')
  }

  /** 设置页保存：重新归一化后整文件重写，保留用户手写的未知字段。 */
  save(input: readonly AgentRuntimeAcpAgentConfig[]): AgentRuntimeCustomAgentsSnapshot {
    const agents = normalizeAcpAgentEntries(input.map((value) => ({ value })))
    if (input.length > 0 && agents.length === 0) throw new Error('No usable ACP agent entry.')
    this.writeFile(agents)
    this.agents = agents
    this.options.onChanged?.('save')
    return this.snapshot()
  }

  /** 外部修改（手改文件）后读回；内容没变时保持缓存不打扰探测。 */
  reloadFromDisk(): boolean {
    const next = this.readFile()
    if (!next) return false
    const before = this.signature()
    this.builtinDefs = this.options.builtinAgents?.() ?? this.builtinDefs
    this.agents = next.agents
    this.builtinDefaults = next.builtins
    this.seedBuiltinDefaults()
    if (this.signature() === before) return false
    this.options.onChanged?.('external')
    return true
  }

  dispose(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer)
    this.reloadTimer = null
    this.watcher?.close()
    this.watcher = null
  }

  /** 文件不存在或 JSON 半截（用户正在编辑）时返回 null，保留上一份可用配置。 */
  private readFile(): { agents: AgentRuntimeAcpAgentConfig[]; builtins: Map<string, string> } | null {
    let text: string
    try {
      text = readFileSync(this.options.filePath, 'utf8')
    } catch {
      return existsSync(this.options.filePath) ? null : { agents: [], builtins: new Map() }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      return null
    }
    return { agents: parseAcpAgentsValue(parsed), builtins: parseAcpBuiltinDefaults(parsed) }
  }

  /** 缺少默认模式的内置条目补上定义里的默认值；返回是否有变化。 */
  private seedBuiltinDefaults(): boolean {
    let changed = false
    for (const def of this.builtinDefs) {
      const key = def.agentId.toLowerCase()
      if (this.builtinDefaults.has(key) || !def.defaultModeId) continue
      this.builtinDefaults.set(key, def.defaultModeId)
      changed = true
    }
    return changed
  }

  private signature(): string {
    return JSON.stringify({
      agents: this.agents,
      builtins: [...this.builtinDefaults.entries()].sort(([a], [b]) => a.localeCompare(b)),
    })
  }

  private writeFile(agents: readonly AgentRuntimeAcpAgentConfig[]): void {
    const { filePath } = this.options
    let previousText: string | null = null
    try {
      previousText = readFileSync(filePath, 'utf8')
    } catch {
      previousText = null
    }
    mkdirSync(dirname(filePath), { recursive: true })
    const temporary = `${filePath}.tmp`
    const builtins = this.builtinDefs.map((def) => ({
      ...def,
      defaultModeId: this.builtinDefaults.get(def.agentId.toLowerCase()) ?? def.defaultModeId,
    }))
    writeFileSync(temporary, serializeAcpAgentsFile(agents, previousText, builtins), 'utf8')
    renameSync(temporary, filePath)
  }

  private startWatch(): void {
    const { filePath } = this.options
    const name = basename(filePath)
    try {
      this.watcher = watch(dirname(filePath), (_event, filename) => {
        if (filename && basename(String(filename)) !== name) return
        if (this.reloadTimer) clearTimeout(this.reloadTimer)
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = null
          this.reloadFromDisk()
        }, WATCH_DEBOUNCE_MS)
        this.reloadTimer.unref?.()
      })
      this.watcher.unref?.()
    } catch {
      // 监听失败（部分网络盘）不影响读写路径。
      this.watcher = null
    }
  }
}
