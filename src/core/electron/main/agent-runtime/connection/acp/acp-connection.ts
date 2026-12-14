/**
 * ACP 连接层（docs/reference/agent-runtime-architecture.md §5 / §13.2）。
 *
 * 职责：进程/传输生命周期、initialize 协商、认证、session 方法与通知路由。
 * 不生产展示消息：session/update 只带 AgentSessionRef 转给上层做映射。
 * 测试可以注入 AcpTransport 替换真实进程。
 */
import type { AgentAuthResult, AgentAuthState, AgentCapabilitySnapshot, AgentConnectionKey, AgentConnectionStatus, AgentCreateSessionInput, AgentModeInfo, AgentModelInfo, AgentPromptInput, AgentSessionRef, AgentSessionSummary, HostCapabilityAdvertisement } from '../../../../../shared/agentRuntime/types'
import { deriveConnectionId } from '../../../../../shared/agentRuntime/sessionKeys'
import { AcpLogStore } from '../../debug/acp-log-store'
import { JsonRpcError, JsonRpcPeer, JSONRPC_METHOD_NOT_FOUND } from '../jsonrpc'
import type { AgentProcessHandle, AgentProcessManager, AgentCommandSpec } from '../process-manager'
import { SessionNotificationBuffer } from '../session-updates'
import { applyCapabilityPolicy, buildAcpClientCapabilities, mapAcpCapabilities } from './acp-capabilities'
import { completeInitializeExchange, failInitializeExchange, negotiateInitialize, ProtocolNegotiationError, startInitializeExchange, type InitializeExchangeRecord, type ProtocolVersionLabel } from '../protocol-negotiation'

export type AcpConnectionErrorCode = 'unsupported' | 'not-ready' | 'session-unknown' | 'invalid-response' | 'exited'

export class AcpConnectionError extends Error {
  readonly code: AcpConnectionErrorCode

  constructor(code: AcpConnectionErrorCode, message: string) {
    super(message)
    this.name = 'AcpConnectionError'
    this.code = code
  }
}

export interface AcpTransportExit {
  code: number | null
  signal: string | null
}

export interface AcpTransport {
  write(line: string): void
  onLine(listener: (line: string) => void): () => void
  onExit?(listener: (info: AcpTransportExit) => void): () => void
  onStderr?(listener: (line: string) => void): () => void
  kill?(reason?: string): Promise<void> | void
  stderrTail?(): string[]
}

export interface AcpSessionNotification {
  sessionRef: AgentSessionRef
  method: string
  params: unknown
}

export interface AcpConnectionOptions {
  key: AgentConnectionKey
  command: AgentCommandSpec
  /** 默认由 key 派生；显式传入用于恢复历史连接 */
  connectionId?: string
  /** 默认 false：v2 必须由 Adapter 显式开启 */
  enableV2?: boolean
  /** 测试注入；与 processManager 二选一 */
  transport?: AcpTransport
  processManager?: AgentProcessManager
  logStore?: AcpLogStore
  hostAdvertisement: HostCapabilityAdvertisement
  /** Adapter 策略，只能收窄 Agent 声明 */
  capabilityPolicy?: AgentCapabilitySnapshot
  initializeParams?: Record<string, unknown>
  requestTimeoutMs?: number
  onAgentRequest?: (method: string, params: unknown) => Promise<unknown> | unknown
  onPermissionRequest?: (params: unknown, requestId: number | string) => Promise<unknown> | unknown
  onElicitationRequest?: (params: unknown, requestId: number | string) => Promise<unknown> | unknown
  onSessionNotification?: (notification: AcpSessionNotification) => void
  onStatusChange?: (status: AgentConnectionStatus, auth: AgentAuthState) => void
  now?: () => number
}

const SESSION_METHODS = {
  new: 'session/new',
  load: 'session/load',
  resume: 'session/resume',
  fork: 'session/fork',
  close: 'session/close',
  prompt: 'session/prompt',
  cancel: 'session/cancel',
  list: 'session/list',
  setMode: 'session/set_mode',
  setModel: 'session/set_model',
  setConfigOption: 'session/set_config_option',
  authenticate: 'authenticate',
} as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function sessionIdOf(value: unknown): string | null {
  const record = asRecord(value)
  const id = record?.sessionId
  return typeof id === 'string' && id.length > 0 ? id : null
}

