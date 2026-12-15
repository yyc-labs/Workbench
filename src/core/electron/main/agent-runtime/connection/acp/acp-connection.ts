/**
 * ACP 连接层（docs/reference/agent-runtime-architecture.md §5 / §13.2）。
 *
 * 职责：进程/传输生命周期、initialize 协商、认证、session 方法与通知路由。
 * 不生产展示消息：session/update 只带 AgentSessionRef 转给上层做映射。
 * 测试可以注入 AcpTransport 替换真实进程。
 */

import { toWslPath } from '../../../../../infrastructure/environment/wsl'
import { deriveConnectionId } from '../../../../../shared/agentRuntime/sessionKeys'
import type { AgentAuthResult, AgentAuthState, AgentCapabilitySnapshot, AgentConnectionKey, AgentConnectionStatus, AgentCreateSessionInput, AgentModeInfo, AgentModelInfo, AgentPromptInput, AgentSessionRef, AgentSessionSummary, HostCapabilityAdvertisement } from '../../../../../shared/agentRuntime/types'
import { AcpLogStore } from '../../debug/acp-log-store'
import { JSONRPC_METHOD_NOT_FOUND, JsonRpcError, JsonRpcPeer } from '../jsonrpc'
import type { AgentCommandSpec, AgentProcessHandle, AgentProcessManager } from '../process-manager'
import { completeInitializeExchange, failInitializeExchange, type InitializeExchangeRecord, negotiateInitialize, ProtocolNegotiationError, type ProtocolVersionLabel, startInitializeExchange } from '../protocol-negotiation'
import { SessionNotificationBuffer } from '../session-updates'
import { applyCapabilityPolicy, buildAcpClientCapabilities, mapAcpCapabilities } from './acp-capabilities'
import { buildAcpPromptBlocks } from './prompt-blocks'

export type AcpConnectionErrorCode = 'unsupported' | 'not-ready' | 'session-unknown' | 'invalid-response' | 'exited'

export class AcpConnectionError extends Error {
  readonly code: AcpConnectionErrorCode

  constructor(code: AcpConnectionErrorCode, message: string) {
    super(message)
    this.name = 'AcpConnectionError'
    this.code = code
  }
}

/**
 * 从 Agent 的非协议输出（stderr / 非 JSON stdout 行）里识别明确的错误说明。
 * CodeBuddy 遇到账号级 429 时限流文字只写到终端、不进 ACP 协议；若不接住，
 * prompt 既不返回也不发 idle，Turn 会永远停在 running。
 * 只认「429 + 限流语义」的组合，避免把普通日志或进度输出误判成失败。
 */
export function agentOutputErrorText(line: string): string | null {
  const text = line.trim()
  if (!text || !/429/.test(text)) return null
  if (!/频率限制|使用量|超出.*限制|限流|rate.?limit|too many requests|quota/i.test(text)) return null
  return text
}

/**
 * CodeBuddy 把配额/限流错误当作带 `codebuddy.ai/userMessageId` 的 session/update 发来
 * （Zed 等编辑器会把它显示成一条消息）。它不回 prompt 响应也不发 idle 相位，
 * 若不接住，Workbench 的 Turn 会永远转圈。这里识别并取出完整错误原文。
 */
export function acpErrorMessageOf(params: unknown): string | null {
  const update = asRecord(asRecord(params)?.update)
  if (!update) return null
  const meta = asRecord(update._meta)
  if (typeof meta?.['codebuddy.ai/userMessageId'] !== 'string') return null
  const parts: string[] = []
  const collect = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.trim()) parts.push(value.trim())
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item)
      return
    }
    const record = asRecord(value)
    if (!record) return
    if (typeof record.text === 'string') collect(record.text)
    if (typeof record.details === 'string') collect(record.details)
  }
  collect(update.content)
  collect(update.text)
  collect(update.details)
  const text = parts.join('\n')
  if (!text) return null
  // 只认明确的配额/限流错误，避免把带 userMessageId 的普通消息误判成失败。
  if (!/429|quota|频率限制|超出.*限制/i.test(text)) return null
  return text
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

