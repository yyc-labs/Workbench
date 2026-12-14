/**
 * 通用 ACP Adapter（docs/reference/agent-runtime-architecture.md §9.2 / §13.4）。
 *
 * 负责把 AcpConnection 包装成 SessionBackend，并把 ACP 通知 / 权限 / Elicitation
 * 接入统一 Session Manager。具体 Agent 只需提供 command / probe / 能力策略。
 */
import { execFile } from 'node:child_process'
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
import { mapAcpElicitationRequest, mapAcpPermissionRequest } from '../../../../../shared/agentRuntime/eventMapping'
import { AcpConnection, type AcpTransport } from '../../connection/acp/acp-connection'
import { AgentProcessManager, resolveWindowsLaunch } from '../../connection/process-manager'
import { AgentConnectionStore, type ManagedConnection } from '../../connection/connection-store'
import { AcpLogStore } from '../../debug/acp-log-store'
import { JsonRpcError, JSONRPC_INVALID_PARAMS, JSONRPC_METHOD_NOT_FOUND } from '../../connection/jsonrpc'
import type { AgentSessionManager, SessionBackend } from '../../sessions/session-manager'
import { AgentUnsupportedError, buildConfigFingerprint, ProbeCache, type AgentAdapterDescriptor } from '../adapter'

export interface AcpPermissionDecision {
  outcome: AgentPermissionOutcome
  optionId?: string
}

/** 长轮次没有通知时的心跳间隔：远小于空闲 TTL，保证连接不被回收。 */
const CONNECTION_KEEPALIVE_MS = 5 * 60_000

export interface AcpHostBridge {
  handleRequest?(method: string, params: unknown): Promise<unknown> | unknown
  requestPermission?(request: AgentPermissionRequest): Promise<AcpPermissionDecision | null>
  requestElicitation?(request: AgentElicitationRequest): Promise<unknown>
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
  probe?: (key?: AgentConnectionKey) => Promise<AgentProbeResult>
  /** 测试注入：用脚本化传输替换真实进程 */
  transportFactory?: (key: AgentConnectionKey) => AcpTransport
  idleTtlMs?: number
  now?: () => number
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

  get status(): AgentConnectionStatus {
    return this.connection.status
  }

  onStatusChange(listener: (status: AgentConnectionStatus) => void): () => void {
    return this.connection.onStatusChange((status) => listener(status))
  }

  createSession(input: AgentCreateSessionInput): Promise<AgentSessionRef> {
    return this.connection.newSession(input)
  }

  loadSession(sessionId: string): Promise<AgentSessionRef> {
    return this.connection.loadSession(sessionId)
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

  async handlePermission(requestId: number | string, params: unknown): Promise<unknown> {
    const record = asRecord(params) ?? {}
    const sessionId = asString(record.sessionId)
    if (!sessionId) throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Permission request is missing sessionId')
    const request = mapAcpPermissionRequest({ requestId: String(requestId), sessionRef: this.refForSession(sessionId), request: record, now: this.adapter.now() })
    await this.sessionManager.ingestPermissionRequest(request)
    const decision = (await this.adapter.hostBridge()?.requestPermission?.(request)) ?? null
    await this.sessionManager.resolvePermission(request.sessionRef, request.requestId, decision ? approveOutcome(decision.outcome) : false)
    if (!decision) return { outcome: { outcome: 'cancelled' } }
    const optionId = decision.optionId ?? request.options.find((option) => option.kind === decision.outcome)?.optionId ?? request.options[0]?.optionId
    if (!optionId) return { outcome: { outcome: 'cancelled' } }
    return { outcome: { outcome: 'selected', optionId } }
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
    return bridge.handleRequest(method, params)
  }
}

export class AcpAgentAdapter {
  readonly agentId: string
  readonly descriptor: AgentAdapterDescriptor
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
    const logStore = new AcpLogStore({ now: this.nowFn })
    const connection = new AcpConnection({
      key,
      command: { command: this.descriptor.command, args: this.descriptor.args ?? [], env: this.descriptor.env },
      enableV2: this.descriptor.enableV2 === true,
      transport: this.options.transportFactory?.(key),
      processManager: this.options.processManager,
      logStore,
      hostAdvertisement: this.options.hostAdvertisement,
      capabilityPolicy: this.options.capabilityPolicy,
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
