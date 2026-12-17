/**
 * 会话事件存储（docs/reference/agent-runtime-architecture.md §6.4 / §13.3）。
 *
 * 协议：先追加并 fsync，落盘成功后才向总线发布；批量写入（默认 50ms 一批，顺序不变）。
 * 崩溃恢复：启动读取时丢弃「无换行 / JSON 解析失败 / 信封非法」的尾记录，
 * 截断到最后一条完整记录后继续追加；不重写历史、不截断中间行。
 * 至少一次接收 + 幂等归约：按 eventId 与 (sessionRef, source, protocolEventId) 去重。
 *
 * 隐私与资源上限（§8.2）：入库前先做单事件 4MiB 结构化截断，再用 shared redactor 脱敏；
 * 落盘 / 总线发布 / onPublished 远程帧都复用同一份已处理 payload。
 */
import { mkdir, open, readFile, rename, stat, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { conservativeCapabilities } from '../../../../shared/agentRuntime/capabilities'
import { AGENT_EVENT_SCHEMA_VERSION, type AgentStoredEvent, createStoredEvent, isAgentStoredEvent, storedEventDedupeKeys, toSessionEventEnvelope } from '../../../../shared/agentRuntime/eventEnvelope'
import { byteLength, redactAgentPayload } from '../../../../shared/agentRuntime/redaction'
import { normalizeSessionRef, sessionRefKey, sessionStoragePath } from '../../../../shared/agentRuntime/sessionKeys'
import { createEmptyThread, replayThread } from '../../../../shared/agentRuntime/threadProjection'
import type { AgentRuntimeEvent, AgentRuntimeProtocol, AgentSessionEventEnvelope, AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../../../shared/agentRuntime/types'
import { stripReplayedHistory } from '../sessions/history-replay'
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
  flushTask: Promise<void> | null
  bytes: number
  truncatedTail: boolean
  /** 压缩进行中：新事件必须等压缩结束再入队，否则会被 compact 的「清空日志」抹掉。 */
  compacting: Promise<void> | null
  /** 最近一次读写时间：空闲回收据此判断该会话状态是否可以释放。 */
  lastTouchedAt: number
}

const DEFAULT_FLUSH_INTERVAL = 50
/**
 * 单会话内存中的事件预算。磁盘事件日志保留完整历史，但内存里反复堆叠整段对话
 * （尤其 ACP 流式期间每块文本都是一条事件）会让主进程内存随对话长度线性飙升。
 * 到达阈值即把权威快照落盘、清空内存事件与去重索引；seq 保持单调，故可安全续写。
 */
const DEFAULT_MAX_IN_MEMORY_EVENTS = 2000
const DEFAULT_MAX_IN_MEMORY_BYTES = 8 * 1024 * 1024
/** 压缩后保留的最近去重键数量：既释放历史内存，又维持短期重复投递的幂等。 */
const COMPACT_DEDUPE_RETAIN = 512

/** 单事件序列化上限：超限结构化截断并标注（§8.2 默认单事件 4MiB）。 */
export const MAX_EVENT_BYTES = 4 * 1024 * 1024
/** 信封字段（eventId / sessionRef / 时间戳等）余量。 */
const EVENT_ENVELOPE_RESERVE_BYTES = 256
/** payload 预算下限，避免极端信封把预算压成 0。 */
const MIN_EVENT_PAYLOAD_BUDGET = 4096
/** 截断标记预留字节数。 */
const TRUNCATION_MARKER_RESERVE = 32
const TRUNCATED_TEXT_FALLBACK = '…[truncated]'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function safeStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}

/** payload 序列化后的 UTF-8 字节数；不可序列化（循环引用等）时视为无限大。 */
function payloadBytes(value: unknown): number {
  if (typeof value === 'string') return byteLength(value)
  const text = safeStringify(value)
  return text === null ? Number.POSITIVE_INFINITY : byteLength(text)
}

/** 按 UTF-8 字节上限切前缀，不拆代理对。 */
function sliceByBytes(text: string, limit: number): string {
  if (limit <= 0) return ''
  if (byteLength(text) <= limit) return text
  let bytes = 0
  let index = 0
  while (index < text.length) {
    const code = text.charCodeAt(index)
    let size = 1
    let step = 1
    if (code < 0x80) size = 1
    else if (code < 0x800) size = 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      size = 4
      step = 2
    } else size = 3
    if (bytes + size > limit) break
    bytes += size
    index += step
  }
  return text.slice(0, index)
}

