/**
 * 通用 ACP Adapter（docs/reference/agent-runtime-architecture.md §9.2 / §13.4）。
 *
 * 负责把 AcpConnection 包装成 SessionBackend，并把 ACP 通知 / 权限 / Elicitation
 * 接入统一 Session Manager。具体 Agent 只需提供 command / probe / 能力策略。
 */
import { execFile } from 'node:child_process'
import { mapAcpElicitationRequest, mapAcpPermissionRequest } from '../../../../../shared/agentRuntime/eventMapping'
import type {
  AgentAuthMethod,
  AgentAuthResult,
  AgentCapabilityDraft,
  AgentCapabilitySnapshot,
  AgentConnectionKey,
  AgentConnectionStatus,
  AgentCreateSessionInput,
  AgentElicitationRequest,
  AgentModeInfo,
  AgentModelInfo,
  AgentPermissionOutcome,
  AgentPermissionRequest,
  AgentProbeResult,
  AgentPromptInput,
  AgentSessionRef,
  AgentSessionSummary,
  AgentSteerInput,
  AgentSteerResult,
  HostCapabilityAdvertisement,
} from '../../../../../shared/agentRuntime/types'
import { MAX_ACP_SESSION_CONCURRENCY, MIN_ACP_SESSION_CONCURRENCY } from '../../../../../shared/agentRuntime/types'
import { AcpConnection, type AcpTransport } from '../../connection/acp/acp-connection'
import { type AgentConnectionSnapshot, AgentConnectionStore, type ManagedConnection } from '../../connection/connection-store'
import { JSONRPC_INVALID_PARAMS, JSONRPC_METHOD_NOT_FOUND, JsonRpcError } from '../../connection/jsonrpc'
import { AgentProcessManager, resolveWindowsLaunch } from '../../connection/process-manager'
import type { AcpLogFileWriter } from '../../debug/acp-log-file'
import { AcpLogStore } from '../../debug/acp-log-store'
import type { HostRequestScope } from '../../host/scope'
import type { AgentSessionManager, SessionBackend } from '../../sessions/session-manager'
import { type AgentAdapterDescriptor, AgentUnsupportedError, buildConfigFingerprint, ProbeCache } from '../adapter'

export interface AcpPermissionDecision {
  outcome: AgentPermissionOutcome
  optionId?: string
}

/** 长轮次没有通知时的心跳间隔：远小于空闲 TTL，保证连接不被回收。 */
const CONNECTION_KEEPALIVE_MS = 5 * 60_000

/** 历史回放兜底时限：start 之后迟迟等不到 end 视为回放结束，避免持续吞掉实时通知。 */
const LATE_REPLAY_TIMEOUT_MS = 2 * 60_000

/** shared 映射层在 toolCall.title 缺失时的通用回落文案（不在 Adapter 改它的语义）。 */
const DEFAULT_PERMISSION_TITLE = 'Permission requested'

export interface AcpHostBridge {
  handleRequest?(method: string, params: unknown, scope?: HostRequestScope): Promise<unknown> | unknown
  requestPermission?(request: AgentPermissionRequest): Promise<AcpPermissionDecision | null>
  requestElicitation?(request: AgentElicitationRequest): Promise<unknown>
  /** 审批卡展示用的选项过滤：危险动作不暴露 allow-always（D2）。 */
  filterPermissionOptions?(request: AgentPermissionRequest): AgentPermissionRequest['options']
}

/** 连接断线 / 失败的通知：Adapter 在删除 backend 之前回调，供上层作废该连接的会话审批。 */
export interface AcpConnectionLostInfo {
  agentId: string
  projectId: string | null
  connectionId: string
  cwd: string
}

