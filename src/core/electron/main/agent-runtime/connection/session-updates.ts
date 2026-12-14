/**
 * 未知会话通知缓冲（docs/reference/agent-runtime-architecture.md §5.4）。
 *
 * Agent 的通知只带 sessionId；session/new / session/load 还没完成时先缓冲，
 * 完成后按 generation 回放，避免上一轮失败请求的迟到通知串到新会话。
 * 上限与 Zed 同量级（1024 条 / 16MB），超限直接丢弃并记日志，不能无界增长。
 */
export interface SessionNotificationEntry {
  sessionId: string
  method: string
  params: unknown
  generation: number
  receivedAt: number
  bytes: number
}

export interface SessionNotificationBufferOptions {
  maxEntries?: number
  maxBytes?: number
  onOverflow?: (dropped: SessionNotificationEntry[]) => void
  now?: () => number
}

const DEFAULT_MAX_ENTRIES = 1024
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

function payloadBytes(method: string, params: unknown): number {
  try {
    return byteLength(`${method}\n${JSON.stringify(params)}`)
  } catch {
    return byteLength(method)
  }
}

export class SessionNotificationBuffer {
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly onOverflow?: (dropped: SessionNotificationEntry[]) => void
  private readonly now: () => number
  private readonly entries: SessionNotificationEntry[] = []
  private totalBytes = 0
  private generation = 0

  constructor(options: SessionNotificationBufferOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES))
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? DEFAULT_MAX_BYTES))
    this.onOverflow = options.onOverflow
    this.now = options.now ?? (() => Date.now())
  }

  get currentGeneration(): number {
    return this.generation
  }

  /** 每次 session/new / session/load 发起前递增，用于隔离失败请求的迟到通知。 */
  beginGeneration(): number {
    this.generation += 1
    return this.generation
  }

  push(sessionId: string, method: string, params: unknown): SessionNotificationEntry | null {
    if (!sessionId) return null
    const entry: SessionNotificationEntry = {
      sessionId,
      method,
      params,
      generation: this.generation,
      receivedAt: this.now(),
      bytes: payloadBytes(method, params),
    }
    this.entries.push(entry)
    this.totalBytes += entry.bytes
    const dropped = this.evict()
    if (this.onOverflow && dropped.length) this.onOverflow(dropped)
    return entry
  }

  private evict(): SessionNotificationEntry[] {
    const dropped: SessionNotificationEntry[] = []
    while (this.entries.length > this.maxEntries || (this.totalBytes > this.maxBytes && this.entries.length > 0)) {
      const removed = this.entries.shift()
      if (!removed) break
      this.totalBytes -= removed.bytes
      dropped.push(removed)
    }
    return dropped
  }

  /** 会话建立成功：回放该会话自 `sinceGeneration`（含）以来的通知并移除。 */
  take(sessionId: string, sinceGeneration?: number): SessionNotificationEntry[] {
    const since = sinceGeneration ?? 0
    const taken: SessionNotificationEntry[] = []
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const entry = this.entries[index]
      if (entry.sessionId !== sessionId) continue
      if (entry.generation >= since) {
        taken.unshift(entry)
      } else {
        // 旧 generation 的迟到通知：直接丢弃
      }
      this.totalBytes -= entry.bytes
      this.entries.splice(index, 1)
    }
    return taken
  }

  /** session/new 失败：丢弃该 generation 及其后到达的迟到通知。 */
  discardGeneration(generation: number): number {
    let removed = 0
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const entry = this.entries[index]
      if (entry.generation < generation) continue
      this.totalBytes -= entry.bytes
      this.entries.splice(index, 1)
      removed += 1
    }
    return removed
  }

  clear(): void {
    this.entries.length = 0
    this.totalBytes = 0
  }

  get usage(): { entries: number; bytes: number; generation: number } {
    return { entries: this.entries.length, bytes: this.totalBytes, generation: this.generation }
  }
}
