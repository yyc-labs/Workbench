/**
 * native Adapter（docs/reference/agent-runtime-architecture.md §9.2 / §13.4）。
 *
 * 包装现有 LocalAgentService：run / thread 映射到统一 Session/Thread，
 * 实时事件由 `ingestNativeEvent` 归一后落盘归约；不改变本机 Agent 的存储与 ReAct 循环。
 */
import type {
  AgentCapabilitySnapshot,
  AgentConnectionStatus,
  AgentCreateSessionInput,
  AgentSessionEventEnvelope,
  AgentPromptInput,
  AgentRuntimeMessage,
  AgentRuntimeProtocol,
  AgentRuntimeSessionExtras,
  AgentSessionMeta,
  AgentSessionRef,
  AgentSteerInput,
  AgentSteerResult,
  AgentThreadSnapshot,
  AgentTurnState,
} from '../../../../../shared/agentRuntime/types'
import { conservativeCapabilities } from '../../../../../shared/agentRuntime/capabilities'
import { deriveConnectionId, sessionRefKey } from '../../../../../shared/agentRuntime/sessionKeys'
import type { AgentSessionListResult, AgentSessionQuery, AgentSessionRepository } from '../../../../../shared/agentRuntime/repository'
import type { LocalAgentCommandRule } from '../../../../../shared/localAgent/commandRules'
import { groupLocalAgentThreads } from '../../../../../shared/localAgent/threads'
import type {
  LocalAgentArchivedThread,
  LocalAgentChangeDiffResult,
  LocalAgentCheckpointPreview,
  LocalAgentCheckpointRestoreResult,
  LocalAgentCompressResult,
  LocalAgentDeleteRunResult,
  LocalAgentDeleteThreadResult,
  LocalAgentMessage,
  LocalAgentRunContextView,
  LocalAgentRunDetail,
  LocalAgentRunEvent,
  LocalAgentRunStatus,
  LocalAgentRunSummary,
  LocalAgentStartRunRequest,
  LocalAgentStartRunResult,
  LocalAgentSteerInput,
  LocalAgentSteerResult,
  LocalAgentStoragePaths,
  LocalAgentSubagentTranscript,
  LocalAgentThreadPromptStatus,
  LocalAgentThreadSummary,
  LocalAgentUndoResult,
} from '../../../../../shared/localAgent/types'
import { localAgentThreadArchiveKey } from '../../../../../shared/localAgent/types'
import type { AgentAdapterLike } from '../adapter'
import type { AgentSessionManager, SessionBackend } from '../../sessions/session-manager'

export interface NativeAgentSource {
  listRuns(projectId?: string): Promise<LocalAgentRunSummary[]>
  getThread(projectId: string, threadId: string): Promise<LocalAgentRunDetail[]>
  listArchivedThreads(projectId?: string): Promise<LocalAgentArchivedThread[]>
  startRun(request: LocalAgentStartRunRequest): Promise<LocalAgentStartRunResult>
  steerRun(projectId: string, runId: string, input: LocalAgentSteerInput): Promise<LocalAgentSteerResult>
  cancelRun(projectId: string, runId: string): boolean
  renameThread?(projectId: string, threadId: string, title: string): Promise<{ ok: boolean; error?: string }>
  setThreadArchived?(projectId: string, threadId: string, archived: boolean): Promise<{ ok: boolean; error?: string }>
  /** LocalAgentService 的项目级队列（runId 有序，队首在前）。 */
  listQueued?(projectId: string): Promise<string[]>
  removeQueued?(projectId: string, runId: string): Promise<{ ok: boolean; reason?: string }>
  promoteQueued?(projectId: string, runId: string): Promise<{ ok: boolean; reason?: string }>
  // native 专属会话能力：统一层只做命名空间门面，存储与语义仍由 LocalAgentService 决定。
  undoRun?(projectId: string, runId: string): Promise<LocalAgentUndoResult>
  compressContext?(projectId: string, threadId: string): Promise<LocalAgentCompressResult>
  getThreadPromptStatus?(projectId: string, threadId: string): Promise<LocalAgentThreadPromptStatus>
  getRunContext?(projectId: string, runId: string): Promise<LocalAgentRunContextView>
  getChangeDiff?(projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number): Promise<LocalAgentChangeDiffResult>
  previewCheckpoint?(projectId: string, runId: string): Promise<LocalAgentCheckpointPreview>
  restoreCheckpoint?(projectId: string, runId: string, paths: string[], removeUntracked: string[]): Promise<LocalAgentCheckpointRestoreResult>
  listCommandRules?(projectId: string): { rules: LocalAgentCommandRule[]; file: string }
  addCommandRules?(projectId: string, rules: LocalAgentCommandRule[]): LocalAgentCommandRule[]
  removeCommandRule?(projectId: string, pattern: string): LocalAgentCommandRule[]
  getStoragePaths?(projectId: string, threadId: string | null): LocalAgentStoragePaths
  deleteThread?(projectId: string, threadId: string): Promise<LocalAgentDeleteThreadResult>
  deleteRun?(projectId: string, runId: string): Promise<LocalAgentDeleteRunResult>
  readSubagentTranscript?(filePath: string): Promise<LocalAgentSubagentTranscript | null>
}