export interface AcpAgentAdapterOptions {
  descriptor: AgentAdapterDescriptor
  /** 未注入 transportFactory 时必需 */
  processManager?: AgentProcessManager
  connectionStore?: AgentConnectionStore
  sessionManager: AgentSessionManager
  hostAdvertisement: HostCapabilityAdvertisement
  capabilityPolicy?: AgentCapabilitySnapshot
  host?: AcpHostBridge
  /** 连接 status 变为 disconnected / failed 时回调（删除 backend 之前）。 */
  onConnectionLost?: (info: AcpConnectionLostInfo) => void
  probe?: (key?: AgentConnectionKey) => Promise<AgentProbeResult>
  /** 测试注入：用脚本化传输替换真实进程 */
  transportFactory?: (key: AgentConnectionKey) => AcpTransport
  /** 每连接允许同时运行的会话数；缺省 1，由 Runtime 服务从设置读取。 */
  sessionConcurrency?: () => number
  idleTtlMs?: number
  now?: () => number
  /** 可选 ACP 通信日志落盘（开关开启时由 Runtime 服务注入）；未注入则整条日志链路关闭。 */
  acpLogWriter?: AcpLogFileWriter
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined
}

function approveOutcome(outcome: AgentPermissionOutcome): boolean {
  return outcome === 'allow-once' || outcome === 'allow-always'
}

function parseAuthMethods(value: unknown): AgentAuthMethod[] | undefined {
  if (!Array.isArray(value)) return undefined
  const methods = value.flatMap((item) => {
    const record = asRecord(item)
    if (!record) return []
    const id = typeof record.id === 'string' ? record.id : ''
    if (!id) return []
    const name = typeof record.name === 'string' ? record.name : id
    const description = typeof record.description === 'string' ? record.description : undefined
    return [{ id, name, ...(description ? { description } : {}) }]
  })
  return methods.length ? methods : undefined
}

export class AcpSessionBackend implements SessionBackend, ManagedConnection {
  /** session/load 捕获的历史回放：按会话暂存，等 Session Manager 决定是否落盘重建。 */
  private readonly loadReplay = new Map<string, Array<{ params: unknown }>>()
  /** 响应之后才流式到达的历史回放（CodeBuddy）：按会话缓存，到 end 再决定落盘还是丢弃。 */
  private readonly lateReplay = new Map<string, { startedAt: number; items: Array<{ params: unknown }> }>()

  constructor(
    readonly connection: AcpConnection,
    readonly key: AgentConnectionKey,
    private readonly adapter: AcpAgentAdapter,
    private readonly sessionManager: AgentSessionManager,
  ) {}

  get agentId(): string {
    return this.key.agentId
  }

  get connectionId(): string {
    return this.connection.connectionId
  }

  get projectId(): string | null {
    return this.key.projectId
  }

  get protocol(): 'acp' {
    return 'acp'
  }

  get capabilities(): AgentCapabilitySnapshot {
    return this.connection.capabilities
  }

  get cwd(): string {
    return this.key.cwd
  }

  get concurrencySessions(): number {
    return this.adapter.sessionConcurrency()
  }

  sessionCwd(ref: AgentSessionRef): string | undefined {
    return this.connection.cwdForSession(ref.sessionId)
  }

  get status(): AgentConnectionStatus {
    return this.connection.status
  }

  onStatusChange(listener: (status: AgentConnectionStatus) => void): () => void {
    return this.connection.onStatusChange((status) => listener(status))
  }

  createSession(input: AgentCreateSessionInput): Promise<AgentSessionRef> {
    return this.connection.newSession(input)
  }

  async loadSession(sessionId: string, options: { cwd?: string; mcpServers?: unknown[] } = {}): Promise<AgentSessionRef> {
    const ref = await this.connection.loadSession(sessionId, options)
    this.loadReplay.set(
      sessionId,
      this.connection.takeReplayedNotifications(sessionId).map((notification) => ({ params: notification.params })),
    )
    return ref
  }