/** 把文本截到预算内并追加 `…[truncated N bytes]`。 */
function fitText(text: string, budget: number): string {
  const total = byteLength(text)
  if (total <= budget) return text
  let allowance = Math.max(0, budget - TRUNCATION_MARKER_RESERVE)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const head = sliceByBytes(text, allowance)
    const marker = `…[truncated ${total - byteLength(head)} bytes]`
    if (byteLength(`${head}${marker}`) <= budget) return `${head}${marker}`
    allowance = Math.max(0, allowance - 8)
  }
  return `${sliceByBytes(text, Math.max(0, budget - byteLength(TRUNCATED_TEXT_FALLBACK)))}${TRUNCATED_TEXT_FALLBACK}`
}

/** 深拷贝并切断循环引用（与 shared redactor 一致：重复引用一律记作 '[circular]'）。 */
function clonePayload(value: unknown, seen: Set<object>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    return value.map((item) => clonePayload(item, seen))
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return '[circular]'
    seen.add(value)
    const copy: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) copy[key] = clonePayload(item, seen)
    return copy
  }
  return value
}

interface StringSlot {
  holder: Record<string, unknown> | unknown[]
  key: string | number
  value: string
  bytes: number
}

function writeSlot(slot: StringSlot, next: string): void {
  if (Array.isArray(slot.holder)) slot.holder[slot.key as number] = next
  else slot.holder[slot.key as string] = next
}

function collectStringSlots(value: unknown, slots: StringSlot[], seen: WeakSet<object>): void {
  if (Array.isArray(value)) {
    if (seen.has(value)) return
    seen.add(value)
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index]
      if (typeof item === 'string') slots.push({ holder: value, key: index, value: item, bytes: byteLength(item) })
      else collectStringSlots(item, slots, seen)
    }
    return
  }
  if (!isPlainObject(value)) return
  if (seen.has(value)) return
  seen.add(value)
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') slots.push({ holder: value, key, value: item, bytes: byteLength(item) })
    else collectStringSlots(item, slots, seen)
  }
}

/**
 * 结构化截断：保留非字符串字段与 type（归约需要），按字符串体积从大到小分配预算，
 * 截断的字符串追加 `…[truncated N bytes]`；预算仍不够时返回 null 交给调用方降级。
 */
function truncateStringFields(payload: Record<string, unknown> | unknown[], budget: number): unknown | null {
  const copy = clonePayload(payload, new Set())
  const slots: StringSlot[] = []
  collectStringSlots(copy, slots, new WeakSet())
  if (!slots.length) return null
  for (const slot of slots) writeSlot(slot, '')
  const overhead = payloadBytes(copy)
  for (const slot of slots) writeSlot(slot, slot.value)
  if (!Number.isFinite(overhead)) return null
  let remaining = budget - overhead
  if (remaining < 0) remaining = 0
  slots.sort((left, right) => right.bytes - left.bytes)
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]
    const allowance = Math.floor(remaining / (slots.length - index))
    const fitted = fitText(slot.value, Math.max(0, allowance))
    writeSlot(slot, fitted)
    remaining -= byteLength(fitted)
  }
  return copy
}

/**
 * 截断后的 JSON 可能因转义（换行 / 引号）比原文字节更多，逐级收紧预算重试，
 * 避免换行密集的终端输出直接降级成只剩元信息。
 */
function truncateStringFieldsWithin(payload: Record<string, unknown> | unknown[], budget: number): unknown | null {
  let fitBudget = budget
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = truncateStringFields(payload, fitBudget)
    if (candidate !== null && payloadBytes(candidate) <= budget) return candidate
    fitBudget = Math.floor(fitBudget / 2)
    if (fitBudget < 1024) break
  }
  return null
}

interface TruncatedPayload {
  payload: unknown
  truncated: boolean
}

