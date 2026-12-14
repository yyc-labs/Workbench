/**
 * 会话事件存储（docs/reference/agent-runtime-architecture.md §6.4 / §13.3）。
 *
 * 协议：先追加并 fsync，落盘成功后才向总线发布；批量写入（默认 50ms 一批，顺序不变）。
 * 崩溃恢复：启动读取时丢弃「无换行 / JSON 解析失败 / 信封非法」的尾记录，
 * 截断到最后一条完整记录后继续追加；不重写历史、不截断中间行。
 * 至少一次接收 + 幂等归约：按 eventId 与 (sessionRef, source, protocolEventId) 去重。
 */
import { mkdir, open, readFile, rename, stat, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSessionEventEnvelope, AgentSessionRef, AgentRuntimeProtocol } from '../../../../shared/agentRuntime/types'
import { normalizeSessionRef, sessionRefKey, sessionStoragePath } from '../../../../shared/agentRuntime/sessionKeys'
import { AGENT_EVENT_SCHEMA_VERSION, createStoredEvent, isAgentStoredEvent, storedEventDedupeKeys, toSessionEventEnvelope, type AgentStoredEvent } from '../../../../shared/agentRuntime/eventEnvelope'
import type { AgentEventBus } from './event-bus'

export interface SessionEventStoreOptions {
  rootDir: string
  bus?: AgentEventBus
  /** 默认 50ms */
  flushIntervalMs?: number
  maxEvents?: number
  maxBytes?: number
  now?: () => number
  onTruncatedTail?: (sessionRef: AgentSessionRef, info: { droppedBytes: number; lastSeq: number }) => void
  /** 落盘并发布后回调（携带 seq / eventId），供 IPC / remote 广播带序信封。 */
  onPublished?: (event: AgentStoredEvent) => void
}

export interface AppendSessionEventInput {
  sessionRef: AgentSessionRef
  source: AgentRuntimeProtocol
  eventType: string
  payload: unknown
  eventId?: string
  protocolEventId?: string
  receivedAt?: number
  schemaVersion?: number
}

export interface SessionEventReadResult {
  events: AgentStoredEvent[]
  snapshot: unknown | null
  snapshotSeq: number | null
  truncatedTail: boolean
}

export interface SessionEventStoreStats {
  events: number
  bytes: number
  seq: number
}

interface SessionState {
  ref: AgentSessionRef
  dir: string
  loaded: boolean
  loading: Promise<void> | null
  seq: number
  seen: Map<string, AgentStoredEvent>
  events: AgentStoredEvent[]
  pending: AgentStoredEvent[]
  pendingByKey: Map<string, Promise<AgentStoredEvent>>
  waiters: Array<{ resolve: (event: AgentStoredEvent) => void; reject: (error: Error) => void; event: AgentStoredEvent }>
  timer: ReturnType<typeof setTimeout> | null
  bytes: number
  truncatedTail: boolean
}

