/**
 * 会话队列落盘（docs/reference/agent-runtime-architecture.md §6.3，handoff §A）。
 *
 * 队列与事件日志分文件：`<sessionDir>/queue.json`，含 operationId / messageRef /
 * enqueuedAt / state 与原始 Prompt（重启后 queued 要继续排队，必须能恢复正文）。
 * 变更后防抖写入；队列清空时删除文件，避免启动扫描误恢复。
 * 队列文件损坏不应阻塞启动：读取失败按「没有队列」处理。
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentPromptInput, AgentQueuedTurn, AgentSessionRef } from '../../../../shared/agentRuntime/types'
import { normalizeSessionRef, sessionRefKey, sessionStoragePath } from '../../../../shared/agentRuntime/sessionKeys'

export interface PersistedQueueTurn extends AgentQueuedTurn {
  /** 恢复后继续排队或被用户重发所需的原始输入 */
  prompt?: AgentPromptInput
}

export interface PersistedSessionQueue {
  version: 1
  sessionRef: AgentSessionRef
  updatedAt: number
  turns: PersistedQueueTurn[]
}

export interface SessionQueueStoreOptions {
  /** 与事件日志同根：`<userData>/agent-runtime/sessions` */
  rootDir: string
  now?: () => number
  /** 默认 150ms */
  debounceMs?: number
}

const DEFAULT_DEBOUNCE = 150

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseQueue(raw: unknown): PersistedSessionQueue | null {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.turns)) return null
  if (!isRecord(raw.sessionRef)) return null
  try {
    const sessionRef = normalizeSessionRef(raw.sessionRef as unknown as AgentSessionRef)
    const turns: PersistedQueueTurn[] = []
    for (const item of raw.turns) {
      if (!isRecord(item)) continue
      const operationId = typeof item.operationId === 'string' ? item.operationId.trim() : ''
      const messageRef = typeof item.messageRef === 'string' ? item.messageRef : ''
      const enqueuedAt = typeof item.enqueuedAt === 'number' ? item.enqueuedAt : 0
      const state = item.state === 'queued' || item.state === 'sending' || item.state === 'delivery-unknown' ? item.state : 'queued'
      if (!operationId) continue
      const prompt = isRecord(item.prompt) && typeof item.prompt.text === 'string' ? (item.prompt as unknown as AgentPromptInput) : undefined
      const error = typeof item.error === 'string' && item.error ? item.error : undefined
      turns.push({ operationId, messageRef, enqueuedAt, state, ...(error ? { error } : {}), ...(prompt ? { prompt } : {}) })
    }
    const updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : 0
    return { version: 1, sessionRef, updatedAt, turns }
  } catch {
    return null
  }
}

export class SessionQueueStore {
  private readonly rootDir: string
  private readonly now: () => number
  private readonly debounceMs: number
  private readonly pending = new Map<string, PersistedSessionQueue>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly writes = new Map<string, Promise<void>>()

  constructor(options: SessionQueueStoreOptions) {
    this.rootDir = options.rootDir
    this.now = options.now ?? (() => Date.now())
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? DEFAULT_DEBOUNCE))
  }

  private fileFor(sessionRef: AgentSessionRef): string {
    return join(this.rootDir, sessionStoragePath(sessionRef), 'queue.json')
  }

  /** 防抖落盘：同一会话只保留最后一次快照。 */
  save(sessionRef: AgentSessionRef, turns: ReadonlyArray<PersistedQueueTurn>): void {
    const normalized = normalizeSessionRef(sessionRef)
    const key = sessionRefKey(normalized)
    const existing = this.timers.get(key)
    if (existing) clearTimeout(existing)
    this.pending.set(key, { version: 1, sessionRef: normalized, updatedAt: this.now(), turns: turns.map((turn) => ({ ...turn })) })
    const timer = setTimeout(() => {
      this.timers.delete(key)
      void this.flushKey(key)
    }, this.debounceMs)
    timer.unref?.()
    this.timers.set(key, timer)
  }

  private enqueueWrite(key: string, task: () => Promise<void>): Promise<void> {
    const previous = this.writes.get(key) ?? Promise.resolve()
    const next = previous.then(task, task)
    this.writes.set(key, next)
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.writes.get(key) === next) this.writes.delete(key)
      })
    return next
  }

  private async flushKey(key: string): Promise<void> {
    const entry = this.pending.get(key)
    if (!entry) return
    this.pending.delete(key)
    const file = this.fileFor(entry.sessionRef)
    const write = this.enqueueWrite(key, async () => {
      if (!entry.turns.length) {
        await rm(file, { force: true }).catch(() => undefined)
        return
      }
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      const payload = JSON.stringify(entry)
      await writeFile(tmp, payload, 'utf8')
      try {
        await rename(tmp, file)
      } catch {
        // Windows 下 rename 覆盖可能瞬时 EPERM（杀软/索引占用）：退回删除后重命名，最后直接写。
        await rm(file, { force: true }).catch(() => undefined)
        try {
          await rename(tmp, file)
        } catch {
          await writeFile(file, payload, 'utf8')
          await rm(tmp, { force: true }).catch(() => undefined)
        }
      }
    })
    await write.catch(() => undefined)
  }

  /** 立即写完指定会话（退订/关闭前调用）；缺省写完所有待处理会话。 */
  async flush(sessionRef?: AgentSessionRef): Promise<void> {
    if (sessionRef) {
      const key = sessionRefKey(normalizeSessionRef(sessionRef))
      const timer = this.timers.get(key)
      if (timer) {
        clearTimeout(timer)
        this.timers.delete(key)
      }
      await this.flushKey(key)
      await this.writes.get(key)?.catch(() => undefined)
      return
    }
    const keys = new Set([...this.timers.keys(), ...this.pending.keys()])
    for (const key of keys) {
      const timer = this.timers.get(key)
      if (timer) {
        clearTimeout(timer)
        this.timers.delete(key)
      }
      await this.flushKey(key)
    }
    await Promise.allSettled([...this.writes.values()])
  }

  /** 启动扫描：`<root>/<agent>/<project>/<hash>/queue.json`，损坏或非法文件直接跳过。 */
  async loadAll(): Promise<PersistedSessionQueue[]> {
    const results: PersistedSessionQueue[] = []
    let agents: string[]
    try {
      agents = (await readdir(this.rootDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return results
    }
    for (const agent of agents) {
      const agentDir = join(this.rootDir, agent)
      let projects: string[]
      try {
        projects = (await readdir(agentDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
      } catch {
        continue
      }
      for (const project of projects) {
        const projectDir = join(agentDir, project)
        let sessions: string[]
        try {
          sessions = (await readdir(projectDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
        } catch {
          continue
        }
        for (const session of sessions) {
          const file = join(projectDir, session, 'queue.json')
          let raw: unknown
          try {
            raw = JSON.parse(await readFile(file, 'utf8'))
          } catch {
            continue
          }
          const parsed = parseQueue(raw)
          if (parsed?.turns.length) results.push(parsed)
        }
      }
    }
    return results
  }

  async close(): Promise<void> {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    await this.flush()
  }
}