/** 超预算即截断；保证 `payloadBytes(result.payload) <= budget`。 */
function truncateEventPayload(payload: unknown, budget: number): TruncatedPayload {
  let serializable = payload
  let measured = payloadBytes(payload)
  if (!Number.isFinite(measured)) {
    // 循环引用等不可序列化输入：先克隆成可序列化副本（重复引用 -> '[circular]'）
    serializable = clonePayload(payload, new Set())
    measured = payloadBytes(serializable)
    if (!Number.isFinite(measured)) serializable = payload
  }
  if (measured <= budget) return { payload: serializable, truncated: false }
  const originalBytes = Number.isFinite(measured) ? measured : 0
  if (typeof serializable === 'string') return { payload: fitText(serializable, budget), truncated: true }
  if (typeof serializable !== 'object' || serializable === null) return { payload: fitText(String(serializable), budget), truncated: true }
  if (Array.isArray(serializable) || isPlainObject(serializable)) {
    const truncatedValue = truncateStringFieldsWithin(serializable, budget)
    if (truncatedValue !== null) {
      if (isPlainObject(truncatedValue) && truncatedValue.truncated !== true) {
        truncatedValue.truncated = true
        if (payloadBytes(truncatedValue) > budget) delete truncatedValue.truncated
      }
      return { payload: truncatedValue, truncated: true }
    }
  }
  // 降级：只保留体积元信息与 type，保证归约与 UI 仍能识别这是一条被截断的事件。
  const fallback: Record<string, unknown> = { truncated: true, originalBytes }
  const type = (payload as { type?: unknown }).type
  if (typeof type === 'string') fallback.type = type
  return { payload: fallback, truncated: true }
}

interface PreparedEventPayload {
  payload: unknown
  redacted: boolean
  truncated: boolean
}

interface EnvelopeProbe {
  eventId: string
  seq: number
  sessionRef: AgentSessionRef
  source: AgentRuntimeProtocol
  eventType: string
  receivedAt: number
  schemaVersion: number
  protocolEventId?: string
}

/** payload 预算 = 单事件上限 − 本次信封开销 − 余量。 */
function payloadBudgetFor(probe: EnvelopeProbe): number {
  const text = safeStringify({ ...probe, payload: '' })
  const overhead = text === null ? EVENT_ENVELOPE_RESERVE_BYTES : byteLength(text)
  return Math.max(MIN_EVENT_PAYLOAD_BUDGET, MAX_EVENT_BYTES - overhead - EVENT_ENVELOPE_RESERVE_BYTES)
}

/** 入库前处理顺序：先截断（避免超长字符串反复走脱敏），再键值 / URL 脱敏。 */
function prepareEventPayload(payload: unknown, probe: EnvelopeProbe): PreparedEventPayload {
  const truncated = truncateEventPayload(payload, payloadBudgetFor(probe))
  const redacted = redactAgentPayload(truncated.payload)
  return { payload: redacted.value, redacted: redacted.redacted, truncated: truncated.truncated }
}

export class SessionEventStore {
  private readonly options: SessionEventStoreOptions
  private readonly states = new Map<string, SessionState>()
  private readonly now: () => number
  private readonly flushIntervalMs: number
  private readonly maxEvents: number
  private readonly maxBytes: number