  /**
   * 消费 session/load 捕获的回放：`persist=true`（本地没有任何历史）时按事件落盘重建，
   * 否则丢弃——本地事件日志才是权威，不能让 Agent 回放把已有消息再追加一遍。
   */
  async consumeLoadReplay(ref: AgentSessionRef, persist: boolean): Promise<boolean> {
    const replay = this.loadReplay.get(ref.sessionId) ?? []
    this.loadReplay.delete(ref.sessionId)
    if (!persist || replay.length === 0) return false
    for (const notification of replay) {
      const params = asRecord(notification.params)
      const update = asRecord(params?.update)
      const sessionUpdate = asString(update?.sessionUpdate)
      if (!update || !sessionUpdate) continue
      await this.sessionManager.ingestAcpUpdate(ref, update as unknown as { sessionUpdate: string }, { protocolEventId: asString(params?.protocolEventId) })
    }
    return true
  }

  listSessions(): Promise<AgentSessionRef[]> {
    return this.connection.listSessions()
  }

  listSessionSummaries(): Promise<AgentSessionSummary[]> {
    return this.connection.listSessionSummaries()
  }

  async sendPrompt(ref: AgentSessionRef, input: AgentPromptInput): Promise<unknown> {
    // 一轮 prompt 可能在 Agent 侧跑很久且中间没有通知：发送期间按心跳续期连接，避免空闲 TTL 误杀。
    const connectionId = this.connection.connectionId
    this.adapter.touchConnection(connectionId)
    const timer = setInterval(() => this.adapter.touchConnection(connectionId), CONNECTION_KEEPALIVE_MS)
    timer.unref?.()
    try {
      return await this.connection.prompt(ref.sessionId, input)
    } finally {
      clearInterval(timer)
      this.adapter.touchConnection(connectionId)
    }
  }

  steer(_ref: AgentSessionRef, _input: AgentSteerInput): Promise<AgentSteerResult> {
    return Promise.reject(new Error('ACP adapter does not implement steering'))
  }

  cancel(ref: AgentSessionRef): void {
    this.adapter.touchConnection(this.connection.connectionId)
    this.connection.cancel(ref.sessionId)
  }

  fork(ref: AgentSessionRef): Promise<AgentSessionRef> {
    return this.connection.forkSession(ref.sessionId)
  }

  closeSession(ref: AgentSessionRef): Promise<void> {
    return this.connection.closeSession(ref.sessionId)
  }

  renameSession(ref: AgentSessionRef, title: string): Promise<string | undefined> {
    return this.connection.setSessionTitle(ref.sessionId, title)
  }

  setMode(ref: AgentSessionRef, modeId: string): Promise<void> {
    return this.connection.setMode(ref.sessionId, modeId)
  }

  setModel(ref: AgentSessionRef, modelId: string): Promise<void> {
    return this.connection.setModel(ref.sessionId, modelId)
  }

  initialModes(ref: AgentSessionRef): AgentModeInfo[] | undefined {
    return this.connection.modesForSession(ref.sessionId)
  }

  initialModels(ref: AgentSessionRef): AgentModelInfo[] | undefined {
    return this.connection.modelsForSession(ref.sessionId)?.available
  }

  initialModel(ref: AgentSessionRef): string | undefined {
    return this.connection.modelsForSession(ref.sessionId)?.current
  }

  /** session/new / load 声明的当前模式；缺省时 UI 用清单首项兜底。 */
  initialMode(ref: AgentSessionRef): string | undefined {
    return this.connection.modeForSession(ref.sessionId)
  }

  sessionCapabilities(ref: AgentSessionRef): AgentCapabilityDraft | undefined {
    const modes = this.connection.modesForSession(ref.sessionId)
    return modes?.length ? { interactions: { modes: true } } : undefined
  }

  setConfigOption(ref: AgentSessionRef, optionId: string, value: unknown): Promise<void> {
    return this.connection.setConfigOption(ref.sessionId, optionId, value)
  }

  authenticate(methodId: string): Promise<AgentAuthResult> {
    return this.connection.authenticate(methodId)
  }

  close(reason?: string): Promise<void> {
    return this.connection.close(reason)
  }