/** session/new / session/load 响应里的模式清单与当前模式；字段缺失按「未声明」处理。 */
function sessionModesOf(value: unknown): { available: AgentModeInfo[]; current?: string } | undefined {
  const record = asRecord(value)
  const modes = asRecord(record?.modes)
  const available = modes?.availableModes ?? modes?.available
  const current = typeof modes?.currentModeId === 'string' ? modes.currentModeId : typeof modes?.current === 'string' ? modes.current : undefined
  if (!Array.isArray(available)) return current ? { available: [], current } : undefined
  const modesList = available.flatMap((item) => {
    const entry = asRecord(item)
    const id = typeof entry?.id === 'string' ? entry.id : typeof entry?.modeId === 'string' ? entry.modeId : ''
    if (!id) return []
    const name = typeof entry?.name === 'string' ? entry.name : id
    const description = typeof entry?.description === 'string' ? entry.description : undefined
    return [{ id, name, ...(description ? { description } : {}) }]
  })
  return { available: modesList, ...(current ? { current } : {}) }
}

/** session/new / session/load 响应里的模型清单；字段缺失按「未声明」处理。 */
function sessionModelsOf(value: unknown): { available: AgentModelInfo[]; current?: string } | undefined {
  const record = asRecord(value)
  const models = asRecord(record?.models)
  const available = models?.availableModels ?? models?.available
  const current = typeof models?.currentModelId === 'string' ? models.currentModelId : typeof models?.current === 'string' ? models.current : undefined
  if (!Array.isArray(available)) return current ? { available: [], current } : undefined
  const modelList = available.flatMap((item) => {
    const entry = asRecord(item)
    const id = typeof entry?.modelId === 'string' ? entry.modelId : typeof entry?.id === 'string' ? entry.id : ''
    if (!id) return []
    const name = typeof entry?.name === 'string' ? entry.name : id
    const description = typeof entry?.description === 'string' ? entry.description : undefined
    return [{ id, name, ...(description ? { description } : {}) }]
  })
  return { available: modelList, ...(current ? { current } : {}) }
}

function promptBlocks(input: AgentPromptInput): unknown[] {
  const blocks: unknown[] = []
  if (input.text) blocks.push({ type: 'text', text: input.text })
  for (const attachment of input.attachments ?? []) {
    const match = /^data:([^;]+);base64,(.*)$/s.exec(attachment.dataUrl ?? '')
    if (!match) continue
    blocks.push({ type: 'image', mimeType: match[1], data: match[2] })
  }
  for (const note of input.contextNotes ?? []) blocks.push({ type: 'text', text: `[${note.title}]\n${note.text}` })
  return blocks
}

export class AcpConnection {
  readonly key: AgentConnectionKey
  readonly connectionId: string
  readonly hostAdvertisement: HostCapabilityAdvertisement
  private readonly options: AcpConnectionOptions
  private readonly logStore: AcpLogStore
  private readonly sessionBuffer = new SessionNotificationBuffer()
  private readonly sessions = new Map<string, AgentSessionRef>()
  private readonly sessionModes = new Map<string, AgentModeInfo[]>()
  private readonly sessionModeCurrent = new Map<string, string>()
  private readonly sessionModels = new Map<string, { available: AgentModelInfo[]; current?: string }>()
  private readonly statusListeners = new Set<(status: AgentConnectionStatus, auth: AgentAuthState) => void>()
  private transport: AcpTransport | null = null
  private peer: JsonRpcPeer | null = null
  private disposeTransportLine: (() => void) | null = null
  private disposeTransportExit: (() => void) | null = null
  private protocol: ProtocolVersionLabel | null = null
  private initializeResult: unknown = null
  private exchange: InitializeExchangeRecord | null = null
  private connectionStatus: AgentConnectionStatus = 'starting'
  private authState: AgentAuthState = 'unknown'
  private capabilitySnapshot: AgentCapabilitySnapshot
  private closed = false