  constructor(options: SessionEventStoreOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.flushIntervalMs = Math.max(0, Math.floor(options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL))
    this.maxEvents = Math.max(1, Math.floor(options.maxEvents ?? DEFAULT_MAX_IN_MEMORY_EVENTS))
    this.maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? DEFAULT_MAX_IN_MEMORY_BYTES))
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
      flushTask: null,
      bytes: 0,
      truncatedTail: false,
      compacting: null,
      lastTouchedAt: this.now(),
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
      let content: Buffer | null = null
      try {
        content = await readFile(this.eventsPath(state))
      } catch {
        /* 事件日志可能尚未创建：seq 仍要从已有快照恢复 */
      }
      if (content) {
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
      }
      // 压缩后事件日志为空，seq 只存在快照头里：不恢复会导致后续事件从 1 重新编号。
      try {
        const raw = JSON.parse(await readFile(join(state.dir, 'snapshot.json'), 'utf8'))
        if (isRecord(raw) && typeof raw.snapshotSeq === 'number' && Number.isFinite(raw.snapshotSeq)) {
          state.seq = Math.max(state.seq, raw.snapshotSeq)
        }
      } catch {
        /* 还没有快照 */
      }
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
    state.lastTouchedAt = this.now()
    await this.ensureLoaded(state)
    // 空闲回收可能已把状态从 map 里移除：换到新状态重新走一遍，避免写入脱离 map 的旧对象。
    const key = sessionRefKey(state.ref)
    if (this.states.get(key) !== state) return this.append(input)
    // 压缩会清空事件日志与内存索引：进行中时的新事件先等一等，避免被"清空"抹掉。
    if (state.compacting) await state.compacting
    if (this.states.get(key) !== state) return this.append(input)
    const eventId = input.eventId?.trim() || `${input.source}:${state.seq + state.pending.length + 1}`
    const seq = state.seq + state.pending.length + 1
    const receivedAt = input.receivedAt ?? this.now()
    const schemaVersion = input.schemaVersion ?? AGENT_EVENT_SCHEMA_VERSION
    // 入库前处理：先 4MiB 结构化截断，再脱敏；后续落盘 / 发布 / 远程帧复用同一份 payload。
    const prepared = prepareEventPayload(input.payload, {
      eventId,
      seq,
      sessionRef: state.ref,
      source: input.source,
      eventType: input.eventType,
      receivedAt,
      schemaVersion,
      protocolEventId: input.protocolEventId,
    })
    const candidate = createStoredEvent({
      eventId,
      seq,
      sessionRef: state.ref,
      source: input.source,
      eventType: input.eventType,
      payload: prepared.payload,
      protocolEventId: input.protocolEventId,
      receivedAt,
      schemaVersion,
      redacted: prepared.redacted,
      truncated: prepared.truncated,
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
    const compactTask = this.maybeCompact(state)
    // 触发压缩的那一次 append 也等压缩完成再 resolve：对调用方而言"超限即已压缩"是同步可见的，
    // 也避免调用方在压缩落盘前读到尚未清空的内存事件。
    return compactTask
      ? promise.then(async (event) => {
          await compactTask
          return event
        })
      : promise
  }

  /**
   * 内存预算超限时就地压缩：同步置 compacting 闸门，后续 append 会先等待，
   * 避免把新事件写进即将被清空的事件日志。快照由存储层从自身事件归约，
   * 不依赖调用方可能滞后的内存快照（ACP 流式通知可并发抵达）。
   */
  private maybeCompact(state: SessionState): Promise<void> | null {
    if (state.compacting) return state.compacting
    if (state.events.length <= this.maxEvents && state.bytes <= this.maxBytes) return null
    const task = this.compactState(state, undefined).finally(() => {
      if (state.compacting === task) state.compacting = null
    })
    state.compacting = task
    return task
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

  private flush(state: SessionState): Promise<void> {
    if (state.flushTask) return state.flushTask
    if (!state.pending.length) return Promise.resolve()
    const task = this.flushPending(state).finally(() => {
      if (state.flushTask === task) state.flushTask = null
    })
    state.flushTask = task
    return task
  }

  private async flushPending(state: SessionState): Promise<void> {
    // 写入期间新事件继续追加到 pending：批次必须留在 pending 直到落盘成功，
    // 否则并发 append 会用 state.seq + pending.length + 1 撞上在途批次的 seq/eventId，被去重逻辑静默丢弃。
    while (state.pending.length) {
      const batch = state.pending.slice()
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
        state.pending.splice(0, batch.length)
        for (const event of batch) {
          for (const key of storedEventDedupeKeys(event)) {
            state.seen.delete(key)
            state.pendingByKey.delete(key)
          }
        }
        const failedWaiters = state.waiters.filter((waiter) => failedIds.has(waiter.event.eventId))
        state.waiters = state.waiters.filter((waiter) => !failedIds.has(waiter.event.eventId))
        for (const waiter of failedWaiters) waiter.reject(new Error(`Failed to persist session event: ${message}`))
        continue
      }
      state.bytes += Buffer.byteLength(content)
      const batchIds = new Set(batch.map((event) => event.eventId))
      state.seq = Math.max(state.seq, batch[batch.length - 1].seq)
      state.pending.splice(0, batch.length)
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
    state.lastTouchedAt = this.now()
    await this.ensureLoaded(state)
    const key = sessionRefKey(state.ref)
    if (this.states.get(key) !== state) return this.read(sessionRef)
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

  /**
   * 从已有快照 + 当前内存事件归约出完整快照。压缩落盘用这份自算结果，
   * 避免依赖外部（manager）快照的时序——ACP 通知可能并发抵达，外部快照未必含最新事件。
   */
  private async reduceSnapshot(state: SessionState): Promise<AgentThreadSnapshot> {
    const protocol: AgentRuntimeProtocol = state.events[state.events.length - 1]?.source ?? 'acp'
    const first = state.events[0]?.receivedAt ?? this.now()
    const last = state.events[state.events.length - 1]?.receivedAt ?? first
    const base: AgentSessionMeta = {
      ref: state.ref,
      title: state.ref.sessionId,
      state: 'active',
      connection: 'disconnected',
      auth: 'unknown',
      turn: { status: 'idle' },
      capabilities: conservativeCapabilities(protocol),
      createdAt: first,
      updatedAt: last,
      children: [],
    }
    let snapshot = createEmptyThread(base)
    try {
      const raw = JSON.parse(await readFile(join(state.dir, 'snapshot.json'), 'utf8'))
      if (isRecord(raw) && isRecord(raw.snapshot)) {
        const restored = raw.snapshot as unknown as AgentThreadSnapshot
        if (restored?.session?.ref) snapshot = restored
      }
    } catch {
      /* 还没有历史快照 */
    }
    const envelopes = stripReplayedHistory(state.events.map((event) => ({ sessionRef: event.sessionRef, event: event.payload as AgentRuntimeEvent })))
    return replayThread(snapshot, envelopes)
  }

  /**
   * 压缩：写快照后清空事件日志与内存索引；seq 保持单调，后续事件从 seq+1 继续。
   * 显式传入 snapshot 时以它为准（兼容既有调用）；否则由存储层自行归约。
   * 并发调用共享同一个进行中的任务，不会重复落盘，也不会用旧快照覆盖新快照。
   */
  async compact(sessionRef: AgentSessionRef, snapshot?: unknown): Promise<void> {
    const state = this.stateFor(sessionRef)
    await this.ensureLoaded(state)
    if (state.compacting) return state.compacting
    const task = this.compactState(state, snapshot).finally(() => {
      if (state.compacting === task) state.compacting = null
    })
    state.compacting = task
    return task
  }

  private async compactState(state: SessionState, snapshot: unknown | undefined): Promise<void> {
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = null
    }
    await this.flush(state)
    const persistedSnapshot = snapshot ?? (await this.reduceSnapshot(state))
    const snapshotPath = join(state.dir, 'snapshot.json')
    const tmpPath = `${snapshotPath}.tmp`
    await writeFile(tmpPath, JSON.stringify({ snapshotSeq: state.seq, savedAt: this.now(), snapshot: persistedSnapshot }), 'utf8')
    await rename(tmpPath, snapshotPath)
    await writeFile(this.eventsPath(state), '', 'utf8')

    // 只清空 events 不足以省内存：seen 的每个去重键都指向同一事件对象，不清就会被
    // GC 根继续引用，等于"压缩了却没释放"。保留最近若干条去重键维持短期重复投递幂等，
    // 其余全部丢弃；events 已落进快照，历史不丢。
    const retainedKeys = new Set<string>()
    for (const event of state.events.slice(-COMPACT_DEDUPE_RETAIN)) {
      for (const key of storedEventDedupeKeys(event)) retainedKeys.add(key)
    }
    for (const key of [...state.seen.keys()]) {
      if (!retainedKeys.has(key)) state.seen.delete(key)
    }
    state.pendingByKey.clear()
    state.events = []
    state.bytes = 0
  }

  /**
   * 空闲会话内存回收：把内存事件压缩进快照后删除 states 条目，下次访问从磁盘惰性加载。
   * 有在途写入/压缩/等待者或近期被读写过时跳过，保证不打断流式与并发 append。
   */
  async releaseIdle(sessionRef: AgentSessionRef, idleMs: number): Promise<boolean> {
    const normalized = normalizeSessionRef(sessionRef)
    const key = sessionRefKey(normalized)
    const state = this.states.get(key)
    if (!state) return true
    if (this.now() - state.lastTouchedAt < idleMs) return false
    if (state.loading || state.compacting || state.flushTask || state.timer || state.pending.length > 0 || state.waiters.length > 0) return false
    if (state.events.length > 0) await this.compact(normalized)
    const current = this.states.get(key)
    if (current !== state) return false
    if (this.now() - state.lastTouchedAt < idleMs) return false
    if (state.loading || state.compacting || state.flushTask || state.timer || state.pending.length > 0 || state.waiters.length > 0) return false
    this.states.delete(key)
    return true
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