  refForSession(sessionId: string): AgentSessionRef {
    return { agentId: this.key.agentId, connectionId: this.connection.connectionId, projectId: this.key.projectId, sessionId }
  }

  async ingestNotification(notification: { sessionRef: AgentSessionRef; method: string; params: unknown }): Promise<void> {
    const params = asRecord(notification.params)
    const update = asRecord(params?.update)
    const sessionUpdate = asString(update?.sessionUpdate)
    if (!update || !sessionUpdate) return
    if (await this.bufferLateReplay(notification.sessionRef, update, params)) return
    // 连接会把「会话建立请求返回前」收到的通知缓冲起来、在 newSession/loadSession 结束时回放；
    // 这时 SessionManager 里可能还没有记录（createSession 要等 backend 返回才建）。先登记空记录，
    // 否则 ingestAcpUpdate 会抛 Unknown agent session，并在 void 调用链上变成未捕获 rejection。
    if (!this.sessionManager.getSessionMeta(notification.sessionRef)) {
      this.sessionManager.registerSession(notification.sessionRef, this)
    }
    if (sessionUpdate === 'subagent_update') {
      const childId = asString(update.sessionId) ?? asString(update.subagentSessionId) ?? asString(update.childSessionId)
      if (childId) this.connection.registerChildSession(notification.sessionRef, childId)
    }
    await this.sessionManager.ingestAcpUpdate(notification.sessionRef, update as unknown as { sessionUpdate: string }, { protocolEventId: asString(params?.protocolEventId) })
  }

  /**
   * 历史回放（session/load 响应之后才到达的整段历史，如 CodeBuddy）：
   * start/end 边界由描述符识别，中间的通知先缓存不落盘；结束时本地已有正文就整段丢弃，
   * 避免重启恢复会话时把同一段历史再追加一遍；本地为空（首次从 Agent 导入）才落盘重建。
   * 返回 true 表示该通知已被回放路径消化，不再进入常规事件流。
   */
  private async bufferLateReplay(ref: AgentSessionRef, update: Record<string, unknown>, params: Record<string, unknown> | null): Promise<boolean> {
    const marker = this.adapter.historyReplayMarker(update)
    const key = ref.sessionId
    const buffered = this.lateReplay.get(key)
    if (marker === 'start') {
      // 运行中的轮次不会同时回放历史：遇到活跃轮次按普通通知处理，避免吞掉实时输出。
      if (this.isTurnActive(ref)) return false
      if (!buffered) this.lateReplay.set(key, { startedAt: this.adapter.now(), items: [] })
      return true
    }
    if (!buffered) return false
    if (marker === 'end') {
      this.lateReplay.delete(key)
      await this.commitLateReplay(ref, buffered.items)
      return true
    }
    // 回放迟迟不结束（进程异常）或期间开始了新轮次：结束回放，当前通知回到常规路径。
    if (this.isTurnActive(ref) || this.adapter.now() - buffered.startedAt > LATE_REPLAY_TIMEOUT_MS) {
      this.lateReplay.delete(key)
      await this.commitLateReplay(ref, buffered.items)
      return false
    }
    buffered.items.push({ params })
    return true
  }

  private isTurnActive(ref: AgentSessionRef): boolean {
    const status = this.sessionManager.getSnapshot(ref)?.session.turn.status
    return status === 'running' || status === 'waiting-approval'
  }

  /** 本地已有正文时丢弃回放；本地为空时按事件落盘（首次从 Agent 侧导入会话）。 */
  private async commitLateReplay(ref: AgentSessionRef, items: Array<{ params: unknown }>): Promise<void> {
    if (items.length === 0) return
    // 休眠会话先恢复正文再判断是否已有历史，避免把回放重复追加到已有消息上。
    await this.sessionManager.restoreDormantSession(ref)
    if ((this.sessionManager.getSnapshot(ref)?.messages.length ?? 0) > 0) return
    if (!this.sessionManager.getSessionMeta(ref)) this.sessionManager.registerSession(ref, this)
    for (const item of items) {
      const params = asRecord(item.params)
      const update = asRecord(params?.update)
      const sessionUpdate = asString(update?.sessionUpdate)
      if (!update || !sessionUpdate) continue
      await this.sessionManager.ingestAcpUpdate(ref, update as unknown as { sessionUpdate: string }, { protocolEventId: asString(params?.protocolEventId) })
    }
  }

