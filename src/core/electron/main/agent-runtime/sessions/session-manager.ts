/**
 * 会话编排（docs/reference/agent-runtime-architecture.md §6 / §13.3）。
 *
 * 负责：会话元信息、发送/插话/排队、事件先落盘再归约发布、权限与 Elicitation 快照、
 * 模式/配置切换、归档与标题。协议细节由 SessionBackend（Adapter）提供，
 * ACP 通知通过 ingestAcpUpdate 映射成统一事件。
 */

import { type AcpSessionUpdateLike, mapAcpSessionUpdate } from '../../../../shared/agentRuntime/eventMapping'
import { sessionRefKey, sessionRefsEqual } from '../../../../shared/agentRuntime/sessionKeys'
import type {
  AgentAuthResult,
  AgentCapabilityDraft,
  AgentCapabilitySnapshot,
  AgentCreateSessionInput,
  AgentModeInfo,
  AgentModelInfo,
  AgentPermissionRequest,
  AgentPromptInput,
  AgentQueuedTurn,
  AgentRuntimeEvent,
  AgentRuntimeMessage,
  AgentRuntimeProtocol,
  AgentSessionMeta,
  AgentSessionRef,
  AgentSessionSummary,
  AgentSteerInput,
  AgentSteerResult,
  AgentThreadSnapshot,
} from '../../../../shared/agentRuntime/types'
import type { AgentEventBus } from '../events/event-bus'
import type { SessionEventStore } from '../events/event-store'
import { stripReplayedHistory } from './history-replay'
import type { PersistedQueueTurn, PersistedSessionQueue, SessionQueueStore } from './queue-store'
import { createEmptyThread, reduceThread, replayThread } from './thread-projection'
import { AgentTurnScheduler, type ScheduledTurn } from './turn-scheduler'