export interface NativeAgentAdapterOptions {
  source: NativeAgentSource
  sessionManager: AgentSessionManager
  /** 发送时使用的模型 id（现有模型配置由装配层解析） */
  resolveModelId: (projectId: string) => string
  /** 会话估算花费：按线程聚合 run 由装配层计算，不传则目录不带金额。 */
  resolveThreadSpend?: (runs: LocalAgentRunSummary[]) => { CNY?: number; USD?: number } | undefined
  agentId?: string
  now?: () => number
}

function mapRunStatus(status: LocalAgentRunStatus, summary: LocalAgentRunSummary): AgentTurnState {
  switch (status) {
    case 'queued':
      return { status: 'queued', queuePosition: summary.queuePosition ?? 1, operationId: summary.id }
    case 'running':
    case 'retrying':
      return { status: 'running', startedAt: summary.startedAt, operationId: summary.id, delivery: 'sent' }
    case 'waiting-approval':
      return { status: 'waiting-approval', requestId: summary.id, operationId: summary.id }
    case 'success':
      return { status: 'completed', finishedAt: summary.endedAt ?? summary.startedAt }
    case 'failed':
    case 'stalled':
      return { status: 'failed', finishedAt: summary.endedAt ?? summary.startedAt, errorCode: summary.errorCode ?? 'failed', delivery: 'sent' }
    case 'cancelled':
    case 'undone':
      return { status: 'cancelled', finishedAt: summary.endedAt ?? summary.startedAt }
    default:
      return { status: 'idle' }
  }
}

function toSessionExtras(details: LocalAgentRunDetail[]): AgentRuntimeSessionExtras {
  return {
    runs: details.map((detail) => ({
      summary: detail.summary,
      messageIds: detail.messages.map((message) => message.id),
      changes: detail.changes,
      journal: detail.journal,
    })),
  }
}

function isFinalRunStatus(status: string): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled' || status === 'undone' || status === 'stalled'
}

function toRuntimeMessage(message: LocalAgentMessage, runId?: string): AgentRuntimeMessage {
  const blocks: NonNullable<AgentRuntimeMessage['blocks']> = []
  if (message.content) blocks.push({ blockId: `${message.id}:0:text`, kind: 'text', text: message.content, status: 'complete' })
  if (message.reasoning) blocks.push({ blockId: `${message.id}:1:reasoning`, kind: 'reasoning', text: message.reasoning, status: 'complete' })
  if (message.tool) blocks.push({ blockId: `${message.id}:2:tool-call`, kind: 'tool-call', toolCallId: message.tool.callId })
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    at: message.at,
    reasoning: message.reasoning,
    attachments: message.attachments,
    files: message.files,
    contextNotes: message.contextNotes,
    tool: message.tool,
    pending: message.pending,
    stream: message.stream,
    compressSummary: message.compressSummary,
    interjection: message.interjection,
    source: 'native',
    blocks: blocks.length ? blocks : undefined,
    ...(runId ? { runId } : {}),
  }
}

export class NativeSessionRepository implements AgentSessionRepository {
  constructor(private readonly adapter: NativeAgentAdapter) {}