  constructor(options: AcpConnectionOptions) {
    this.options = options
    this.key = options.key
    this.connectionId = options.connectionId ?? deriveConnectionId(options.key)
    this.hostAdvertisement = options.hostAdvertisement
    this.logStore = options.logStore ?? new AcpLogStore()
    this.capabilitySnapshot = applyCapabilityPolicy(mapAcpCapabilities('v1', null), options.capabilityPolicy)
  }

  get status(): AgentConnectionStatus {
    return this.connectionStatus
  }

  get auth(): AgentAuthState {
    return this.authState
  }

  get protocolVersion(): ProtocolVersionLabel | null {
    return this.protocol
  }

  get capabilities(): AgentCapabilitySnapshot {
    return this.capabilitySnapshot
  }

  get initialized(): unknown {
    return this.initializeResult
  }

  get logs(): AcpLogStore {
    return this.logStore
  }

  get pendingNotifications(): number {
    return this.sessionBuffer.usage.entries
  }

  onStatusChange(listener: (status: AgentConnectionStatus, auth: AgentAuthState) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  private setStatus(status: AgentConnectionStatus, auth?: AgentAuthState): void {
    this.connectionStatus = status
    if (auth !== undefined) this.authState = auth
    for (const listener of this.statusListeners) {
      try {
        listener(this.connectionStatus, this.authState)
      } catch {
        /* 监听者异常不能打断状态推进 */
      }
    }
  }

  private ensureReady(): void {
    if (this.closed) throw new AcpConnectionError('exited', 'ACP connection is closed')
    if (this.connectionStatus !== 'ready' || !this.peer) throw new AcpConnectionError('not-ready', 'ACP connection is not ready')
  }

  private requireCapability(enabled: boolean, feature: string): void {
    if (!enabled) throw new AcpConnectionError('unsupported', `Agent does not support ${feature}`)
  }

  private attachTransport(transport: AcpTransport): void {
    this.transport = transport
    if (transport.onStderr) {
      transport.onStderr((line) => this.logStore.appendStderr(line))
    }
    this.disposeTransportLine = transport.onLine((line) => this.peer?.handleLine(line))
    this.disposeTransportExit = transport.onExit?.((info) => this.handleExit(info)) ?? null
  }

  async connect(): Promise<void> {
    if (this.closed) throw new AcpConnectionError('exited', 'ACP connection is closed')
    this.setStatus('starting')
    const transport = this.options.transport ?? this.startProcessTransport()
    this.attachTransport(transport)
    this.peer = new JsonRpcPeer({
      send: (line) => this.transport?.write(line),
      requestTimeoutMs: this.options.requestTimeoutMs ?? 60_000,
      onLog: (entry) => this.logStore.append(entry),
      onNotification: (method, params) => this.handleNotification(method, params),
      onRequest: (method, params, requestId) => this.handleAgentRequest(method, params, requestId),
      onProtocolError: (error, raw) => this.logStore.append({ direction: 'incoming', kind: 'error', payload: { protocolError: error.message, raw } }),
      now: this.options.now,
    })
    try {
      await this.initialize()
    } catch (error) {
      this.setStatus('failed')
      this.peer.dispose('initialize failed')
      await Promise.resolve(this.transport?.kill?.('initialize failed')).catch(() => undefined)
      throw error
    }
    this.setStatus('ready')
  }

  private startProcessTransport(): AcpTransport {
    const manager = this.options.processManager
    if (!manager) throw new Error('AcpConnection requires either transport or processManager')
    const handle: AgentProcessHandle = manager.start({
      connectionId: this.connectionId,
      env: this.key.env,
      cwd: this.key.cwd,
      command: this.options.command,
    })
    return {
      write: (line) => {
        handle.write(line)
      },
      onLine: (listener) => handle.onLine(listener),
      onExit: (listener) => handle.onExit(listener),
      onStderr: (listener) => handle.onStderr(listener),
      kill: (reason) => handle.kill(reason),
      stderrTail: () => handle.stderrTail(),
    }
  }

  private async initialize(): Promise<void> {
    const result = await negotiateInitialize({
      preferV2: this.options.enableV2 === true,
      onFallback: (error) => {
        this.logStore.append({
          direction: 'incoming',
          kind: 'error',
          method: 'initialize',
          payload: { fallback: true, kind: error instanceof ProtocolNegotiationError ? error.kind : 'unknown' },
          errorCode: error instanceof JsonRpcError ? error.code : undefined,
        })
      },
      initialize: async (version) => {
        const exchange = startInitializeExchange(version)
        this.exchange = exchange
        const params = {
          protocolVersion: version,
          clientCapabilities: buildAcpClientCapabilities(this.hostAdvertisement),
          ...(this.options.initializeParams ?? {}),
        }
        try {
          const response = await this.peer?.request('initialize', params)
          completeInitializeExchange(exchange, response)
          return response
        } catch (error) {
          failInitializeExchange(exchange, error)
          throw error
        }
      },
    })
    this.protocol = result.protocolVersion
    this.initializeResult = result.raw
    const rawCapabilities = asRecord(result.raw)?.agentCapabilities
    const declared = mapAcpCapabilities(result.protocolVersion, rawCapabilities)
    this.capabilitySnapshot = applyCapabilityPolicy(declared, this.options.capabilityPolicy)
  }

  private handleExit(info: AcpTransportExit): void {
    if (this.closed) return
    const wasReady = this.connectionStatus === 'ready'
    this.peer?.dispose('ACP process exited')
    this.logStore.append({ direction: 'stderr', kind: 'stderr', payload: { exit: info, stderrTail: this.transport?.stderrTail?.() ?? [] } })
    this.setStatus(wasReady ? 'disconnected' : 'failed')
  }

  private handleNotification(method: string, params: unknown): void {
    const sessionId = sessionIdOf(params) ?? (asRecord(params)?.update ? sessionIdOf(asRecord(params)?.update) : null)
    if (!sessionId) {
      this.logStore.append({ direction: 'incoming', kind: 'notification', method, payload: params })
      return
    }
    const ref = this.sessions.get(sessionId)
    if (!ref) {
      this.sessionBuffer.push(sessionId, method, params)
      return
    }
    this.emitSessionNotification({ sessionRef: ref, method, params })
  }

  private emitSessionNotification(notification: AcpSessionNotification): void {
    try {
      this.options.onSessionNotification?.(notification)
    } catch {
      /* 上层异常不能打断通知路由 */
    }
  }

  /**
   * 会话建立成功：回放该会话的缓冲通知。
   * 失败请求的迟到通知已在 catch 里按 generation 丢弃，这里只按 sessionId 回放，
   * 因为「会话建立前」到达的通知没有可用于过滤的 generation。
   */
  private replayBuffered(sessionId: string): void {
    for (const entry of this.sessionBuffer.take(sessionId)) {
      const ref = this.sessions.get(sessionId)
      if (ref) this.emitSessionNotification({ sessionRef: ref, method: entry.method, params: entry.params })
    }
  }

  private handleAgentRequest(method: string, params: unknown, requestId: number | string): Promise<unknown> | unknown {
    if (method === 'session/request_permission') {
      if (this.options.onPermissionRequest) return this.options.onPermissionRequest(params, requestId)
      return { outcome: { outcome: 'cancelled' } }
    }
    if (method === 'elicitation/create') {
      if (this.options.onElicitationRequest) return this.options.onElicitationRequest(params, requestId)
      throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Elicitation is not enabled')
    }
    if (this.options.onAgentRequest) return this.options.onAgentRequest(method, params)
    throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, `Method not found: ${method}`)
  }