export interface SessionBackend {
  readonly agentId: string
  readonly connectionId: string
  readonly projectId: string | null
  readonly protocol: AgentRuntimeProtocol
  readonly capabilities: AgentCapabilitySnapshot
  readonly cwd?: string
  /** 该连接允许同时运行的会话数（ACP 由配置给出，native 缺省 1）。 */
  readonly concurrencySessions?: number
  /** 会话自己的工作目录；缺省回落到连接 cwd。 */
  sessionCwd?(ref: AgentSessionRef): string | undefined
  createSession(input: AgentCreateSessionInput): Promise<AgentSessionRef>
  loadSession?(sessionId: string, options?: { cwd?: string; mcpServers?: unknown[] }): Promise<AgentSessionRef>
  listSessions?(): Promise<AgentSessionRef[]>
  /** 历史列表的元信息版（title / updatedAt / cwd），优先于 listSessions 使用。 */
  listSessionSummaries?(): Promise<AgentSessionSummary[]>
  sendPrompt(ref: AgentSessionRef, input: AgentPromptInput): Promise<unknown>
  steer?(ref: AgentSessionRef, input: AgentSteerInput): Promise<AgentSteerResult>
  /** operationId 是当前轮的 native runId（外部发起、本进程没有 activeRun 记录时用它）。 */
  cancel(ref: AgentSessionRef, operationId?: string): void
  fork?(ref: AgentSessionRef): Promise<AgentSessionRef>
  closeSession?(ref: AgentSessionRef): Promise<void>
  /** 把标题同步给 Agent（ACP session/set_title）；返回 Agent 实际存储的标题。 */
  renameSession?(ref: AgentSessionRef, title: string): Promise<string | undefined>
  setMode?(ref: AgentSessionRef, modeId: string): Promise<void>
  setModel?(ref: AgentSessionRef, modelId: string): Promise<void>
  setConfigOption?(ref: AgentSessionRef, optionId: string, value: unknown): Promise<void>
  authenticate?(methodId: string): Promise<AgentAuthResult>
  /** 已有权威快照（native 的 threads/）：作为 load 基线，再叠加事件 */
  loadSnapshot?(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null>
  /**
   * 消费 load 期间 Agent 回放的历史（ACP）：本地无任何历史时落盘重建，否则丢弃。
   * 返回 true 表示确实写入了回放事件（调用方需要重新读取事件日志）。
   */
  consumeLoadReplay?(ref: AgentSessionRef, persist: boolean): Promise<boolean>
  /** 快照权威来源；缺省按 history.load 推断 */
  snapshotAuthority?: 'agent' | 'local'
  /** session/new / load 声明的可选模式；能力未开放时 UI 不渲染切换入口。 */
  initialModes?(ref: AgentSessionRef): AgentModeInfo[] | undefined
  /** session/new / load 声明的当前模式；缺省 UI 用清单首项兜底。 */
  initialMode?(ref: AgentSessionRef): string | undefined
  /** session/new / load 声明的可选模型与当前模型。 */
  initialModels?(ref: AgentSessionRef): AgentModelInfo[] | undefined
  initialModel?(ref: AgentSessionRef): string | undefined
  /** 会话建立后才能确认的能力（如 modes/configOptions 由 session/new 响应或通知暴露）。 */
  sessionCapabilities?(ref: AgentSessionRef): AgentCapabilityDraft | undefined
  close(reason?: string): Promise<void>
}

export interface AgentSessionManagerOptions {
  store: SessionEventStore
  bus: AgentEventBus
  now?: () => number
  /** 队列持久化：每次排队状态变化防抖落盘，重启后由 restoreQueues 恢复 */
  queueStore?: SessionQueueStore
  /** 快照变化回调：IPC / remote 在这里广播 */
  onSnapshotChange?: (snapshot: AgentThreadSnapshot) => void
  onSessionMetaChange?: (meta: AgentSessionMeta) => void
}

export type SessionSendMode = 'sent' | 'steer' | 'queued'

export interface SessionSendResult {
  mode: SessionSendMode
  operationId: string
  duplicate?: boolean
}

interface SessionRecord {
  meta: AgentSessionMeta
  backend: SessionBackend
  snapshot: AgentThreadSnapshot
  stream: { turnSeq: number; assistantMessageId: string; userMessageId: string }
  activeOperationId: string | null
  /** 最近一次读写/推进时间：空闲回收据此判断是否可以卸载内存记录。 */
  lastActivityAt: number
}

/** 卸载后的轻量占位：只留元信息与协议，下次访问再从事件存储恢复正文。 */
interface DormantSession {
  meta: AgentSessionMeta
  protocol: AgentRuntimeProtocol
}

function nowDefault(): number {
  return Date.now()
}

/** Agent 把宿主未取消的 prompt 直接返回 cancelled 后，退避多久重发一次。 */
const CANCELLED_PROMPT_RETRY_DELAY_MS = 600

function isCancelledPromptResult(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const stopReason = (value as { stopReason?: unknown }).stopReason
  return stopReason === 'cancelled' || stopReason === 'interrupted'
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 会话级能力补丁：只允许把响应/通知里已确认的项置 true，不覆盖连接级声明。 */
function applyCapabilityDraft(base: AgentCapabilitySnapshot, draft?: AgentCapabilityDraft): AgentCapabilitySnapshot {
  if (!draft) return base
  return {
    protocol: draft.protocol ?? base.protocol,
    protocolVersion: draft.protocolVersion ?? base.protocolVersion,
    actions: { ...base.actions, ...(draft.actions ?? {}) },
    history: { ...base.history, ...(draft.history ?? {}) },
    interactions: { ...base.interactions, ...(draft.interactions ?? {}) },
    subagents: { ...base.subagents, ...(draft.subagents ?? {}) },
    authentication: { ...base.authentication, ...(draft.authentication ?? {}) },
    mcp: { ...base.mcp, ...(draft.mcp ?? {}) },
  }
}

export class AgentSessionManager {
  private readonly options: AgentSessionManagerOptions
  private readonly now: () => number
  private readonly records = new Map<string, SessionRecord>()
  private readonly dormant = new Map<string, DormantSession>()
  private readonly scheduler = new AgentTurnScheduler()
  private readonly backends = new Map<string, SessionBackend>()
  private readonly pendingPrompts = new Map<string, AgentPromptInput>()
  /** shutdown 后仍有 Turn 在收尾：late emit 直接丢弃，避免往已清空记录里写事件。 */
  private disposed = false

  constructor(options: AgentSessionManagerOptions) {
    this.options = options
    this.now = options.now ?? nowDefault
  }

  registerBackend(backend: SessionBackend): void {
    this.backends.set(backend.connectionId, backend)
    // 并发上限跟随后端声明：超出部分由调度器按最早入队顺序排队，不会抢占运行中的轮次。
    this.scheduler.setConnectionConcurrency(backend.connectionId, backend.concurrencySessions ?? 1)
  }

  unregisterBackend(connectionId: string): void {
    this.backends.delete(connectionId)
  }

  getSnapshot(ref: AgentSessionRef): AgentThreadSnapshot | null {
    const record = this.records.get(sessionRefKey(ref))
    if (!record) return null
    record.lastActivityAt = this.now()
    return record.snapshot
  }

  /** 会话在存储侧被删除后丢掉内存记录，避免快照继续返回已不存在的会话。 */
  forgetSession(ref: AgentSessionRef): void {
    const key = sessionRefKey(ref)
    this.records.delete(key)
    this.dormant.delete(key)
  }

  getSessionMeta(ref: AgentSessionRef): AgentSessionMeta | null {
    const key = sessionRefKey(ref)
    return this.records.get(key)?.meta ?? this.dormant.get(key)?.meta ?? null
  }

  /** 内存里是否有可用的完整记录（区别于仅剩元信息的已卸载会话）。 */
  hasLiveRecord(ref: AgentSessionRef): boolean {
    return this.records.has(sessionRefKey(ref))
  }

  /** 记录当前绑定的 backend：连接被空闲回收后，调用方据此判断是否需要重新 load。 */
  getBackend(ref: AgentSessionRef): SessionBackend | null {
    return this.records.get(sessionRefKey(ref))?.backend ?? null
  }

  listSessions(): AgentSessionMeta[] {
    const metas = [...this.records.values()].map((record) => record.meta)
    for (const [key, dormant] of this.dormant) {
      if (!this.records.has(key)) metas.push(dormant.meta)
    }
    return metas.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  private recordOf(ref: AgentSessionRef): SessionRecord {
    const record = this.records.get(sessionRefKey(ref))
    if (!record) throw new Error(`Unknown agent session: ${ref.sessionId}`)
    return record
  }

  private backendFor(ref: AgentSessionRef): SessionBackend {
    const backend = this.backends.get(ref.connectionId)
    if (!backend) throw new Error(`No backend registered for connection ${ref.connectionId}`)
    return backend
  }

  private createMeta(ref: AgentSessionRef, backend: SessionBackend, title?: string): AgentSessionMeta {
    const at = this.now()
    const modes = backend.initialModes?.(ref)
    const mode = backend.initialMode?.(ref)
    const models = backend.initialModels?.(ref)
    const model = backend.initialModel?.(ref)
    return {
      ref,
      title: title ?? '新会话',
      state: 'active',
      connection: 'ready',
      auth: 'unknown',
      turn: { status: 'idle' },
      capabilities: applyCapabilityDraft(backend.capabilities, backend.sessionCapabilities?.(ref)),
      cwd: backend.sessionCwd?.(ref) ?? backend.cwd,
      createdAt: at,
      updatedAt: at,
      children: [],
      ...(modes?.length ? { availableModes: modes } : {}),
      ...(mode ? { mode } : {}),
      ...(models?.length ? { availableModels: models } : {}),
      ...(model ? { model } : {}),
    }
  }

  private ensureRecord(ref: AgentSessionRef, backend: SessionBackend, title?: string): SessionRecord {
    const key = sessionRefKey(ref)
    const existing = this.records.get(key)
    if (existing) return existing
    const dormant = this.dormant.get(key)
    if (dormant) this.dormant.delete(key)
    const meta = dormant
      ? {
          ...dormant.meta,
          ...(title ? { title } : {}),
        }
      : this.createMeta(ref, backend, title)
    const record: SessionRecord = {
      meta,
      backend,
      snapshot: createEmptyThread(meta),
      stream: { turnSeq: 0, assistantMessageId: `${ref.sessionId}:assistant:0`, userMessageId: `${ref.sessionId}:user:0` },
      activeOperationId: null,
      lastActivityAt: this.now(),
    }
    this.records.set(key, record)
    return record
  }

  /**
   * 把已卸载的休眠会话恢复成完整记录：从事件存储读回快照 + 事件重放。
   * 只发生在迟到的 Agent 通知或重新打开会话时，因此放开成异步即可。
   */
  private async hydrateDormantRecord(ref: AgentSessionRef): Promise<SessionRecord> {
    const key = sessionRefKey(ref)
    const existing = this.records.get(key)
    if (existing) return existing
    const dormant = this.dormant.get(key)
    if (!dormant) throw new Error(`Unknown agent session: ${ref.sessionId}`)
    this.dormant.delete(key)
    const backend = this.backends.get(ref.connectionId)
    const meta = dormant.meta
    const record: SessionRecord = {
      meta,
      // 连接已回收时保留协议即可：这里只用于事件落盘/归约，后续重新加载会换回真实 backend。
      backend: backend ?? ({ protocol: dormant.protocol } as SessionBackend),
      snapshot: createEmptyThread(meta),
      stream: { turnSeq: 0, assistantMessageId: `${ref.sessionId}:assistant:0`, userMessageId: `${ref.sessionId}:user:0` },
      activeOperationId: null,
      lastActivityAt: this.now(),
    }
    const read = await this.options.store.read(ref)
    let snapshot = createEmptyThread(meta)
    if (read.snapshot) {
      const restored = read.snapshot as AgentThreadSnapshot
      if (restored?.session?.ref) snapshot = { ...restored, session: { ...restored.session, ...meta } }
    } else {
      snapshot = { ...snapshot, session: meta }
    }
    const envelopes = stripReplayedHistory(read.events.map((event) => ({ sessionRef: event.sessionRef, event: event.payload as AgentRuntimeEvent })))
    snapshot = replayThread(snapshot, envelopes)
    snapshot = { ...snapshot, session: { ...snapshot.session, ...meta }, queue: this.queueSnapshot(ref) }
    record.snapshot = snapshot
    record.meta = snapshot.session
    this.syncTurnSeq(record, ref)
    this.records.set(key, record)
    return record
  }

  /** 供适配器在通知到达前确认休眠会话已恢复正文（避免把空记录当历史）。 */
  async restoreDormantSession(ref: AgentSessionRef): Promise<void> {
    if (this.records.has(sessionRefKey(ref))) return
    if (!this.dormant.has(sessionRefKey(ref))) return
    await this.hydrateDormantRecord(ref)
  }

  private async ensureRecordForEvent(ref: AgentSessionRef): Promise<SessionRecord> {
    const key = sessionRefKey(ref)
    const existing = this.records.get(key)
    if (existing) return existing
    if (this.dormant.has(key)) return this.hydrateDormantRecord(ref)
    throw new Error(`Unknown agent session: ${ref.sessionId}`)
  }

  /**
   * 空闲会话卸载条件：无运行中/待审批轮次、无排队/挂起交互，且距上次活动超过空闲时长。
   */
  private isIdleUnloadable(record: SessionRecord, idleMs: number, now: number): boolean {
    if (now - record.lastActivityAt < idleMs) return false
    const { status } = record.meta.turn
    if (status === 'running' || status === 'waiting-approval') return false
    if (record.activeOperationId !== null) return false
    if (this.scheduler.hasRunning(record.meta.ref)) return false
    if (this.scheduler.snapshot(record.meta.ref).length > 0) return false
    if (record.snapshot.pendingPermissions.length > 0) return false
    if ((record.snapshot.pendingElicitations?.length ?? 0) > 0) return false
    return true
  }

  listIdleSessions(idleMs: number, now = this.now()): AgentSessionRef[] {
    const refs: AgentSessionRef[] = []
    for (const record of this.records.values()) {
      if (this.isIdleUnloadable(record, idleMs, now)) refs.push(record.meta.ref)
    }
    return refs
  }

  /** 卸载空闲会话的完整快照，只保留休眠元信息；再次访问时按需从事件存储恢复。 */
  unloadIdleSession(ref: AgentSessionRef, idleMs: number, now = this.now()): boolean {
    const key = sessionRefKey(ref)
    const record = this.records.get(key)
    if (!record || !this.isIdleUnloadable(record, idleMs, now)) return false
    this.records.delete(key)
    this.dormant.set(key, { meta: record.meta, protocol: record.backend.protocol })
    return true
  }

  async createSession(backend: SessionBackend, input: AgentCreateSessionInput = {}, title?: string): Promise<AgentThreadSnapshot> {
    this.registerBackend(backend)
    const ref = await backend.createSession(input)
    const record = this.ensureRecord(ref, backend, title)
    record.lastActivityAt = this.now()
    // 会话建立期间的回放通知可能已经先登记了记录（标题为默认值）：这里补上调用方标题。
    if (title && record.meta.title !== title) {
      const meta = { ...record.meta, title, updatedAt: this.now() }
      record.meta = meta
      record.snapshot = { ...record.snapshot, session: { ...record.snapshot.session, title } }
    }
    await this.emit(ref, { type: 'session-updated', session: record.meta })
    return record.snapshot
  }

  /**
   * 有 load 能力时由 Agent 回放正文，否则用本地事件日志重建并标注 authority=local。
   * 重建始终从「快照基线 + 全部事件」重放，避免与内存里的实时快照叠加造成重复。
   */
  async loadSession(backend: SessionBackend, sessionId: string, options: { title?: string; cwd?: string; mcpServers?: unknown[] } = {}): Promise<AgentThreadSnapshot> {
    this.registerBackend(backend)
    const ref = backend.loadSession ? await backend.loadSession(sessionId, { ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}) }) : { agentId: backend.agentId, connectionId: backend.connectionId, projectId: backend.projectId, sessionId }
    const record = this.ensureRecord(ref, backend, options.title)
    record.backend = backend
    const modes = backend.initialModes?.(ref)
    const mode = backend.initialMode?.(ref)
    const models = backend.initialModels?.(ref)
    const model = backend.initialModel?.(ref)
    const sessionCwd = backend.sessionCwd?.(ref) ?? options.cwd ?? record.meta.cwd
    const meta: AgentSessionMeta = {
      ...record.meta,
      title: options.title ?? record.meta.title,
      capabilities: applyCapabilityDraft(backend.capabilities, backend.sessionCapabilities?.(ref)),
      updatedAt: this.now(),
      ...(sessionCwd ? { cwd: sessionCwd } : {}),
      ...(modes?.length ? { availableModes: modes } : {}),
      ...(mode ? { mode } : {}),
      ...(models?.length ? { availableModels: models } : {}),
      ...(model ? { model } : {}),
    }
    const read = await this.options.store.read(ref)
    let snapshot = createEmptyThread(meta)
    const seeded = backend.loadSnapshot ? await backend.loadSnapshot(ref) : null
    if (seeded) {
      snapshot = { ...seeded, session: { ...seeded.session, ...meta } }
    } else if (read.snapshot) {
      const restored = read.snapshot as AgentThreadSnapshot
      if (restored?.session?.ref) snapshot = { ...restored, session: { ...restored.session, ...meta } }
    }
    let envelopes = read.events.map((event) => ({ sessionRef: event.sessionRef, event: event.payload as AgentRuntimeEvent }))
    // Agent 历史回放块是本地事件的副本（重启恢复时尤其常见）：本地已有历史就整块跳过。
    envelopes = stripReplayedHistory(envelopes)
    // 本地没有任何历史（首次从 Agent 侧引入正文）：Agent 的 session/load 回放是唯一来源，
    // 先落盘成事件再按事件重放；本地已有历史时回放直接丢弃，避免 append 合并把正文追加一遍。
    if (!seeded && !read.snapshot && envelopes.length === 0 && backend.consumeLoadReplay) {
      const persisted = await backend.consumeLoadReplay(ref, true)
      if (persisted) {
        const reread = await this.options.store.read(ref)
        envelopes = reread.events.map((event) => ({ sessionRef: event.sessionRef, event: event.payload as AgentRuntimeEvent }))
      }
    } else {
      await backend.consumeLoadReplay?.(ref, false)
    }
    snapshot = replayThread(snapshot, envelopes)
    // meta 只补后端侧最新信息（能力/模式/路径）；轮次、归档状态、标题以事件重放为准，
    // 否则重启后会把「上次运行中/已归档」覆盖回初始值。
    const session: AgentSessionMeta = {
      ...snapshot.session,
      title: options.title ?? snapshot.session.title,
      capabilities: meta.capabilities,
      ...(meta.cwd !== undefined ? { cwd: meta.cwd } : {}),
      ...(meta.mode !== undefined ? { mode: meta.mode } : {}),
      ...(meta.availableModes?.length ? { availableModes: meta.availableModes } : {}),
      ...(meta.configOptions?.length ? { configOptions: meta.configOptions } : {}),
      ...(meta.parent ? { parent: meta.parent } : {}),
    }
    snapshot = {
      ...snapshot,
      authority: backend.snapshotAuthority ?? (backend.capabilities.history.load ? 'agent' : 'local'),
      replay: 'live',
      session,
    }
    snapshot = this.applyLiveQueue(ref, snapshot)
    record.snapshot = snapshot
    record.meta = snapshot.session
    record.lastActivityAt = this.now()
    // 重启/重开后继续发送：轮次序号接着历史走，别让 user:1 / assistant:1 覆盖旧消息。
    this.syncTurnSeq(record, ref)
    this.notifySnapshot(record)
    return snapshot
  }

  /**
   * 重放出的队列与进程内调度器可能不一致（崩溃前最后一次防抖写丢失、取消未落事件）：
   * 队列以调度器为准；重启后遗留的 running 轮次没有进程承载，改为 interrupted。
   */
  private applyLiveQueue(ref: AgentSessionRef, snapshot: AgentThreadSnapshot): AgentThreadSnapshot {
    const next: AgentThreadSnapshot = { ...snapshot, queue: this.queueSnapshot(ref) }
    if (next.session.turn.status === 'running' && !this.scheduler.hasRunning(ref)) {
      return { ...next, session: { ...next.session, turn: { status: 'failed', finishedAt: this.now(), errorCode: 'interrupted', delivery: 'unknown' } } }
    }
    return next
  }

  /** 队列状态变化后落盘；Prompt 正文随条目保存，重启后才能继续排队或被重发。 */
  private persistQueue(ref: AgentSessionRef): void {
    const store = this.options.queueStore
    if (!store) return
    const turns: PersistedQueueTurn[] = this.scheduler.snapshot(ref).map((turn) => {
      const prompt = this.pendingPrompts.get(turn.operationId)
      return { ...turn, ...(prompt ? { prompt } : {}) }
    })
    store.save(ref, turns)
    // 排队状态直接决定崩溃后是否重发：不等待防抖窗口，立即合并写入。
    void store.flush(ref).catch(() => undefined)
  }

  /** 启动恢复：queued 继续排队，sending 由调度器降级为 delivery-unknown，禁止自动重发。 */
  restoreQueues(entries: ReadonlyArray<PersistedSessionQueue>): void {
    const items: Array<{ sessionRef: AgentSessionRef; turn: AgentQueuedTurn }> = []
    for (const entry of entries) {
      for (const turn of entry.turns) {
        const { prompt, ...queued } = turn
        if (prompt) this.pendingPrompts.set(turn.operationId, prompt)
        items.push({ sessionRef: entry.sessionRef, turn: queued })
      }
    }
    this.scheduler.restore(items)
  }

  private notifySnapshot(record: SessionRecord): void {
    try {
      this.options.onSnapshotChange?.(record.snapshot)
      this.options.onSessionMetaChange?.(record.meta)
    } catch {
      /* 消费方异常不能打断归约 */
    }
  }

  /** 轮次序号从已有消息 id 的 `<session>:user|assistant:<n>` 后缀续上，避免重开后被 0/1 覆盖。 */
  private syncTurnSeq(record: SessionRecord, ref: AgentSessionRef): void {
    let max = record.stream.turnSeq
    for (const message of record.snapshot.messages) {
      const match = /:(?:user|assistant):(\d+)$/.exec(message.id)
      if (match) max = Math.max(max, Number(match[1]))
    }
    if (max === record.stream.turnSeq) return
    record.stream.turnSeq = max
    record.stream.assistantMessageId = `${ref.sessionId}:assistant:${max}`
    record.stream.userMessageId = `${ref.sessionId}:user:${max}`
  }

  private nextTurnStream(ref: AgentSessionRef): SessionRecord['stream'] {
    const record = this.recordOf(ref)
    record.stream.turnSeq += 1
    record.stream.assistantMessageId = `${ref.sessionId}:assistant:${record.stream.turnSeq}`
    record.stream.userMessageId = `${ref.sessionId}:user:${record.stream.turnSeq}`
    return record.stream
  }

  private async emit(ref: AgentSessionRef, event: AgentRuntimeEvent, protocolEventId?: string): Promise<void> {
    if (this.disposed) return
    const record = await this.ensureRecordForEvent(ref)
    await this.options.store.append({ sessionRef: ref, source: record.backend.protocol, eventType: event.type, payload: event, protocolEventId })
    const reduced = reduceThread(record.snapshot, { sessionRef: ref, event })
    const updatedAt = this.now()
    const session = { ...reduced.session, updatedAt }
    record.snapshot = { ...reduced, session }
    record.meta = session
    record.lastActivityAt = updatedAt
    this.notifySnapshot(record)
  }

  /** 非 ACP Adapter（native 等）把已归一化的事件交给统一落盘与归约。 */
  async applyEvent(ref: AgentSessionRef, event: AgentRuntimeEvent, protocolEventId?: string): Promise<void> {
    await this.emit(ref, event, protocolEventId)
  }

  /** 外部已有会话（如 native thread 首轮落盘后）注册进统一记录。 */
  registerSession(ref: AgentSessionRef, backend: SessionBackend, options: { title?: string } = {}): AgentThreadSnapshot {
    this.registerBackend(backend)
    return this.ensureRecord(ref, backend, options.title).snapshot
  }

  /** 只生成会话元信息用于列表展示，不建记录、不触发加载（ACP history.list 场景）。 */
  describeSession(ref: AgentSessionRef, backend: SessionBackend, title?: string): AgentSessionMeta {
    const key = sessionRefKey(ref)
    return this.records.get(key)?.meta ?? this.dormant.get(key)?.meta ?? this.createMeta(ref, backend, title)
  }

  /** ACP session/update → 事件；messageId / blockIndex 由会话流分配。 */
  async ingestAcpUpdate(ref: AgentSessionRef, update: AcpSessionUpdateLike, options: { protocolEventId?: string } = {}): Promise<void> {
    const record = await this.ensureRecordForEvent(ref)
    // Agent 自动命名：标题变更先落到会话 meta，再按原样透传留存（便于排查）。
    if (update.sessionUpdate === 'session_info_update' && typeof update.title === 'string') {
      await this.applyAgentTitle(ref, update.title)
    }
    const messageId = typeof update.messageId === 'string' ? update.messageId : update.sessionUpdate === 'user_message_chunk' ? record.stream.userMessageId : record.stream.assistantMessageId
    const blockIndex = typeof update.contentIndex === 'number' ? update.contentIndex : 0
    const mapping = mapAcpSessionUpdate({ sessionRef: ref, messageId, blockIndex, now: this.now() }, update)
    // 本轮运行中的 user_message_chunk 只是 Agent 对刚发 prompt 的回显；宿主已落过用户消息，跳过避免重复气泡。
    const skipLiveUserEcho = update.sessionUpdate === 'user_message_chunk' && record.activeOperationId !== null
    for (const event of mapping.events) {
      if (skipLiveUserEcho && event.type === 'message' && event.message.role === 'user') continue
      await this.emit(ref, event, options.protocolEventId)
    }
    for (const passthrough of mapping.passthrough) {
      await this.options.store.append({ sessionRef: ref, source: record.backend.protocol, eventType: `acp:${passthrough.kind}`, payload: passthrough, protocolEventId: options.protocolEventId })
    }
  }

  async ingestPermissionRequest(request: AgentPermissionRequest): Promise<void> {
    await this.emit(request.sessionRef, { type: 'permission-requested', request })
  }

  async resolvePermission(sessionRef: AgentSessionRef, requestId: string, approved: boolean): Promise<void> {
    await this.emit(sessionRef, { type: 'permission-resolved', requestId, approved })
  }

  async ingestElicitation(request: NonNullable<AgentThreadSnapshot['pendingElicitations']>[number]): Promise<void> {
    await this.emit(request.sessionRef, { type: 'elicitation-requested', request })
  }

  async resolveElicitation(sessionRef: AgentSessionRef, requestId: string, cancelled?: boolean): Promise<void> {
    await this.emit(sessionRef, { type: 'elicitation-resolved', requestId, cancelled })
  }

  /** 队列快照 + 正文预览：UI 队列卡展示用户输入，而不是内部 operationId。 */
  private queueSnapshot(ref: AgentSessionRef): AgentQueuedTurn[] {
    return this.scheduler.snapshot(ref).map((turn) => {
      const prompt = this.pendingPrompts.get(turn.operationId)
      const text = prompt?.text.trim()
      const imageCount = prompt?.attachments?.length
      const fileCount = prompt?.files?.length
      const noteCount = prompt?.contextNotes?.length
      return {
        ...turn,
        ...(text ? { text } : {}),
        ...(imageCount ? { imageCount } : {}),
        ...(fileCount ? { fileCount } : {}),
        ...(noteCount ? { noteCount } : {}),
      }
    })
  }

  /**
   * 插话：把一条输入注入正在跑的轮次。调用前必须已经从调度器里 withdraw，
   * 否则同一条消息既在队列里等着派发、又被注入进本轮，等于发两次。
   */
  private async steerPrompt(ref: AgentSessionRef, input: AgentPromptInput, backend: SessionBackend): Promise<SessionSendResult> {
    this.scheduler.withdraw(input.operationId)
    this.pendingPrompts.delete(input.operationId)
    const result = await backend.steer?.(ref, {
      text: input.text,
      operationId: input.operationId,
      ...(input.messageRef ? { messageRef: input.messageRef } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.files?.length ? { files: input.files } : {}),
      ...(input.contextNotes?.length ? { contextNotes: input.contextNotes } : {}),
    })
    this.persistQueue(ref)
    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    return { mode: result?.mode ?? 'steer', operationId: input.operationId }
  }

  async sendPrompt(ref: AgentSessionRef, input: AgentPromptInput): Promise<SessionSendResult> {
    const record = this.recordOf(ref)
    const backend = this.backendFor(ref)
    // 并发上限可能已随设置变化：每次派发前刷新，避免旧值把本可以并行的会话继续串行。
    this.scheduler.setConnectionConcurrency(ref.connectionId, backend.concurrencySessions ?? 1)
    // 「真的在跑」以进程内 activeOperationId / 调度器为准：重开后重放出的 running 没有承载进程，
    // 若继续按 running 排队，第一条消息会永远卡在队列里，所以这里要先探测出来按空闲处理。
    const actuallyRunning = record.activeOperationId !== null || this.scheduler.hasRunning(ref)
    const enqueued = this.scheduler.enqueue({ operationId: input.operationId, sessionRef: ref, messageRef: input.messageRef ?? input.operationId })
    this.pendingPrompts.set(input.operationId, input)
    if (enqueued.kind === 'completed') return { mode: 'queued', operationId: input.operationId, duplicate: true }
    if (enqueued.kind === 'existing') {
      const turn = enqueued.turn
      return { mode: turn.state === 'sending' ? 'sent' : 'queued', operationId: input.operationId, duplicate: true }
    }

    // 插话：仅在能力声明与真实运行中同时成立，且调用方没有显式要求排队。
    // 「排队等待」是用户设置，必须随消息一起送进来：队列真相在主进程，渲染层拦不住第二个窗口。
    if (input.intent !== 'queue' && actuallyRunning && record.meta.turn.status === 'running' && record.meta.capabilities.actions.steer && backend.steer) {
      return await this.steerPrompt(ref, input, backend)
    }

    if (!actuallyRunning) {
      // 空闲直接派发：不要先把这条消息广播成 queued，再立刻改成 sending——
      // 首发消息会因此闪一下「排队中」并短暂顶起排队徽标。
      this.drain()
      const turn = this.scheduler.snapshot(ref).find((item) => item.operationId === input.operationId)
      const mode = turn?.state === 'queued' ? 'queued' : 'sent'
      if (mode === 'queued') {
        await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
        this.persistQueue(ref)
      }
      return { mode, operationId: input.operationId }
    }

    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    this.persistQueue(ref)
    return { mode: 'queued', operationId: input.operationId }
  }

  private drain(): void {
    let next = this.scheduler.takeNext()
    while (next) {
      void this.runTurn(next)
      next = this.scheduler.takeNext()
    }
  }

  private async runTurn(turn: ScheduledTurn): Promise<void> {
    const ref = turn.sessionRef
    const record = this.records.get(sessionRefKey(ref))
    if (!record) {
      this.scheduler.finish(turn.operationId, 'failed')
      return
    }
    const startedAt = this.now()
    let parked = false
    record.activeOperationId = turn.operationId
    this.nextTurnStream(ref)
    const prompt = this.pendingPrompts.get(turn.operationId)
    // ACP 实时 prompt 不回显 user_message_chunk：宿主把用户输入落成本地消息，
    // 刷新、重开、回放都以它为准，渲染层不用再依赖一次性的乐观回显。
    if (record.backend.protocol === 'acp') {
      const input = prompt ?? { text: turn.messageRef, operationId: turn.operationId, messageRef: turn.messageRef }
      const userMessage: AgentRuntimeMessage = {
        id: record.stream.userMessageId,
        role: 'user',
        content: input.text,
        at: startedAt,
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
        ...(input.files?.length ? { files: input.files } : {}),
        ...(input.contextNotes?.length ? { contextNotes: input.contextNotes.map((note) => ({ ...note, kind: note.kind === 'browser-tab' || note.kind === 'browser-annotation' ? note.kind : ('other' as const) })) } : {}),
      }
      await this.emit(ref, { type: 'message', message: userMessage })
    }
    await this.emit(ref, { type: 'turn-updated', turn: { status: 'running', startedAt, operationId: turn.operationId, delivery: 'sent' } })
    const queue = this.queueSnapshot(ref)
    await this.emit(ref, { type: 'queue', queue })
    // 发送中状态必须尽快落盘：崩溃恢复据此判为 delivery-unknown，而不是重新排队造成重复发送。
    this.persistQueue(ref)
    const promptInput = prompt ?? { text: turn.messageRef, operationId: turn.operationId, messageRef: turn.messageRef }
    try {
      let result = await record.backend.sendPrompt(ref, promptInput)
      // ACP Agent 仍处于上一轮取消收尾时（如 CodeBuddy 的 cancel barrier），会把刚发出的 prompt
      // 直接返回 stopReason=cancelled；宿主并未取消这一轮，退避后重发一次，避免排队消息变成空白 completed 轮次。
      const hostCancelled = (): boolean => record.meta.turn.status === 'cancelled'
      if (record.backend.protocol === 'acp' && !hostCancelled() && isCancelledPromptResult(result)) {
        await delay(CANCELLED_PROMPT_RETRY_DELAY_MS)
        if (!hostCancelled()) result = await record.backend.sendPrompt(ref, promptInput)
      }
      if (record.activeOperationId === turn.operationId) record.activeOperationId = null
      if (hostCancelled()) {
        this.scheduler.finish(turn.operationId, 'cancelled')
      } else if (record.backend.protocol === 'acp' && isCancelledPromptResult(result)) {
        this.scheduler.finish(turn.operationId, 'cancelled')
        await this.emit(ref, { type: 'turn-updated', turn: { status: 'cancelled', finishedAt: this.now() } })
      } else {
        this.scheduler.finish(turn.operationId, 'completed')
        await this.emit(ref, { type: 'turn-updated', turn: { status: 'completed', finishedAt: this.now() } })
      }
    } catch (error) {
      if (record.activeOperationId === turn.operationId) record.activeOperationId = null
      const cancelled = (error as { code?: unknown }).code === 'cancelled'
      // 派发前就被拒（缺密钥、正文超长）：Agent 那边根本没收到这条消息，把它留在队列里标上原因，
      // 由队列卡提示重试或撤回——直接记成失败轮次等于丢用户写的内容。
      if ((error as { code?: unknown }).code === 'pre-dispatch-rejected') {
        parked = true
        this.scheduler.markDispatchError(turn.operationId, (error as Error).message || 'send-failed')
      } else {
        this.scheduler.finish(turn.operationId, cancelled ? 'cancelled' : 'failed')
        if (!cancelled) {
          const detail = (error as { detail?: unknown }).detail
          const errorCode = typeof detail === 'string' && detail ? detail : typeof (error as { code?: unknown }).code === 'number' ? String((error as { code: number }).code) : 'send-failed'
          // 完整错误原文（如 ACP Agent 返回的 429 限流说明）单独下发：errorCode 只用于分类标题，
          // 正文要靠 errorText 才能把「为什么没发出去」讲清楚，否则 UI 只剩一个光秃秃的 code。
          const message = error instanceof Error ? error.message : undefined
          const errorText = typeof message === 'string' && message ? message : typeof detail === 'string' && detail ? detail : undefined
          await this.emit(ref, { type: 'turn-updated', turn: { status: 'failed', finishedAt: this.now(), errorCode, delivery: 'sent', ...(errorText ? { errorText } : {}) } })
          await this.emit(ref, { type: 'error', errorCode, operationId: turn.operationId, ...(errorText ? { text: errorText } : {}) })
        }
      }
    } finally {
      // 停在队列里等重试的条目还要靠这份正文显示与重发，删了就等于把用户写的东西丢了。
      if (!parked) this.pendingPrompts.delete(turn.operationId)
      // 取消后新消息可能已经派发到同一会话：旧轮收尾不能清掉新轮的 activeOperationId。
      if (record.activeOperationId === turn.operationId) record.activeOperationId = null
      await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
      this.persistQueue(ref)
      this.drain()
    }
  }

  async cancel(ref: AgentSessionRef): Promise<void> {
    const record = this.recordOf(ref)
    const turn = record.meta.turn
    const turnOperationId = turn.status === 'running' || turn.status === 'waiting-approval' ? turn.operationId : undefined
    this.backendFor(ref).cancel(ref, record.activeOperationId ?? turnOperationId)
    const operationId = record.activeOperationId
    if (operationId) this.scheduler.finish(operationId, 'cancelled')
    record.activeOperationId = null
    await this.emit(ref, { type: 'turn-updated', turn: { status: 'cancelled', finishedAt: this.now() } })
    this.persistQueue(ref)
  }

  async setMode(ref: AgentSessionRef, modeId: string): Promise<void> {
    const backend = this.backendFor(ref)
    if (!backend.setMode) throw new Error('Backend does not support setMode')
    await backend.setMode(ref, modeId)
    await this.emit(ref, { type: 'mode', mode: modeId })
  }

  async setModel(ref: AgentSessionRef, modelId: string): Promise<void> {
    const backend = this.backendFor(ref)
    if (!backend.setModel) throw new Error('Backend does not support setModel')
    await backend.setModel(ref, modelId)
    const record = this.recordOf(ref)
    await this.emit(ref, { type: 'session-updated', session: { ...record.meta, model: modelId } })
  }

  async setConfigOption(ref: AgentSessionRef, optionId: string, value: unknown): Promise<void> {
    const backend = this.backendFor(ref)
    if (!backend.setConfigOption) throw new Error('Backend does not support setConfigOption')
    await backend.setConfigOption(ref, optionId, value)
    const record = this.recordOf(ref)
    const options = (record.meta.configOptions ?? []).map((option) => (option.id === optionId ? { ...option, currentValue: value as typeof option.currentValue } : option))
    await this.emit(ref, { type: 'config', options })
  }

  async fork(ref: AgentSessionRef, title?: string): Promise<AgentThreadSnapshot> {
    const backend = this.backendFor(ref)
    if (!backend.fork) throw new Error('Backend does not support fork')
    const child = await backend.fork(ref)
    const record = this.ensureRecord(child, backend, title)
    await this.emit(child, { type: 'session-updated', session: record.meta })
    return record.snapshot
  }

  async archive(ref: AgentSessionRef, archived: boolean): Promise<void> {
    const record = this.recordOf(ref)
    const meta: AgentSessionMeta = { ...record.meta, state: archived ? 'archived' : 'active', updatedAt: this.now() }
    record.meta = meta
    record.snapshot = { ...record.snapshot, session: meta }
    await this.emit(ref, { type: 'session-updated', session: meta })
  }

  async rename(ref: AgentSessionRef, title: string, options: { locked?: boolean } = {}): Promise<void> {
    const record = this.recordOf(ref)
    const meta: AgentSessionMeta = { ...record.meta, title, updatedAt: this.now(), ...(options.locked ? { titleLocked: true } : {}) }
    record.meta = meta
    record.snapshot = { ...record.snapshot, session: meta }
    await this.emit(ref, { type: 'session-updated', session: meta })
  }

  /**
   * Agent 自己改标题（ACP session_info_update）：用户手动命名过的会话保持用户标题，
   * 其余情况以 Agent 标题为准。返回是否真的更新。
   */
  async applyAgentTitle(ref: AgentSessionRef, title: string): Promise<boolean> {
    const record = this.records.get(sessionRefKey(ref))
    const next = title.trim()
    if (!record || !next || record.meta.titleLocked || record.meta.title === next) return false
    await this.emit(ref, { type: 'session-updated', session: { ...record.meta, title: next, updatedAt: this.now() } })
    return true
  }

  async closeSession(ref: AgentSessionRef): Promise<void> {
    const record = this.recordOf(ref)
    if (record.backend.closeSession) await record.backend.closeSession(ref)
    const meta: AgentSessionMeta = { ...record.meta, state: 'closed', updatedAt: this.now() }
    record.meta = meta
    await this.emit(ref, { type: 'session-updated', session: meta })
  }

  queuedTurns(ref: AgentSessionRef): AgentQueuedTurn[] {
    return this.queueSnapshot(ref)
  }

  /** 撤回仍在 queued 的发送；sending / delivery-unknown 不走这里。 */
  async removeQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    this.recordOf(ref)
    if (!this.scheduler.withdraw(operationId)) {
      // 条目可能已被消费（换了连接 / 崩溃恢复后重建）：仍广播一次真实队列，让界面清掉幽灵项。
      await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
      return false
    }
    this.pendingPrompts.delete(operationId)
    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    this.persistQueue(ref)
    this.drain()
    return true
  }

