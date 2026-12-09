import type { RemoteScope } from '../../../../../../packages/remote-protocol/src'
import { EVENT_BUFFER_MAX_AGE_MS, EVENT_BUFFER_MAX_ENTRIES } from '../../../../../../packages/remote-protocol/src'
import type { BufferedEvent } from './buffer'
import { EventRingBuffer } from './buffer'

/**
 * 网关事件流：分配 streamId + 单调 seq（仅本进程生命周期内有效），
 * 并把事件放进短期缓冲供重连重放。按 Scope 的过滤发生在发送端。
 */
export class GatewayEventBridge {
  readonly streamId: string
  private seq = 0
  private readonly buffer: EventRingBuffer
  private readonly now: () => number

  constructor(options?: { streamId?: string; now?: () => number }) {
    this.now = options?.now ?? Date.now
    this.streamId = options?.streamId ?? crypto.randomUUID()
    this.buffer = new EventRingBuffer({
      maxEntries: EVENT_BUFFER_MAX_ENTRIES,
      maxAgeMs: EVENT_BUFFER_MAX_AGE_MS,
      now: this.now,
    })
  }

  publish(event: string, data: unknown, scope: RemoteScope | null): BufferedEvent {
    this.seq += 1
    const entry: BufferedEvent = { seq: this.seq, ts: this.now(), event, data, scope }
    this.buffer.push(entry)
    return entry
  }

  replayAfter(cursor: number): BufferedEvent[] | null {
    return this.buffer.replayAfter(cursor)
  }

  newestSeq(): number {
    return this.buffer.newestSeq()
  }
}