  private refFor(sessionId: string): AgentSessionRef {
    return { agentId: this.key.agentId, connectionId: this.connectionId, projectId: this.key.projectId, sessionId }
  }

  private registerSession(sessionId: string): AgentSessionRef {
    const ref = this.refFor(sessionId)
    this.sessions.set(sessionId, ref)
    return ref
  }

  /** 子会话 announce：注册路由并回放 announce 之前到达的缓冲通知。 */
  registerChildSession(parent: AgentSessionRef, childSessionId: string): AgentSessionRef {
    const ref = this.refFor(childSessionId)
    this.sessions.set(childSessionId, ref)
    this.replayBuffered(childSessionId)
    void parent
    return ref
  }

  private requireSession(sessionId: string): AgentSessionRef {
    const ref = this.sessions.get(sessionId)
    if (!ref) throw new AcpConnectionError('session-unknown', `Unknown ACP session: ${sessionId}`)
    return ref
  }

  /** session/new / load 声明的模式清单；未声明返回 undefined。 */
  modesForSession(sessionId: string): AgentModeInfo[] | undefined {
    return this.sessionModes.get(sessionId)
  }

  /** session/new / load 声明的当前模式；缺省返回 undefined（UI 按清单首项兜底）。 */
  modeForSession(sessionId: string): string | undefined {
    return this.sessionModeCurrent.get(sessionId)
  }