  async handlePermission(requestId: number | string, params: unknown): Promise<unknown> {
    const record = asRecord(params) ?? {}
    const sessionId = asString(record.sessionId)
    if (!sessionId) throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Permission request is missing sessionId')
    const mapped = mapAcpPermissionRequest({ requestId: String(requestId), sessionRef: this.refForSession(sessionId), request: record, now: this.adapter.now() })
    const titled = this.withToolCallTitle(mapped)
    // 危险动作的 allow-always 在进 pendingPermissions 之前过滤掉（D2）：审批卡与协议响应都只看过滤后的集合。
    const visible = this.adapter.hostBridge()?.filterPermissionOptions?.(titled)
    const request = visible ? { ...titled, options: visible } : titled
    await this.sessionManager.ingestPermissionRequest(request)
    const decision = (await this.adapter.hostBridge()?.requestPermission?.(request)) ?? null
    await this.sessionManager.resolvePermission(request.sessionRef, request.requestId, decision ? approveOutcome(decision.outcome) : false)
    if (!decision) return { outcome: { outcome: 'cancelled' } }
    // 回给 Agent 的 optionId 必须来自过滤后的集合；选到被过滤的选项时按同名语义回落。
    const decidedOptionId = decision.optionId && request.options.some((option) => option.optionId === decision.optionId) ? decision.optionId : undefined
    const optionId = decidedOptionId ?? request.options.find((option) => option.kind === decision.outcome)?.optionId ?? request.options[0]?.optionId
    if (!optionId) return { outcome: { outcome: 'cancelled' } }
    return { outcome: { outcome: 'selected', optionId } }
  }

  /** 权限卡标题兜底：协议没给 title 时按 toolCallId 从会话快照补标题（G3 第 5 条）。 */
  private withToolCallTitle(request: AgentPermissionRequest): AgentPermissionRequest {
    const current = request.title?.trim()
    if (current && current !== DEFAULT_PERMISSION_TITLE) return request
    const toolCallId = request.toolCallId
    if (!toolCallId) return request
    const title = this.toolCallTitle(request.sessionRef, toolCallId)
    return title ? { ...request, title } : request
  }

  private toolCallTitle(ref: AgentSessionRef, toolCallId: string): string | undefined {
    const snapshot = this.sessionManager.getSnapshot(ref)
    for (const message of snapshot?.messages ?? []) {
      for (const block of message.blocks ?? []) {
        if (block.kind !== 'tool-call' || block.toolCallId !== toolCallId) continue
        const title = block.title?.trim()
        if (title) return title
      }
      // ACP 的 tool_call 更新落在 message.tool 投影而不是 tool-call 块，一并取用。
      if (message.tool?.callId !== toolCallId) continue
      const title = (message.tool.summary ?? message.tool.name)?.trim()
      if (title) return title
    }
    return undefined
  }

  async handleElicitation(requestId: number | string, params: unknown): Promise<unknown> {
    const record = asRecord(params) ?? {}
    const sessionId = asString(record.sessionId)
    if (!sessionId) throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Elicitation is missing sessionId')
    const mapping = mapAcpElicitationRequest({ requestId: String(requestId), sessionRef: this.refForSession(sessionId), request: record, now: this.adapter.now() })
    if (mapping.unsupportedRequiredFields.length) {
      throw new JsonRpcError(JSONRPC_INVALID_PARAMS, `Unsupported required elicitation fields: ${mapping.unsupportedRequiredFields.join(', ')}`)
    }
    await this.sessionManager.ingestElicitation(mapping.request)
    const result = await this.adapter.hostBridge()?.requestElicitation?.(mapping.request)
    if (result === undefined) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Elicitation is not enabled')
    await this.sessionManager.resolveElicitation(mapping.request.sessionRef, mapping.request.requestId)
    return result
  }