/** 运行中 prompt 的兜底收尾观察：Agent 输出完成后只发 idle 相位、不回 prompt 响应时用它结算。 */
interface PendingPromptWatch {
  requestId: number | string | null
  sawActive: boolean
  turnKey: string | null
  settle: () => void
  /** Agent 在非协议输出里报告了明确错误（如 429）：让本轮 prompt 带原文失败。 */
  fail: (error: Error) => void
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
  /**
   * Agent 私有相位通知（session/update 里的 meta）→ 轮次相位。
   * 仅用于「Agent 输出完成却不回 session/prompt 响应」的兜底：收到 active 之后再到 idle 即视为本轮结束。
   */
  turnPhaseOf?: (update: Record<string, unknown>) => { phase: 'active' | 'idle'; turnKey?: string } | null
  /** 取消后同一会话下一条 prompt 的最小等待时间（ms），缺省 0；见 AgentAdapterDescriptor.cancelCooldownMs。 */
  cancelCooldownMs?: number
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
  setTitle: 'session/set_title',
  setConfigOption: 'session/set_config_option',
  authenticate: 'authenticate',
} as const

/** 取消后等待 Agent 确认的宽限期：没有响应则由本地结算，避免调度器被挂死请求卡住。 */
const CANCEL_SETTLE_GRACE_MS = 5_000
const CANCEL_PROMPT_COOLDOWN_DEFAULT_MS = 0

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