  private metaFromThread(thread: LocalAgentThreadSummary, projectPath: string | undefined, ref: AgentSessionRef, spend?: { CNY?: number; USD?: number }): AgentSessionMeta {
    return {
      ref,
      title: thread.title,
      state: thread.archivedAt ? 'archived' : 'active',
      connection: 'ready',
      auth: 'authenticated',
      turn: mapRunStatus(thread.status, { id: thread.lastRunId, startedAt: thread.updatedAt, endedAt: thread.updatedAt, queuePosition: null } as unknown as LocalAgentRunSummary),
      capabilities: this.adapter.capabilities(),
      cwd: projectPath ?? thread.projectPath,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      children: [],
      nativeThread: spend ? { ...thread, spend } : thread,
    }
  }

  async list(query: AgentSessionQuery): Promise<AgentSessionListResult> {
    const runs = await this.adapter.source.listRuns(query.projectId ?? undefined)
    const archived = await this.adapter.source.listArchivedThreads(query.projectId ?? undefined).catch(() => [])
    const archivedMap = new Map(archived.map((item) => [localAgentThreadArchiveKey(item.projectId, item.threadId), item.archivedAt]))
    const threads = groupLocalAgentThreads(runs, archivedMap).filter((thread) => (query.agentId ? query.agentId === 'native' : true))
    const runsByThread = new Map<string, LocalAgentRunSummary[]>()
    for (const run of runs) {
      const threadId = run.threadId ?? run.id
      const bucket = runsByThread.get(threadId) ?? []
      bucket.push(run)
      runsByThread.set(threadId, bucket)
    }
    const offset = query.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0
    const page = threads.slice(offset, offset + query.limit)
    const items = page.map((thread) => {
      const ref = this.adapter.refFor(thread.projectId, thread.id, thread.projectPath)
      const spend = this.adapter.resolveThreadSpend(runsByThread.get(thread.id) ?? [])
      return this.metaFromThread(thread, thread.projectPath, ref, spend)
    })
    const next = offset + items.length
    return { items, nextCursor: next < threads.length ? String(next) : undefined }
  }

  async get(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null> {
    if (!ref.projectId) return null
    const runs = await this.adapter.source.listRuns(ref.projectId)
    const archived = await this.adapter.source.listArchivedThreads(ref.projectId).catch(() => [])
    const archivedMap = new Map(archived.map((item) => [localAgentThreadArchiveKey(item.projectId, item.threadId), item.archivedAt]))
    const thread = groupLocalAgentThreads(runs, archivedMap).find((item) => item.id === ref.sessionId)
    if (!thread) return null
    const details = await this.adapter.source.getThread(thread.projectId, thread.id)
    const messages = details.flatMap((detail) => detail.messages.map((message) => toRuntimeMessage(message, detail.summary.id)))
    const last = details.at(-1)?.summary
    const meta = this.metaFromThread(thread, thread.projectPath, ref)
    if (last) meta.turn = mapRunStatus(last.status, last)
    return {
      session: meta,
      authority: 'local',
      replay: 'live',
      messages,
      children: [],
      pendingPermissions: [],
      pendingElicitations: [],
      queue: [],
      usage: last?.usage,
      extras: toSessionExtras(details),
    }
  }

  subscribe(ref: AgentSessionRef, listener: (envelope: AgentSessionEventEnvelope) => void): () => void {
    return this.adapter.subscribe(ref, listener as (envelope: { sessionRef: AgentSessionRef; event: unknown }) => void)
  }
}

export class NativeSessionBackend implements SessionBackend {
  readonly protocol: AgentRuntimeProtocol = 'native'
  readonly capabilities: AgentCapabilitySnapshot
  readonly activeRuns = new Map<string, string>()
  /** 新建会话时选定的模型：后续 sendPrompt 不再回退到全局活动模型。 */
  private readonly modelBySession = new Map<string, string>()
  private readonly pendingRuns = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  readonly snapshotAuthority = 'local' as const

  constructor(
    private readonly adapter: NativeAgentAdapter,
    readonly projectId: string,
    readonly projectPath: string,
    private readonly env: 'windows' | 'wsl',
  ) {
    this.capabilities = conservativeCapabilities('native')
  }

  get agentId(): string {
    return this.adapter.agentId
  }

  get connectionId(): string {
    return this.adapter.connectionIdFor(this.projectId, this.projectPath)
  }

  get cwd(): string {
    return this.projectPath
  }