  async handleAgentRequest(method: string, params: unknown): Promise<unknown> {
    const bridge = this.adapter.hostBridge()
    if (!bridge?.handleRequest) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, `Host method not available: ${method}`)
    const record = asRecord(params)
    const sessionId = asString(record?.sessionId)
    const scope: HostRequestScope = {
      projectId: this.key.projectId,
      cwd: sessionId ? this.connection.cwdForSession(sessionId) : this.key.cwd,
    }
    return bridge.handleRequest(method, params, scope)
  }
}

export class AcpAgentAdapter {
  readonly agentId: string
  /** 配置变更时原地更新 label / defaultModeId：连接指纹不变就不必重建进程。 */
  descriptor: AgentAdapterDescriptor
  private readonly options: AcpAgentAdapterOptions
  private readonly probeCache: ProbeCache
  private readonly store: AgentConnectionStore
  private readonly backends = new Map<string, AcpSessionBackend>()
  private readonly logStores = new Map<string, AcpLogStore>()
  private readonly nowFn: () => number

  constructor(options: AcpAgentAdapterOptions) {
    this.options = options
    this.descriptor = options.descriptor
    this.agentId = options.descriptor.agentId
    this.nowFn = options.now ?? (() => Date.now())
    this.probeCache = new ProbeCache(() => (options.probe ?? this.defaultProbe.bind(this))(), 60_000, this.nowFn)
    this.store =
      options.connectionStore ??
      new AgentConnectionStore({
        idleTtlMs: options.idleTtlMs,
        now: this.nowFn,
        connect: async (key) => this.open(key),
      })
  }

  now(): number {
    return this.nowFn()
  }

  /** 并发上限每次实时读取，设置调整后无需重建连接。 */
  sessionConcurrency(): number {
    const value = this.options.sessionConcurrency?.() ?? 1
    return Math.max(MIN_ACP_SESSION_CONCURRENCY, Math.min(MAX_ACP_SESSION_CONCURRENCY, Math.floor(Number.isFinite(value) ? value : 1)))
  }

  /** 历史回放边界：描述符没声明时返回 null（按普通通知处理）。 */
  historyReplayMarker(update: Record<string, unknown>): 'start' | 'end' | null {
    return this.descriptor.historyReplayOf?.(update) ?? null
  }

  hostBridge(): AcpHostBridge | undefined {
    return this.options.host
  }

  keyFor(input: { projectId: string | null; env: AgentConnectionKey['env']; cwd: string }): AgentConnectionKey {
    return {
      agentId: this.descriptor.agentId,
      projectId: input.projectId,
      env: input.env,
      cwd: input.cwd,
      configFingerprint: buildConfigFingerprint(this.descriptor),
    }
  }

  async probe(force = false): Promise<AgentProbeResult> {
    return this.probeCache.get(force)
  }

