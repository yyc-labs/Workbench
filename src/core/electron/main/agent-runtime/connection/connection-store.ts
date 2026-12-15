/**
 * Agent 连接存储（docs/reference/agent-runtime-architecture.md §5.2 / §13.2）。
 *
 * 按 AgentConnectionKey（含 configFingerprint）复用进程；并发 getOrConnect 去重；
 * 空闲 TTL 回收；连接裁剪不删除会话历史，只结束进程。
 */
import { deriveConnectionId, normalizeConnectionKey } from '../../../../shared/agentRuntime/sessionKeys'
import type { AgentConnectionKey, AgentConnectionStatus } from '../../../../shared/agentRuntime/types'

export interface ManagedConnection {
  readonly connectionId: string
  readonly status: AgentConnectionStatus
  onStatusChange?(listener: (status: AgentConnectionStatus) => void): () => void
  close(reason?: string): Promise<void>
}

export interface AgentConnectionStoreOptions {
  connect: (key: AgentConnectionKey) => Promise<ManagedConnection>
  /** 空闲回收时间，默认 30 分钟 */
  idleTtlMs?: number
  now?: () => number
  schedule?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  cancelSchedule?: (handle: ReturnType<typeof setTimeout>) => void
  onConnectionStatus?: (connection: ManagedConnection, status: AgentConnectionStatus) => void
}

export interface AgentConnectionSnapshot {
  connectionId: string
  key: AgentConnectionKey
  status: AgentConnectionStatus
  lastUsedAt: number
}

interface StoreEntry {
  key: AgentConnectionKey
  connection: ManagedConnection
  lastUsedAt: number
  idleTimer: ReturnType<typeof setTimeout> | null
  unsubscribe: (() => void) | null
}

/** 空闲回收时间：默认 30 分钟；连接活动期间由 touch 续期，避免离开一会儿就冷启动。 */
const DEFAULT_IDLE_TTL = 30 * 60 * 1000

const ACTIVE_STATUSES: AgentConnectionStatus[] = ['starting', 'authenticating', 'ready']

export class AgentConnectionStore {
  private readonly options: AgentConnectionStoreOptions
  private readonly idleTtlMs: number
  private readonly now: () => number
  private readonly schedule: NonNullable<AgentConnectionStoreOptions['schedule']>
  private readonly cancelSchedule: NonNullable<AgentConnectionStoreOptions['cancelSchedule']>
  private readonly entries = new Map<string, StoreEntry>()
  private readonly inflight = new Map<string, Promise<ManagedConnection>>()

  constructor(options: AgentConnectionStoreOptions) {
    this.options = options
    this.idleTtlMs = Math.max(1000, Math.floor(options.idleTtlMs ?? DEFAULT_IDLE_TTL))
    this.now = options.now ?? (() => Date.now())
    this.schedule = options.schedule ?? ((callback, ms) => setTimeout(callback, ms))
    this.cancelSchedule = options.cancelSchedule ?? ((handle) => clearTimeout(handle))
  }

  get size(): number {
    return this.entries.size
  }

  get(connectionId: string): ManagedConnection | undefined {
    return this.entries.get(connectionId)?.connection
  }

  list(): ManagedConnection[] {
    return [...this.entries.values()].map((entry) => entry.connection)
  }

  /** 设置页连接列表：只读快照，关闭仍走 close()。 */
  listSnapshots(): AgentConnectionSnapshot[] {
    return [...this.entries.entries()].map(([connectionId, entry]) => ({
      connectionId,
      key: entry.key,
      status: entry.connection.status,
      lastUsedAt: entry.lastUsedAt,
    }))
  }

  /** 连接活动时调用，重置空闲计时；会话运行期间必须持续 touch。 */
  touch(connectionId: string): void {
    const entry = this.entries.get(connectionId)
    if (!entry) return
    entry.lastUsedAt = this.now()
    this.armIdleTimer(connectionId, entry)
  }

  private armIdleTimer(connectionId: string, entry: StoreEntry): void {
    if (entry.idleTimer) this.cancelSchedule(entry.idleTimer)
    entry.idleTimer = this.schedule(() => {
      const current = this.entries.get(connectionId)
      if (current !== entry) return
      if (this.now() - entry.lastUsedAt < this.idleTtlMs) {
        this.armIdleTimer(connectionId, entry)
        return
      }
      void this.close(connectionId, 'idle ttl')
    }, this.idleTtlMs)
  }

  private watchStatus(connectionId: string, connection: ManagedConnection): () => void {
    if (!connection.onStatusChange) return () => undefined
    return connection.onStatusChange((status) => {
      this.options.onConnectionStatus?.(connection, status)
      if (status === 'failed') {
        void this.close(connectionId, 'connection failed')
      }
    })
  }

  async getOrConnect(key: AgentConnectionKey): Promise<ManagedConnection> {
    const normalized = normalizeConnectionKey(key)
    const connectionId = deriveConnectionId(normalized)
    const existing = this.entries.get(connectionId)
    if (existing && ACTIVE_STATUSES.includes(existing.connection.status)) {
      this.touch(connectionId)
      return existing.connection
    }
    if (existing) await this.close(connectionId, 'reconnect')

    const pending = this.inflight.get(connectionId)
    if (pending) return pending

    const task = (async () => {
      const connection = await this.options.connect(normalized)
      if (connection.connectionId !== connectionId) {
        throw new Error(`Connection id mismatch: expected ${connectionId}, got ${connection.connectionId}`)
      }
      const entry: StoreEntry = {
        key: normalized,
        connection,
        lastUsedAt: this.now(),
        idleTimer: null,
        unsubscribe: null,
      }
      entry.unsubscribe = this.watchStatus(connectionId, connection)
      this.entries.set(connectionId, entry)
      this.armIdleTimer(connectionId, entry)
      return connection
    })()
    this.inflight.set(connectionId, task)
    try {
      return await task
    } finally {
      this.inflight.delete(connectionId)
    }
  }

  /** 配置变更 / 项目关闭时按谓词裁剪；不触碰事件存储里的会话历史。 */
  async closeMatching(predicate: (key: AgentConnectionKey) => boolean, reason = 'connection reaped'): Promise<number> {
    const targets = [...this.entries.entries()].filter(([, entry]) => predicate(entry.key)).map(([connectionId]) => connectionId)
    await Promise.allSettled(targets.map((connectionId) => this.close(connectionId, reason)))
    return targets.length
  }

  async close(connectionId: string, reason = 'connection closed'): Promise<void> {
    const entry = this.entries.get(connectionId)
    if (!entry) return
    this.entries.delete(connectionId)
    if (entry.idleTimer) this.cancelSchedule(entry.idleTimer)
    entry.unsubscribe?.()
    await entry.connection.close(reason).catch(() => undefined)
  }

  async closeAll(reason = 'connection store shutdown'): Promise<void> {
    await Promise.allSettled([...this.entries.keys()].map((connectionId) => this.close(connectionId, reason)))
  }
}