  /** session/new / load 声明的模型清单与当前模型；未声明返回 undefined。 */
  modelsForSession(sessionId: string): { available: AgentModelInfo[]; current?: string } | undefined {
    return this.sessionModels.get(sessionId)
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.peer?.request(SESSION_METHODS.setModel, { sessionId, modelId })
    const models = this.sessionModels.get(sessionId)
    if (models) this.sessionModels.set(sessionId, { ...models, current: modelId })
  }

  async newSession(input: AgentCreateSessionInput = {}): Promise<AgentSessionRef> {
    this.ensureReady()
    const generation = this.sessionBuffer.beginGeneration()
    try {
      const response = await this.peer?.request(SESSION_METHODS.new, {
        cwd: input.cwd ?? this.key.cwd,
        // ACP schema 要求 mcpServers 数组；省略会被真实 Agent 判为 Invalid params。
        mcpServers: input.mcpServers ?? [],
        ...(input.additionalDirectories ? { additionalDirectories: input.additionalDirectories } : {}),
      })
      const sessionId = sessionIdOf(response)
      if (!sessionId) throw new AcpConnectionError('invalid-response', 'session/new response is missing sessionId')
      const modes = sessionModesOf(response)
      if (modes) {
        this.sessionModes.set(sessionId, modes.available)
        if (modes.current) this.sessionModeCurrent.set(sessionId, modes.current)
      }
      const models = sessionModelsOf(response)
      if (models) this.sessionModels.set(sessionId, models)
      const ref = this.registerSession(sessionId)
      this.replayBuffered(sessionId)
      return ref
    } catch (error) {
      this.sessionBuffer.discardGeneration(generation)
      throw error
    }
  }

