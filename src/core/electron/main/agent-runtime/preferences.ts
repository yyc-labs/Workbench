/**
 * Agent Runtime 偏好（docs/reference/agent-runtime-architecture.md §6.3）。
 *
 * 记「每个 Agent 上次选择的会话模式 / 模型」：二者都挂在单个会话上，新建会话会回到 Agent 默认；
 * 用户切换后落一份偏好，下个新会话（桌面或手机）建出来就自动套用。
 * 文件很小，直接整份读写；损坏按空偏好处理，不影响启动与发送。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface AgentRuntimePreferences {
  version: 1
  /** agentId → 上次选择的模式 id */
  modes: Record<string, string>
  /** agentId → 上次选择的模型 id（ACP 声明了模型清单时生效） */
  models: Record<string, string>
}

function emptyPreferences(): AgentRuntimePreferences {
  return { version: 1, modes: {}, models: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function idMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof key === 'string' && key && typeof item === 'string' && item) out[key] = item
  }
  return out
}

export class AgentRuntimePreferencesStore {
  private data: AgentRuntimePreferences = emptyPreferences()
  private loaded = false
  private writes: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (!isRecord(raw) || raw.version !== 1) return
      this.data = { version: 1, modes: idMap(raw.modes), models: idMap(raw.models) }
    } catch {
      /* 缺失或损坏：按空偏好处理 */
    }
  }

  modeFor(agentId: string): string | undefined {
    return this.data.modes[agentId]
  }

  modelFor(agentId: string): string | undefined {
    return this.data.models[agentId]
  }

  /** 用户显式切换模式后调用；写盘失败不影响模式已经生效。 */
  async setMode(agentId: string, modeId: string): Promise<void> {
    if (!agentId || !modeId) return
    this.data = { ...this.data, modes: { ...this.data.modes, [agentId]: modeId } }
    await this.persist()
  }

  /** 用户显式切换模型后调用；写盘失败不影响模型已经生效。 */
  async setModel(agentId: string, modelId: string): Promise<void> {
    if (!agentId || !modelId) return
    this.data = { ...this.data, models: { ...this.data.models, [agentId]: modelId } }
    await this.persist()
  }

  private async persist(): Promise<void> {
    const payload = JSON.stringify(this.data)
    const file = this.file
    const write = async () => {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, payload, 'utf8')
      try {
        await rename(tmp, file)
      } catch {
        // Windows 下 rename 覆盖可能瞬时 EPERM：退回删除后重命名，最后直接写。
        await rm(file, { force: true }).catch(() => undefined)
        try {
          await rename(tmp, file)
        } catch {
          await writeFile(file, payload, 'utf8')
          await rm(tmp, { force: true }).catch(() => undefined)
        }
      }
    }
    const next = this.writes.then(write, write)
    this.writes = next.catch(() => undefined)
    await next.catch(() => undefined)
  }
}