  createSession(input: AgentCreateSessionInput): Promise<AgentSessionRef> {
    const threadId = `native-${this.adapter.now()}-${Math.random().toString(36).slice(2, 8)}`
    const modelId = input.modelId?.trim()
    if (modelId) this.modelBySession.set(threadId, modelId)
    return Promise.resolve(this.adapter.refFor(this.projectId, threadId, this.projectPath))
  }

  loadSession(sessionId: string): Promise<AgentSessionRef> {
    return Promise.resolve(this.adapter.refFor(this.projectId, sessionId, this.projectPath))
  }

  loadSnapshot(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null> {
    return this.adapter.repository.get(ref)
  }

  async listSessions(): Promise<AgentSessionRef[]> {
    const runs = await this.adapter.source.listRuns(this.projectId)
    return groupLocalAgentThreads(runs).map((thread) => this.adapter.refFor(thread.projectId, thread.id, thread.projectPath))
  }

  async sendPrompt(ref: AgentSessionRef, input: AgentPromptInput): Promise<unknown> {
    // 输入区允许逐轮换模型：本轮带上来的选择优先，其次新建会话时的选择，最后项目默认。
    const modelId = input.modelId?.trim()
    if (modelId) this.modelBySession.set(ref.sessionId, modelId)
    const result = await this.adapter.source.startRun({
      projectId: this.projectId,
      threadId: ref.sessionId,
      modelId: this.modelBySession.get(ref.sessionId) ?? this.adapter.resolveModelId(this.projectId),
      prompt: input.text,
      attachments: (input.attachments ?? []).filter((item) => item.dataUrl).map((item) => ({ ...item, dataUrl: item.dataUrl as string })),
      files: input.files,
      contextNotes: (input.contextNotes ?? []) as LocalAgentStartRunRequest['contextNotes'],
    })
    // detail 让统一层把「缺模型/缺密钥」这类可读原因带给渲染层，而不是只留一个 send-failed。
    if (!result.ok) throw Object.assign(new Error(result.error), { code: 'send-failed', detail: result.error })
    this.activeRuns.set(sessionRefKey(ref), result.runId)
    this.activeRuns.set(`run:${result.runId}`, result.runId)
    // native 的 startRun 只表示已入队/已派发；Turn 终态由 status 事件驱动。
    return new Promise((resolve, reject) => {
      this.pendingRuns.set(result.runId, { resolve, reject })
    })
  }

  /** 由 status 事件驱动 Pending Prompt 的完成与失败。 */
  handleRunStatus(runId: string, status: LocalAgentRunStatus, errorCode?: string): void {
    const pending = this.pendingRuns.get(runId)
    this.activeRuns.delete(`run:${runId}`)
    for (const [key, value] of this.activeRuns) {
      if (value === runId) this.activeRuns.delete(key)
    }
    if (!pending) return
    if (status === 'success') {
      this.pendingRuns.delete(runId)
      pending.resolve({ runId, status })
      return
    }
    if (status === 'cancelled' || status === 'undone') {
      this.pendingRuns.delete(runId)
      pending.reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }))
      return
    }
    if (status === 'failed' || status === 'stalled') {
      this.pendingRuns.delete(runId)
      pending.reject(Object.assign(new Error(errorCode ?? status), { code: errorCode ?? status }))
    }
  }

  async steer(ref: AgentSessionRef, input: AgentSteerInput): Promise<AgentSteerResult> {
    const runId = this.activeRuns.get(sessionRefKey(ref))
    if (!runId) throw new Error('no-active-run')
    const result = await this.adapter.source.steerRun(this.projectId, runId, {
      text: input.text,
      ...(input.attachments?.length ? { attachments: input.attachments.filter((item) => item.dataUrl).map((item) => ({ ...item, dataUrl: item.dataUrl as string })) } : {}),
      ...(input.files?.length ? { files: input.files } : {}),
      ...(input.contextNotes?.length ? { contextNotes: input.contextNotes as NonNullable<Parameters<NativeAgentSource['steerRun']>[2]['contextNotes']> } : {}),
    })
    if (!result.accepted) throw new Error(result.reason ?? 'steer-rejected')
    return { mode: 'steer', operationId: input.operationId }
  }

  cancel(ref: AgentSessionRef, operationId?: string): void {
    // 由本进程统一层发起的轮次优先用 activeRun；需求派发/旧 IPC/远程发起的轮次只能靠当前轮 runId。
    const runId = this.activeRuns.get(sessionRefKey(ref)) ?? operationId
    if (!runId) return
    this.adapter.source.cancelRun(this.projectId, runId)
    this.activeRuns.delete(sessionRefKey(ref))
  }

  async close(): Promise<void> {
    /* native worker 生命周期由现有 supervisor 管理 */
  }

  status(): AgentConnectionStatus {
    return 'ready'
  }
}