  async loadSession(sessionId: string): Promise<AgentSessionRef> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.load, 'session/load')
    const generation = this.sessionBuffer.beginGeneration()
    try {
      const response = await this.peer?.request(SESSION_METHODS.load, { sessionId, cwd: this.key.cwd, mcpServers: [] })
      const modes = sessionModesOf(response)
      if (modes) {
        this.sessionModes.set(sessionId, modes.available)
        if (modes.current) this.sessionModeCurrent.set(sessionId, modes.current)
      }
      const models = sessionModelsOf(response)
      if (models) this.sessionModels.set(sessionId, models)
      const ref = this.registerSession(sessionId)
      this.replayBuffered(sessionId)
      return ref
    } catch (error) {
      this.sessionBuffer.discardGeneration(generation)
      throw error
    }
  }

  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.resume, 'session/resume')
    await this.peer?.request(SESSION_METHODS.resume, { sessionId, cwd: this.key.cwd })
    return this.registerSession(sessionId)
  }

  async forkSession(sessionId: string): Promise<AgentSessionRef> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.fork, 'session/fork')
    const response = await this.peer?.request(SESSION_METHODS.fork, { sessionId, cwd: this.key.cwd })
    const childId = sessionIdOf(response)
    if (!childId) throw new AcpConnectionError('invalid-response', 'session/fork response is missing sessionId')
    return this.registerSession(childId)
  }

  async closeSession(sessionId: string): Promise<void> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.close, 'session/close')
    await this.peer?.request(SESSION_METHODS.close, { sessionId })
    this.sessions.delete(sessionId)
    this.sessionModes.delete(sessionId)
    this.sessionModeCurrent.delete(sessionId)
    this.sessionModels.delete(sessionId)
  }

  async listSessionSummaries(): Promise<AgentSessionSummary[]> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.list, 'session/list')
    const response = await this.peer?.request(SESSION_METHODS.list, {})
    const record = asRecord(response)
    const rawSessions = Array.isArray(record?.sessions) ? record.sessions : []
    const summaries = rawSessions.flatMap((item): AgentSessionSummary[] => {
      const sessionId = sessionIdOf(item)
      if (!sessionId) return []
      const entry = asRecord(item)
      const title = typeof entry?.title === 'string' && entry.title.trim() ? entry.title : undefined
      const updatedAtRaw = typeof entry?.updatedAt === 'string' ? Date.parse(entry.updatedAt) : NaN
      const updatedAt = Number.isFinite(updatedAtRaw) ? updatedAtRaw : undefined
      const cwd = typeof entry?.cwd === 'string' && entry.cwd ? entry.cwd : undefined
      return [{ ref: this.refFor(sessionId), ...(title ? { title } : {}), ...(updatedAt ? { updatedAt } : {}), ...(cwd ? { cwd } : {}) }]
    })
    for (const summary of summaries) this.sessions.set(summary.ref.sessionId, summary.ref)
    return summaries
  }

  async listSessions(): Promise<AgentSessionRef[]> {
    return (await this.listSessionSummaries()).map((summary) => summary.ref)
  }

  async prompt(sessionId: string, input: AgentPromptInput): Promise<unknown> {
    this.ensureReady()
    this.requireSession(sessionId)
    return this.peer?.request(SESSION_METHODS.prompt, { sessionId, prompt: promptBlocks(input) }, { timeoutMs: 0 })
  }

  cancel(sessionId: string): void {
    this.ensureReady()
    this.peer?.notify(SESSION_METHODS.cancel, { sessionId })
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    this.ensureReady()
    // 能力声明有两种来源：initialize 的 modes，或 session/new / load 直接返回的模式清单。
    // 只认前者会让「会话已给出模式列表」的 Agent 在切换时被误判 unsupported。
    this.requireCapability(this.capabilitySnapshot.interactions.modes || (this.sessionModes.get(sessionId)?.length ?? 0) > 0, 'session/set_mode')
    await this.peer?.request(SESSION_METHODS.setMode, { sessionId, modeId })
    this.sessionModeCurrent.set(sessionId, modeId)
  }

  async setConfigOption(sessionId: string, optionId: string, value: unknown): Promise<void> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.interactions.configOptions, 'session/set_config_option')
    await this.peer?.request(SESSION_METHODS.setConfigOption, { sessionId, configId: optionId, value })
  }

  async authenticate(methodId: string): Promise<AgentAuthResult> {
    if (!this.peer) throw new AcpConnectionError('not-ready', 'ACP connection is not ready')
    this.setStatus('authenticating', 'authenticating')
    try {
      await this.peer.request(SESSION_METHODS.authenticate, { methodId })
      this.setStatus('ready', 'authenticated')
      return { ok: true, auth: 'authenticated' }
    } catch (error) {
      this.setStatus('ready', 'failed')
      return { ok: false, auth: 'failed', errorCode: error instanceof JsonRpcError ? String(error.code) : 'auth-failed' }
    }
  }

  async close(reason = 'connection closed'): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.disposeTransportLine?.()
    this.disposeTransportExit?.()
    this.peer?.dispose(reason)
    this.sessions.clear()
    this.sessionBuffer.clear()
    this.setStatus('disconnected')
    await Promise.resolve(this.transport?.kill?.(reason)).catch(() => undefined)
  }
}