  private async open(key: AgentConnectionKey): Promise<AcpSessionBackend> {
    const logWriter = this.options.acpLogWriter
    const logStore = new AcpLogStore({
      now: this.nowFn,
      // 开关关闭时 disabled 让 append 零开销；开启时只写文件、不进内存缓冲。
      ...(logWriter ? { sink: (entry) => logWriter.append(entry, this.agentId) } : { disabled: true }),
    })
    const connection = new AcpConnection({
      key,
      command: { command: this.descriptor.command, args: this.descriptor.args ?? [], env: this.descriptor.env },
      enableV2: this.descriptor.enableV2 === true,
      transport: this.options.transportFactory?.(key),
      processManager: this.options.processManager,
      logStore,
      hostAdvertisement: this.options.hostAdvertisement,
      capabilityPolicy: this.options.capabilityPolicy,
      ...(this.descriptor.turnPhaseOf ? { turnPhaseOf: this.descriptor.turnPhaseOf } : {}),
      ...(this.descriptor.cancelCooldownMs ? { cancelCooldownMs: this.descriptor.cancelCooldownMs } : {}),
      now: this.nowFn,
      onSessionNotification: (notification) => {
        this.store.touch(connection.connectionId)
        const backend = this.backends.get(connection.connectionId)
        // ingest 内部已经做未知会话兜底；这里再兜一层，避免单条坏通知把进程抬成 unhandled rejection。
        void backend?.ingestNotification(notification).catch(() => undefined)
      },
      onPermissionRequest: (params, requestId) => {
        this.store.touch(connection.connectionId)
        const backend = this.backends.get(connection.connectionId)
        if (!backend) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Connection is not ready')
        return backend.handlePermission(requestId, params)
      },
      onElicitationRequest: (params, requestId) => {
        this.store.touch(connection.connectionId)
        const backend = this.backends.get(connection.connectionId)
        if (!backend) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Connection is not ready')
        return backend.handleElicitation(requestId, params)
      },
      onAgentRequest: (method, params) => {
        this.store.touch(connection.connectionId)
        const backend = this.backends.get(connection.connectionId)
        if (!backend) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Connection is not ready')
        return backend.handleAgentRequest(method, params)
      },
    })
    await connection.connect()
    const backend = new AcpSessionBackend(connection, key, this, this.options.sessionManager)
    this.backends.set(connection.connectionId, backend)
    this.logStores.set(connection.connectionId, logStore)
    this.options.sessionManager.registerBackend(backend)
    connection.onStatusChange((status) => {
      if (status === 'disconnected' || status === 'failed') {
        // 先通知上层作废该连接的会话审批，再删除 backend：回调里还能读到会话归属。
        try {
          this.options.onConnectionLost?.({ agentId: this.agentId, projectId: key.projectId, connectionId: connection.connectionId, cwd: key.cwd })
        } catch {
          /* 作废失败不能影响连接回收 */
        }
        this.backends.delete(connection.connectionId)
        this.logStores.delete(connection.connectionId)
      }
    })
    return backend
  }

  /** 连接复用由 ConnectionStore 负责；这里返回可用的 SessionBackend。 */
  async backendFor(input: { projectId: string | null; env: AgentConnectionKey['env']; cwd: string }): Promise<AcpSessionBackend> {
    const key = this.keyFor(input)
    try {
      // 先连接：探测只为区分「不支持 ACP」，热路径不该额外起一个进程做 initialize 握手。
      return (await this.store.getOrConnect(key)) as unknown as AcpSessionBackend
    } catch (error) {
      const probe = await this.probe(true).catch(() => null)
      // 二进制都不存在时保留原始连接错误（信息更具体）；确认可用但不支持 ACP 才归为 unsupported。
      if (probe?.available && !probe.acp) throw new AgentUnsupportedError('acp')
      throw error
    }
  }

  /** 连接活动续期：发送、取消、收到 Agent 通知时都要 touch，空闲 TTL 才不会误杀正在跑的轮次。 */
  touchConnection(connectionId: string): void {
    this.store.touch(connectionId)
  }

  async authenticate(input: { projectId: string | null; env: AgentConnectionKey['env']; cwd: string }, methodId: string): Promise<AgentAuthResult> {
    const backend = await this.backendFor(input)
    return backend.authenticate(methodId)
  }

  /** 调试面板：按连接过滤，缺省合并本 Agent 的全部连接。 */
  debugEntries(connectionId?: string, filter: { direction?: 'incoming' | 'outgoing' | 'stderr'; kind?: 'request' | 'response' | 'notification' | 'error' | 'stderr'; method?: string; contains?: string } = {}) {
    const targets = connectionId ? (this.logStores.has(connectionId) ? [connectionId] : []) : [...this.logStores.keys()]
    return targets.flatMap((id) => (this.logStores.get(id)?.snapshot(filter) ?? []).map((entry) => ({ ...entry, connectionId: id, agentId: this.agentId })))
  }