type NativeRunContext = { threadId: string; projectPath: string; summary?: LocalAgentRunSummary }

function nativeRunContextKey(projectId: string, runId: string): string {
  return `${projectId}\u0000${runId}`
}

/** 会映射成统一会话事件的 native 事件；压缩/重试/规则候选走 native-signal，不在这里摄取。 */
function isIngestibleNativeEvent(kind: LocalAgentRunEvent['kind']): boolean {
  return kind === 'status' || kind === 'run-started' || kind === 'message' || kind === 'message-delta' || kind === 'thread-renamed'
}

export class NativeAgentAdapter implements AgentAdapterLike {
  readonly agentId: string
  readonly source: NativeAgentSource
  readonly repository: NativeSessionRepository
  private readonly options: NativeAgentAdapterOptions
  private readonly backends = new Map<string, NativeSessionBackend>()
  private readonly listeners = new Map<string, Set<(envelope: { sessionRef: AgentSessionRef; event: unknown }) => void>>()
  /** run → 会话/路径缓存：流式 delta 量很大，不能每条都回扫项目目录。 */
  private readonly runContexts = new Map<string, NativeRunContext>()
  private readonly runLookups = new Map<string, Promise<NativeRunContext | null>>()
  private static readonly MAX_RUN_CONTEXTS = 1000

  constructor(options: NativeAgentAdapterOptions) {
    this.options = options
    this.agentId = options.agentId ?? 'native'
    this.source = options.source
    this.repository = new NativeSessionRepository(this)
  }

  now(): number {
    return this.options.now?.() ?? Date.now()
  }

  resolveModelId(projectId: string): string {
    return this.options.resolveModelId(projectId)
  }

  resolveThreadSpend(runs: LocalAgentRunSummary[]): { CNY?: number; USD?: number } | undefined {
    return this.options.resolveThreadSpend?.(runs)
  }

  capabilities(): AgentCapabilitySnapshot {
    return conservativeCapabilities('native')
  }

  probe() {
    return Promise.resolve({ available: true, acp: false, protocolVersions: [] })
  }

  connectionIdFor(projectId: string, projectPath: string): string {
    return deriveConnectionId({
      agentId: this.agentId,
      projectId,
      env: { kind: 'windows' },
      cwd: projectPath,
      configFingerprint: 'native-worker',
    })
  }

  refFor(projectId: string, threadId: string, projectPath: string): AgentSessionRef {
    return { agentId: this.agentId, connectionId: this.connectionIdFor(projectId, projectPath), projectId, sessionId: threadId }
  }

  backendFor(projectId: string, projectPath: string): NativeSessionBackend {
    const key = `${projectId}\u0000${projectPath}`
    const existing = this.backends.get(key)
    if (existing) return existing
    const backend = new NativeSessionBackend(this, projectId, projectPath, 'windows')
    this.backends.set(key, backend)
    this.options.sessionManager.registerBackend(backend)
    return backend
  }

  private rememberRunContext(projectId: string, runId: string, context: NativeRunContext): void {
    if (!runId) return
    const key = nativeRunContextKey(projectId, runId)
    this.runContexts.delete(key)
    this.runContexts.set(key, context)
    if (this.runContexts.size > NativeAgentAdapter.MAX_RUN_CONTEXTS) {
      const oldest = this.runContexts.keys().next().value
      if (oldest !== undefined) this.runContexts.delete(oldest)
    }
  }