  /** 置顶仍在 queued 的发送：只改会话内顺序；空闲时立即派发。 */
  async promoteQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    this.recordOf(ref)
    if (!this.scheduler.promote(operationId)) {
      // 同 removeQueued：没找到条目也广播一次真实队列，避免界面停在幽灵项上。
      await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
      return false
    }
    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    this.persistQueue(ref)
    if (!this.scheduler.hasRunning(ref)) this.drain()
    return true
  }

  /** 拖拽排序：把这条排队项挪到同会话另一条的位置上。 */
  async reorderQueued(ref: AgentSessionRef, operationId: string, targetOperationId: string | null): Promise<boolean> {
    this.recordOf(ref)
    const moved = targetOperationId ? this.scheduler.reorder(operationId, targetOperationId) : this.scheduler.promote(operationId)
    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    this.persistQueue(ref)
    return moved
  }

  /**
   * 队列卡里的「插话」：把还在排队的这条从队列里摘出来、直接注入当前轮。
   * 与 sendPrompt 的插话分支共用一份实现，差别只在正文来自 pendingPrompts。
   */
  async injectQueued(ref: AgentSessionRef, operationId: string): Promise<SessionSendResult> {
    const record = this.recordOf(ref)
    const backend = this.backendFor(ref)
    const input = this.pendingPrompts.get(operationId)
    if (!input) throw new Error('queued-prompt-missing')
    // 已派发（sending）的条目不能注入：那轮已经在 Agent 那边跑着，再注入一次就是发两遍。
    const turn = this.scheduler.snapshot(ref).find((item) => item.operationId === operationId)
    if (!turn || turn.state !== 'queued') throw new Error('not-queued')
    if (!record.activeOperationId && !this.scheduler.hasRunning(ref)) throw new Error('no-active-run')
    if (!backend.steer) throw new Error('steer-unsupported')
    // 会话状态不是 running（审批等待/收尾）时注入点不存在：留在队列里等本轮结束更诚实。
    if (record.meta.turn.status !== 'running') {
      await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
      return { mode: 'queued', operationId }
    }
    return await this.steerPrompt(ref, input, backend)
  }

  /** 重试停在队列里的条目：清掉失败原因并重新调度。 */
  async retryQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    this.recordOf(ref)
    if (!this.scheduler.clearDispatchError(operationId)) return false
    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    this.persistQueue(ref)
    this.drain()
    return true
  }

  /** delivery-unknown：用户选择丢弃或重发后清理排期记录；重发由调用方重新提交 prompt。 */
  async resolveDeliveryUnknown(ref: AgentSessionRef, operationId: string): Promise<void> {
    this.recordOf(ref)
    this.scheduler.resolveDeliveryUnknown(operationId)
    this.pendingPrompts.delete(operationId)
    await this.emit(ref, { type: 'queue', queue: this.queueSnapshot(ref) })
    this.persistQueue(ref)
  }

  findSessionByRef(ref: AgentSessionRef): AgentSessionMeta | null {
    const records = [...this.records.values()]
    const found = records.find((record) => sessionRefsEqual(record.meta.ref, ref))
    if (found) return found.meta
    const dormant = [...this.dormant.values()].find((entry) => sessionRefsEqual(entry.meta.ref, ref))
    return dormant?.meta ?? null
  }

  async closeAll(reason = 'session manager shutdown'): Promise<void> {
    this.disposed = true
    await Promise.allSettled([...this.backends.values()].map((backend) => backend.close(reason)))
    this.backends.clear()
    this.records.clear()
    this.dormant.clear()
  }
}
