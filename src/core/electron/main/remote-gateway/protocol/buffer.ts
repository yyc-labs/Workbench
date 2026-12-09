export interface BufferedEvent {
  seq: number
  ts: number
  event: string
  data: unknown
  /** 发送给设备前要求的最小 Scope；null = 已认证即可。 */
  scope: string | null
}

/** 网关扇出事件的短期环形缓冲：只做重放，不落盘（§8.3）。 */
export class EventRingBuffer {
  private readonly entries: BufferedEvent[] = []
  private readonly maxEntries: number
  private readonly maxAgeMs: number
  private readonly now: () => number

  constructor(options: { maxEntries: number; maxAgeMs: number; now?: () => number }) {
    this.maxEntries = options.maxEntries
    this.maxAgeMs = options.maxAgeMs
    this.now = options.now ?? Date.now
  }

  push(entry: BufferedEvent): void {
    this.entries.push(entry)
    this.prune()
  }

  /** 返回 seq > cursor 的事件；cursor 已过期时返回 null（调用方转为快照重同步）。 */
  replayAfter(cursor: number): BufferedEvent[] | null {
    this.prune()
    if (this.entries.length === 0) return cursor === 0 ? [] : null
    const first = this.entries[0]
    if (cursor < first.seq - 1) return null
    return this.entries.filter((entry) => entry.seq > cursor)
  }

  newestSeq(): number {
    const last = this.entries[this.entries.length - 1]
    return last?.seq ?? 0
  }

  private prune(): void {
    const cutoff = this.now() - this.maxAgeMs
    while (this.entries.length > 0 && (this.entries.length > this.maxEntries || this.entries[0].ts < cutoff)) {
      this.entries.shift()
    }
  }
}