  /** 找不到缓存时才扫一次项目目录，同一 run 的并发事件共享同一份查询。 */
  private async resolveRunContext(projectId: string, runId: string): Promise<NativeRunContext | null> {
    if (!runId) return null
    const key = nativeRunContextKey(projectId, runId)
    const cached = this.runContexts.get(key)
    if (cached) return cached
    const inFlight = this.runLookups.get(key)
    if (inFlight) return await inFlight
    const lookup = (async (): Promise<NativeRunContext | null> => {
      const runs = await this.source.listRuns(projectId).catch(() => [])
      const summary = runs.find((run) => run.id === runId)
      if (!summary?.projectPath) return null
      const context: NativeRunContext = { threadId: summary.threadId ?? runId, projectPath: summary.projectPath, summary }
      this.rememberRunContext(projectId, runId, context)
      return context
    })()
    this.runLookups.set(key, lookup)
    try {
      return await lookup
    } finally {
      this.runLookups.delete(key)
    }
  }

  /** 本地实时事件（LocalAgentRunEvent）→ 统一会话事件。 */
  async ingestNativeEvent(event: LocalAgentRunEvent): Promise<void> {
    if (!isIngestibleNativeEvent(event.kind)) return
    const projectId = event.projectId
    const runId = 'runId' in event ? event.runId : ''
    let threadId: string
    let projectPath: string
    let runSummary: LocalAgentRunSummary | undefined
    if (event.kind === 'run-started') {
      threadId = event.threadId
      projectPath = event.summary.projectPath
      runSummary = event.summary
      this.rememberRunContext(projectId, event.runId, { threadId, projectPath, summary: event.summary })
    } else {
      const context = await this.resolveRunContext(projectId, runId)
      threadId = ('threadId' in event && event.threadId ? event.threadId : null) ?? context?.threadId ?? runId
      projectPath = context?.projectPath ?? ''
      runSummary = context?.summary
    }
    if (!threadId || !projectPath) return
    const backend = this.backendFor(projectId, projectPath)
    const ref = this.refFor(projectId, threadId, projectPath)
    const manager = this.options.sessionManager
    if (!manager.getSessionMeta(ref)) manager.registerSession(ref, backend)

    if (event.kind === 'status') {
      const base =
        runSummary ??
        ({
          id: event.runId,
          startedAt: event.startedAt ?? this.now(),
          endedAt: this.now(),
          queuePosition: null,
          errorCode: event.errorCode,
        } as unknown as LocalAgentRunSummary)
      await manager.applyEvent(ref, { type: 'turn-updated', turn: mapRunStatus(event.status, base) })
      backend.handleRunStatus(event.runId, event.status, event.errorCode)
      if (isFinalRunStatus(event.status)) {
        // 终态后改动/日志才定稿：与旧工作台一致，在收尾时补一次完整轮次扩展。
        const details = await this.source.getThread(projectId, threadId).catch(() => null)
        if (details) await manager.applyEvent(ref, { type: 'extras-updated', extras: toSessionExtras(details) })
      }
      return
    }
    if (event.kind === 'run-started') {
      await manager.applyEvent(ref, { type: 'session-updated', session: { ...manager.getSessionMeta(ref)!, title: event.summary.title } })
      return
    }
    if (event.kind === 'message') {
      await manager.applyEvent(ref, { type: 'message', message: toRuntimeMessage(event.message, event.runId) })
      return
    }
    if (event.kind === 'message-delta') {
      await manager.applyEvent(ref, {
        type: 'message',
        message: { id: event.messageId, role: 'assistant', content: event.content, at: event.at, reasoning: event.reasoning, pending: true, source: 'native', runId: event.runId },
      })
      return
    }
    if (event.kind === 'thread-renamed') {
      const meta = manager.getSessionMeta(ref)
      if (meta) await manager.applyEvent(ref, { type: 'session-updated', session: { ...meta, title: event.title, updatedAt: this.now() } })
    }
  }

  subscribe(ref: AgentSessionRef, listener: (envelope: { sessionRef: AgentSessionRef; event: unknown }) => void): () => void {
    const key = sessionRefKey(ref)
    const bucket = this.listeners.get(key) ?? new Set()
    bucket.add(listener)
    this.listeners.set(key, bucket)
    return () => {
      bucket.delete(listener)
      if (!bucket.size) this.listeners.delete(key)
    }
  }

  /** 由 applyEvent 之外的外部订阅扇出（保留给 IPC 直连场景）。 */
  publish(ref: AgentSessionRef, event: unknown): void {
    const bucket = this.listeners.get(sessionRefKey(ref))
    if (!bucket) return
    for (const listener of bucket) listener({ sessionRef: ref, event })
  }
}