/** 路径比较口径：分隔符统一、大小写归一（Windows / WSL 两侧都比较）。 */
function normalizeCwdForMatch(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 会话声明在自己的根或子目录下才算本连接的会话；越界条目按跨项目处理。 */
function isCwdWithin(cwd: string, root: string): boolean {
  const target = normalizeCwdForMatch(cwd)
  const base = normalizeCwdForMatch(root)
  if (!target || !base) return true
  return target === base || target.startsWith(`${base}/`)
}

export class AcpConnection {
  readonly key: AgentConnectionKey
  readonly connectionId: string
  readonly hostAdvertisement: HostCapabilityAdvertisement
  private readonly options: AcpConnectionOptions
  private readonly logStore: AcpLogStore
  private readonly sessionBuffer = new SessionNotificationBuffer()
  private readonly sessions = new Map<string, AgentSessionRef>()
  /** 会话自己的工作目录：缺省等于连接 cwd；load/resume/fork 以它为准。 */
  private readonly sessionCwd = new Map<string, string>()
  private readonly sessionModes = new Map<string, AgentModeInfo[]>()
  private readonly sessionModeCurrent = new Map<string, string>()
  private readonly sessionModels = new Map<string, { available: AgentModelInfo[]; current?: string }>()
  /** 运行中 prompt 的兜底观察：会话 id → 观察项（CodeBuddy 等不回 prompt 响应的 Agent）。 */
  private readonly pendingPrompts = new Map<string, PendingPromptWatch>()
  /** 各会话最近一次取消时间：用于避开 Agent 侧的 cancel barrier。 */
  private readonly lastCancelAt = new Map<string, number>()
  /** session/load 期间捕获的历史回放：不直接进事件流，避免本地已有历史时重复落盘。 */
  private readonly replayCaptures = new Map<string, AcpSessionNotification[]>()
  /** 最近一次 load 捕获的回放：供上层在本地无历史时重建正文。 */
  private readonly loadedReplay = new Map<string, AcpSessionNotification[]>()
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

  /**
   * image content block 是否可用：只在 Agent 明确声明 promptCapabilities.image === false
   * 时关闭；未声明保持原有盲发行为，避免把能用图的 Agent 一起降级。
   */
  imagePromptSupported(): boolean {
    const capabilities = asRecord(asRecord(this.initializeResult)?.agentCapabilities)
    const prompt = asRecord(capabilities?.promptCapabilities)
    if (!prompt) return true
    return prompt.image !== false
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
      transport.onStderr((line) => {
        this.logStore.appendStderr(line)
        const errorText = agentOutputErrorText(line)
        if (errorText) this.failRunningPrompts(errorText)
      })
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
      onProtocolError: (error, raw) => {
        this.logStore.append({ direction: 'incoming', kind: 'error', payload: { protocolError: error.message, raw } })
        // CodeBuddy 的 429 说明常作为非 JSON stdout 行进协议层；同样接住，避免 Turn 永远转圈。
        const rawText = typeof raw === 'string' ? raw : ''
        const errorText = agentOutputErrorText(rawText) ?? agentOutputErrorText(error.message)
        if (errorText) this.failRunningPrompts(errorText)
      },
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
    // CodeBuddy 的配额/限流错误不回 prompt 也不发 idle：这里接住并结算挂起的 Turn，
    // 让 prompt 带原文失败，上层按失败链路展示并结束转圈。
    const errorText = method === 'session/update' ? acpErrorMessageOf(params) : null
    if (errorText) {
      this.logStore.append({ direction: 'incoming', kind: 'error', method: 'session/update:quota', payload: { sessionId, text: errorText } })
      this.failRunningPrompts(errorText)
      return
    }
    this.observeTurnPhase(sessionId, params)
    const ref = this.sessions.get(sessionId)
    if (!ref) {
      this.sessionBuffer.push(sessionId, method, params)
      return
    }
    const notification: AcpSessionNotification = { sessionRef: ref, method, params }
    // load 期间的回放只收回放缓冲，不路由给上层（本地历史完整时不重复落盘）。
    const capture = this.replayCaptures.get(sessionId)
    if (capture) {
      capture.push(notification)
      return
    }
    this.emitSessionNotification(notification)
  }

  /**
   * Agent 私有相位 → 运行中 prompt 的兜底收尾。
   * 必须先看到本轮的活动相位（preparing/model_streaming/...）再看到 idle，
   * 避免把 prompt 发出瞬间的「上一轮 idle」误判成本轮结束；turnKey 用于关联同一轮请求。
   */
  private observeTurnPhase(sessionId: string, params: unknown): void {
    const watch = this.pendingPrompts.get(sessionId)
    if (!watch || !this.options.turnPhaseOf) return
    const update = asRecord(asRecord(params)?.update)
    if (!update) return
    const signal = this.options.turnPhaseOf(update)
    if (!signal) return
    if (signal.phase === 'active') {
      watch.sawActive = true
      if (signal.turnKey) watch.turnKey = signal.turnKey
      return
    }
    if (!watch.sawActive) return
    if (watch.turnKey && signal.turnKey && watch.turnKey !== signal.turnKey) return
    watch.settle()
  }

  /**
   * Agent 在非协议输出（stderr / 非 JSON stdout）里报告了明确错误（如 429 限流）：
   * 让挂起的 prompt 带原文失败，避免 Turn 永远停在 running。错误是账号/连接级的，
   * 同一连接上的挂起轮次一起结算；原文由上层作为失败原因展示。
   */
  private failRunningPrompts(text: string): void {
    if (this.pendingPrompts.size === 0) return
    const error = new Error(text)
    for (const watch of this.pendingPrompts.values()) watch.fail(error)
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
      if (!ref) continue
      const notification: AcpSessionNotification = { sessionRef: ref, method: entry.method, params: entry.params }
      // load 前到达（会话还没注册）的回放通知同样进捕获，维持「回放不直接落盘」的约定。
      const capture = this.replayCaptures.get(sessionId)
      if (capture) capture.push(notification)
      else this.emitSessionNotification(notification)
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
    const cwd = input.cwd ?? this.key.cwd
    try {
      const response = await this.peer?.request(SESSION_METHODS.new, {
        cwd,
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
      this.sessionCwd.set(sessionId, cwd)
      const ref = this.registerSession(sessionId)
      this.replayBuffered(sessionId)
      return ref
    } catch (error) {
      this.sessionBuffer.discardGeneration(generation)
      throw error
    }
  }

  async loadSession(sessionId: string, options: { cwd?: string; mcpServers?: unknown[] } = {}): Promise<AgentSessionRef> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.load, 'session/load')
    const generation = this.sessionBuffer.beginGeneration()
    const capture: AcpSessionNotification[] = []
    this.replayCaptures.set(sessionId, capture)
    const cwd = options.cwd ?? this.sessionCwd.get(sessionId) ?? this.key.cwd
    try {
      const response = await this.peer?.request(SESSION_METHODS.load, { sessionId, cwd, mcpServers: options.mcpServers ?? [] })
      const modes = sessionModesOf(response)
      if (modes) {
        this.sessionModes.set(sessionId, modes.available)
        if (modes.current) this.sessionModeCurrent.set(sessionId, modes.current)
      }
      const models = sessionModelsOf(response)
      if (models) this.sessionModels.set(sessionId, models)
      // Agent 若在响应里回传实际工作目录，以它为准；否则用请求值。
      const responseCwd = asRecord(response)?.cwd
      this.sessionCwd.set(sessionId, typeof responseCwd === 'string' && responseCwd.trim() ? responseCwd : cwd)
      const ref = this.registerSession(sessionId)
      this.replayBuffered(sessionId)
      this.replayCaptures.delete(sessionId)
      this.loadedReplay.set(sessionId, capture)
      return ref
    } catch (error) {
      this.replayCaptures.delete(sessionId)
      this.sessionBuffer.discardGeneration(generation)
      throw error
    }
  }

  /** 取走最近一次 session/load 捕获的历史回放（本地没有历史时用来重建正文）。 */
  takeReplayedNotifications(sessionId: string): AcpSessionNotification[] {
    const replay = this.loadedReplay.get(sessionId) ?? []
    this.loadedReplay.delete(sessionId)
    return replay
  }

  async resumeSession(sessionId: string, options: { cwd?: string } = {}): Promise<AgentSessionRef> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.resume, 'session/resume')
    const cwd = options.cwd ?? this.sessionCwd.get(sessionId) ?? this.key.cwd
    await this.peer?.request(SESSION_METHODS.resume, { sessionId, cwd })
    this.sessionCwd.set(sessionId, cwd)
    return this.registerSession(sessionId)
  }

  async forkSession(sessionId: string): Promise<AgentSessionRef> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.history.fork, 'session/fork')
    const cwd = this.sessionCwd.get(sessionId) ?? this.key.cwd
    const response = await this.peer?.request(SESSION_METHODS.fork, { sessionId, cwd })
    const childId = sessionIdOf(response)
    if (!childId) throw new AcpConnectionError('invalid-response', 'session/fork response is missing sessionId')
    this.sessionCwd.set(childId, cwd)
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
    this.sessionCwd.delete(sessionId)
    this.lastCancelAt.delete(sessionId)
  }

  /** 会话自己的工作目录；未建立或未记录时回落到连接 cwd。 */
  cwdForSession(sessionId: string): string {
    return this.sessionCwd.get(sessionId) ?? this.key.cwd
  }

  /** 会话 cwd 是否属于本连接（Windows 与 WSL 各用一份根路径比较）。 */
  private sessionCwdBelongs(cwd: string): boolean {
    if (isCwdWithin(cwd, this.key.cwd)) return true
    if (this.key.env.kind === 'wsl') return isCwdWithin(cwd, toWslPath(this.key.cwd))
    return false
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
      // 同一进程可能报告其它项目/目录的会话：声明了 cwd 且不在本连接根下的条目按跨项目丢弃。
      // 未声明 cwd 的条目没有判据，保留（老 Agent 只回 id/title）。
      if (cwd && !this.sessionCwdBelongs(cwd)) return []
      return [{ ref: this.refFor(sessionId), ...(title ? { title } : {}), ...(updatedAt ? { updatedAt } : {}), ...(cwd ? { cwd } : {}) }]
    })
    for (const summary of summaries) {
      this.sessions.set(summary.ref.sessionId, summary.ref)
      if (summary.cwd) this.sessionCwd.set(summary.ref.sessionId, summary.cwd)
    }
    return summaries
  }

  async listSessions(): Promise<AgentSessionRef[]> {
    return (await this.listSessionSummaries()).map((summary) => summary.ref)
  }

  async prompt(sessionId: string, input: AgentPromptInput): Promise<unknown> {
    // 取消通知是异步的：等过 Agent 的 cancel barrier，否则新 prompt 可能被上一轮取消短路。
    const cooldownMs = Math.max(0, this.options.cancelCooldownMs ?? CANCEL_PROMPT_COOLDOWN_DEFAULT_MS)
    if (cooldownMs > 0) {
      const cancelledAt = this.lastCancelAt.get(sessionId)
      if (cancelledAt !== undefined) {
        const remaining = cooldownMs - ((this.options.now?.() ?? Date.now()) - cancelledAt)
        if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining))
      }
    }
    this.ensureReady()
    this.requireSession(sessionId)
    const peer = this.peer
    if (!peer) throw new AcpConnectionError('not-ready', 'ACP connection is not ready')
    // 兜底收尾：部分 Agent（CodeBuddy）完成输出后只发 idle 相位、不回 session/prompt 响应。
    // 正常响应仍优先；先看到本轮活动相位、再看到 idle 才结算，且不向 Agent 补发取消通知。
    let settleIdle: () => void = () => undefined
    const idle = new Promise<void>((resolve) => {
      settleIdle = resolve
    })
    let failPrompt: (error: Error) => void = () => undefined
    const failed = new Promise<never>((_, reject) => {
      failPrompt = reject
    })
    const watch: PendingPromptWatch = { requestId: null, sawActive: false, turnKey: null, settle: settleIdle, fail: failPrompt }
    this.pendingPrompts.set(sessionId, watch)
    const request = peer.request(SESSION_METHODS.prompt, { sessionId, prompt: buildAcpPromptBlocks(input, { images: this.imagePromptSupported() }) }, { timeoutMs: 0, onId: (id) => (watch.requestId = id) })
    // 任何一路先收尾后，迟到的 request rejection 都不能变成未处理异常。
    void request.catch(() => undefined)
    try {
      const winner = await Promise.race([request.then((result) => ({ kind: 'response' as const, result })), idle.then(() => ({ kind: 'idle' as const })), failed])
      if (winner.kind === 'response') return winner.result
      if (watch.requestId !== null) peer.cancel(watch.requestId, 'Agent finished without prompt response', { notify: false })
      return { stopReason: 'end_turn' }
    } finally {
      this.pendingPrompts.delete(sessionId)
    }
  }

  cancel(sessionId: string): void {
    this.ensureReady()
    this.lastCancelAt.set(sessionId, this.options.now?.() ?? Date.now())
    this.peer?.notify(SESSION_METHODS.cancel, { sessionId })
    // 取消兜底：Agent 可能既不回 prompt 响应也不回 cancel 结果；超过宽限期由本地收尾，
    // 保证会话调度器不会因为一个挂死的请求把后续消息永久排队。
    const watch = this.pendingPrompts.get(sessionId)
    if (!watch) return
    const timer = setTimeout(() => {
      if (this.pendingPrompts.get(sessionId) === watch) watch.settle()
    }, CANCEL_SETTLE_GRACE_MS)
    timer.unref?.()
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

  /** 客户端改会话标题（session/set_title）；返回 Agent 实际存储的标题，可能与请求不同。 */
  async setSessionTitle(sessionId: string, title: string): Promise<string | undefined> {
    this.ensureReady()
    this.requireCapability(this.capabilitySnapshot.actions.rename, 'session/set_title')
    const response = await this.peer?.request(SESSION_METHODS.setTitle, { sessionId, title })
    const stored = asRecord(response)?.title
    return typeof stored === 'string' && stored.trim() ? stored : undefined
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
    this.sessionCwd.clear()
    this.sessionBuffer.clear()
    this.pendingPrompts.clear()
    this.lastCancelAt.clear()
    this.replayCaptures.clear()
    this.loadedReplay.clear()
    this.setStatus('disconnected')
    await Promise.resolve(this.transport?.kill?.(reason)).catch(() => undefined)
  }
}