const DEFAULT_FLUSH_INTERVAL = 50

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class SessionEventStore {
  private readonly options: SessionEventStoreOptions
  private readonly states = new Map<string, SessionState>()
  private readonly now: () => number
  private readonly flushIntervalMs: number

  constructor(options: SessionEventStoreOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.flushIntervalMs = Math.max(0, Math.floor(options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL))
  }

  private stateFor(ref: AgentSessionRef): SessionState {
    const normalized = normalizeSessionRef(ref)
    const key = sessionRefKey(normalized)
    const existing = this.states.get(key)
    if (existing) return existing
    const state: SessionState = {
      ref: normalized,
      dir: join(this.options.rootDir, sessionStoragePath(normalized)),
      loaded: false,
      loading: null,
      seq: 0,
      seen: new Map(),
      events: [],
      pending: [],
      pendingByKey: new Map(),
      waiters: [],
      timer: null,
      bytes: 0,
      truncatedTail: false,
    }
    this.states.set(key, state)
    return state
  }

  private eventsPath(state: SessionState): string {
    return join(state.dir, 'events.jsonl')
  }

  private async ensureLoaded(state: SessionState): Promise<void> {
    if (state.loaded) return
    if (state.loading) return state.loading
    state.loading = (async () => {
      await mkdir(state.dir, { recursive: true })
      let content: Buffer
      try {
        content = await readFile(this.eventsPath(state))
      } catch {
        state.loaded = true
        return
      }
      let offset = 0
      let validOffset = 0
      let truncatedTail = false
      while (offset < content.length) {
        const newline = content.indexOf(0x0a, offset)
        if (newline < 0) {
          truncatedTail = true
          break
        }
        const line = content.subarray(offset, newline).toString('utf8')
        offset = newline + 1
        if (!line.trim()) {
          validOffset = offset
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          truncatedTail = true
          break
        }
        if (!isAgentStoredEvent(parsed)) {
          truncatedTail = true
          break
        }
        const event = parsed as AgentStoredEvent
        this.indexEvent(state, event)
        validOffset = offset
      }
      if (truncatedTail) {
        state.truncatedTail = true
        await truncate(this.eventsPath(state), validOffset).catch(() => undefined)
        this.options.onTruncatedTail?.(state.ref, { droppedBytes: content.length - validOffset, lastSeq: state.seq })
      }
      state.bytes = validOffset
      state.loaded = true
    })()
    try {
      await state.loading
    } finally {
      state.loading = null
    }
  }

  private indexEvent(state: SessionState, event: AgentStoredEvent): void {
    state.events.push(event)
    state.seq = Math.max(state.seq, event.seq)
    for (const key of storedEventDedupeKeys(event)) state.seen.set(key, event)
  }

  /** 先落盘、后发布；同一 eventId 重复提交返回首次落盘的事件。 */
  async append(input: AppendSessionEventInput): Promise<AgentStoredEvent> {
    const state = this.stateFor(input.sessionRef)
    await this.ensureLoaded(state)
    const eventId = input.eventId?.trim() || `${input.source}:${state.seq + state.pending.length + 1}`
    const candidate = createStoredEvent({
      eventId,
      seq: state.seq + state.pending.length + 1,
      sessionRef: state.ref,
      source: input.source,
      eventType: input.eventType,
      payload: input.payload,
      protocolEventId: input.protocolEventId,
      receivedAt: input.receivedAt ?? this.now(),
      schemaVersion: input.schemaVersion ?? AGENT_EVENT_SCHEMA_VERSION,
    })
    for (const key of storedEventDedupeKeys(candidate)) {
      const pending = state.pendingByKey.get(key)
      if (pending) return pending
      const seen = state.seen.get(key)
      if (seen) return seen
    }
    const promise = new Promise<AgentStoredEvent>((resolve, reject) => {
      state.waiters.push({ resolve, reject, event: candidate })
    })
    for (const key of storedEventDedupeKeys(candidate)) {
      state.seen.set(key, candidate)
      state.pendingByKey.set(key, promise)
    }
    state.events.push(candidate)
    state.pending.push(candidate)
    this.scheduleFlush(state)
    return promise
  }

  private scheduleFlush(state: SessionState): void {
    if (state.timer) return
    state.timer = setTimeout(() => {
      state.timer = null
      void this.flush(state)
    }, this.flushIntervalMs)
    if (this.flushIntervalMs === 0) {
      // 0ms 仍走一次 timer，保证同批写入合并
      return
    }
  }

  private async flush(state: SessionState): Promise<void> {
    if (!state.pending.length) return
    const batch = state.pending.splice(0, state.pending.length)
    const content = `${batch.map((event) => JSON.stringify(event)).join('\n')}\n`
    try {
      const handle = await open(this.eventsPath(state), 'a')
      try {
        await handle.write(content, null, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failedIds = new Set(batch.map((event) => event.eventId))
      state.events = state.events.filter((event) => !failedIds.has(event.eventId))
      for (const event of batch) {
        for (const key of storedEventDedupeKeys(event)) {
          state.seen.delete(key)
          state.pendingByKey.delete(key)
        }
      }
      const failedWaiters = state.waiters.filter((waiter) => failedIds.has(waiter.event.eventId))
      state.waiters = state.waiters.filter((waiter) => !failedIds.has(waiter.event.eventId))
      for (const waiter of failedWaiters) waiter.reject(new Error(`Failed to persist session event: ${message}`))
      return
    }
    state.bytes += Buffer.byteLength(content)
    const batchIds = new Set(batch.map((event) => event.eventId))
    state.seq = Math.max(state.seq, batch[batch.length - 1].seq)
    for (const event of batch) {
      if (this.options.bus) this.options.bus.publish(toSessionEventEnvelope(event))
      this.options.onPublished?.(event)
    }
    const persisted = state.waiters.filter((waiter) => batchIds.has(waiter.event.eventId))
    state.waiters = state.waiters.filter((waiter) => !batchIds.has(waiter.event.eventId))
    for (const waiter of persisted) waiter.resolve(waiter.event)
    for (const event of batch) {
      for (const key of storedEventDedupeKeys(event)) state.pendingByKey.delete(key)
    }
  }

  async flushSession(sessionRef: AgentSessionRef): Promise<void> {
    const state = this.states.get(sessionRefKey(normalizeSessionRef(sessionRef)))
    if (!state) return
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    await this.flush(state)
  }

  async read(sessionRef: AgentSessionRef): Promise<SessionEventReadResult> {
    const state = this.stateFor(sessionRef)
    await this.ensureLoaded(state)
    let snapshot: unknown | null = null
    let snapshotSeq: number | null = null
    try {
      const raw = JSON.parse(await readFile(join(state.dir, 'snapshot.json'), 'utf8'))
      if (isRecord(raw)) {
        snapshot = raw.snapshot ?? null
        snapshotSeq = typeof raw.snapshotSeq === 'number' ? raw.snapshotSeq : null
      }
    } catch {
      /* 没有快照 */
    }
    return { events: [...state.events], snapshot, snapshotSeq, truncatedTail: state.truncatedTail }
  }

  /** 压缩：写快照后清空事件日志；seq 保持单调，后续事件从 seq+1 继续。 */
  async compact(sessionRef: AgentSessionRef, snapshot: unknown): Promise<void> {
    const state = this.stateFor(sessionRef)
    await this.ensureLoaded(state)
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    await this.flush(state)
    const snapshotPath = join(state.dir, 'snapshot.json')
    const tmpPath = `${snapshotPath}.tmp`
    await writeFile(tmpPath, JSON.stringify({ snapshotSeq: state.seq, savedAt: this.now(), snapshot }), 'utf8')
    await rename(tmpPath, snapshotPath)
    await writeFile(this.eventsPath(state), '', 'utf8')
    state.events = []
    state.bytes = 0
  }

  async stats(sessionRef: AgentSessionRef): Promise<SessionEventStoreStats> {
    const state = this.stateFor(sessionRef)
    await this.ensureLoaded(state)
    let bytes = state.bytes
    try {
      bytes = (await stat(this.eventsPath(state))).size
    } catch {
      /* 文件可能尚未创建 */
    }
    return { events: state.events.length, bytes, seq: state.seq }
  }

  async envelopeOf(event: AgentStoredEvent): Promise<AgentSessionEventEnvelope> {
    return toSessionEventEnvelope(event)
  }

  /** 关闭：尽量把未落盘批次写完。 */
  async close(): Promise<void> {
    await Promise.allSettled(
      [...this.states.values()].map(async (state) => {
        if (state.timer) {
          clearTimeout(state.timer)
          state.timer = null
        }
        await this.flush(state)
      }),
    )
  }
}
