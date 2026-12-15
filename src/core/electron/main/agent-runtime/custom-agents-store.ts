/**
 * 自定义 ACP Agent 文件存储（`userData/agent_servers.json`，Zed `agent_servers` 同形）。
 *
 * 文件是唯一事实来源：设置页写入、用户手改后由目录监听自动重载。
 * 旧版存在 `config.agentRuntime.acpAgents` 的条目在文件首次创建时迁移进来一次。
 */
import { existsSync, type FSWatcher, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { normalizeAcpAgentEntries, parseAcpAgentsValue, serializeAcpAgentsFile } from '../../../shared/acpAgents'
import type { AgentRuntimeCustomAgentsSnapshot } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentRuntimeAcpAgentConfig } from '../../../shared/types'

export type CustomAcpAgentsChangeOrigin = 'save' | 'external'

export type CustomAcpAgentsStoreOptions = {
  filePath: string
  /** 文件缺失时的一次性迁移来源（旧版 config.agentRuntime.acpAgents）。 */
  legacyAgents?: () => readonly AgentRuntimeAcpAgentConfig[]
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
    let migrated = false
    if (!existsSync(filePath)) {
      const legacy = normalizeAcpAgentEntries((this.options.legacyAgents?.() ?? []).map((value) => ({ value })))
      this.writeFile(legacy)
      this.agents = legacy
      migrated = legacy.length > 0
    } else {
      this.agents = this.readFile() ?? this.agents
    }
    if (this.options.watch !== false) this.startWatch()
    return { migrated }
  }

  snapshot(): AgentRuntimeCustomAgentsSnapshot {
    return { path: this.options.filePath, agents: cloneAgents(this.agents) }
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
    if (JSON.stringify(next) === JSON.stringify(this.agents)) return false
    this.agents = next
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
  private readFile(): AgentRuntimeAcpAgentConfig[] | null {
    let text: string
    try {
      text = readFileSync(this.options.filePath, 'utf8')
    } catch {
      return existsSync(this.options.filePath) ? null : []
    }
    try {
      return parseAcpAgentsValue(JSON.parse(text.replace(/^\uFEFF/, '')))
    } catch {
      return null
    }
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
    writeFileSync(temporary, serializeAcpAgentsFile(agents, previousText), 'utf8')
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