  debugConnections(): Array<{ connectionId: string; agentId: string; status: string }> {
    return [...this.backends.values()].map((backend) => ({ connectionId: backend.connectionId, agentId: this.agentId, status: backend.status }))
  }

  /** 设置页：本 Agent 托管的所有连接（不含探测握手的临时进程）。 */
  listConnections(): AgentConnectionSnapshot[] {
    return this.store.listSnapshots()
  }

  /** 手动结束连接：与空闲 TTL 回收同一条路径，只结束进程，不删会话历史。 */
  async stopConnection(connectionId: string, reason = 'stopped from settings'): Promise<boolean> {
    if (!this.store.get(connectionId)) return false
    await this.store.close(connectionId, reason)
    return true
  }

  async close(reason = 'adapter closed'): Promise<void> {
    await this.store.closeAll(reason)
    this.backends.clear()
    this.logStores.clear()
  }

  private async defaultProbe(): Promise<AgentProbeResult> {
    const exec = (args: string[]) =>
      new Promise<{ ok: boolean; output: string }>((resolve) => {
        const launch = resolveWindowsLaunch(this.descriptor.command, args)
        execFile(launch.command, launch.args, { timeout: 5000, windowsHide: true, ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) }, (error, stdout, stderr) => {
          resolve({ ok: !error, output: String(stdout || '') + String(stderr || '') })
        })
      })
    const versionRun = await exec(['--version'])
    if (!versionRun.ok) return { available: false, acp: false, protocolVersions: [], errorCode: 'probe-failed' }
    const version = versionRun.output.trim().split('\n')[0]
    // 能力不能靠 --help 猜（Qoder CN 的 --acp 是隐藏参数），一律做一次真实 initialize 握手。
    const handshake = await this.handshakeProbe()
    if (handshake) return { ...handshake, binary: this.descriptor.command, version }
    const helpRun = await exec(['--help'])
    return {
      available: true,
      binary: this.descriptor.command,
      version,
      acp: false,
      protocolVersions: [],
      errorCode: /--acp\b/.test(helpRun.output) ? 'acp-init-failed' : 'acp-unsupported',
    }
  }

  /** 直接做一次 initialize：验证隐藏的 --acp、拿到真实能力与登录方式；失败即判定不可用。 */
  private async handshakeProbe(): Promise<AgentProbeResult | null> {
    const connection = new AcpConnection({
      key: {
        agentId: this.descriptor.agentId,
        projectId: null,
        env: { kind: 'windows' },
        cwd: process.cwd(),
        configFingerprint: `probe:${buildConfigFingerprint(this.descriptor)}`,
      },
      command: { command: this.descriptor.command, args: this.descriptor.args ?? [], env: this.descriptor.env },
      enableV2: this.descriptor.enableV2 === true,
      processManager: this.options.processManager ?? new AgentProcessManager(),
      logStore: new AcpLogStore({ now: this.nowFn }),
      hostAdvertisement: this.options.hostAdvertisement,
      capabilityPolicy: this.options.capabilityPolicy,
      now: this.nowFn,
      requestTimeoutMs: 6000,
    })
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        connection.connect(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('probe timeout')), 10_000)
        }),
      ])
      const initialized = connection.initialized as { authMethods?: unknown } | null
      return {
        available: true,
        acp: true,
        protocolVersions: [connection.protocolVersion ?? 'v1'],
        capabilities: connection.capabilities,
        authMethods: parseAuthMethods(initialized?.authMethods),
      }
    } catch {
      return null
    } finally {
      if (timer) clearTimeout(timer)
      await connection.close('probe').catch(() => undefined)
    }
  }
}
