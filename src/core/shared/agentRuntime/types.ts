/**
 * Agent Runtime 跨层契约（docs/reference/agent-runtime-architecture.md §4）。
 *
 * 三层身份分开：Connection（进程）→ Session（会话）→ Thread（展示投影）。
 * 任何 Map / 事件 / 路由 / 审批 / 远程订阅都使用完整 AgentSessionRef，
 * 裸 sessionId 只在单个连接内部有效，不能跨连接当键用。
 */
import type { AgentUiFileAttachment, AgentUiImageAttachment, AgentUiMessage, AgentUiToolInfo, AgentUiUsageSummary } from '../../../../packages/agent-ui/src/types'
import type { LocalAgentJournalEntry, LocalAgentRunChange, LocalAgentRunSummary, LocalAgentThreadSummary } from '../localAgent/types'

export type AgentRuntimeProtocol = 'acp' | 'native' | 'transcript'

export type AgentProtocolVersion = 'v1' | 'v2'

/** 连接运行环境：必须显式选择，禁止用「默认后端」猜测。 */
export type AgentRuntimeEnv = { kind: 'windows' } | { kind: 'wsl'; distro: string }

/** 进程连接身份：完全一致才复用同一个子进程。 */
export interface AgentConnectionKey {
  agentId: string
  /** 未知项目（transcript 按 cwd 反查失败）为 null */
  projectId: string | null
  env: AgentRuntimeEnv
  cwd: string
  /** Adapter 配置指纹：command / args / env / 版本策略变化即视为新连接 */
  configFingerprint: string
}

/** 会话身份：会话表、事件、路由、审批、远程订阅、事件存储统一使用。 */
export interface AgentSessionRef {
  agentId: string
  connectionId: string
  projectId: string | null
  /** Agent 自己的 session id；本机 Agent 用 threadId */
  sessionId: string
}

// ── 四维状态 + 独立认证（§6.2） ─────────────────────────────

export type AgentConnectionStatus = 'starting' | 'authenticating' | 'ready' | 'disconnected' | 'failed'

export type AgentAuthState = 'unknown' | 'required' | 'authenticating' | 'authenticated' | 'failed'

export type AgentSessionState = 'active' | 'archived' | 'closed'

export type AgentReplayState = 'idle' | 'loading' | 'replaying' | 'live' | 'failed'

export type AgentDeliveryState = 'unknown' | 'sent' | 'acked'

export type AgentTurnState =
  | { status: 'idle' }
  | { status: 'queued'; queuePosition: number; operationId: string }
  | { status: 'running'; startedAt: number; operationId: string; delivery: AgentDeliveryState }
  | { status: 'waiting-approval'; requestId: string; operationId: string }
  | { status: 'completed'; finishedAt: number }
  | { status: 'failed'; finishedAt: number; errorCode: string; delivery: AgentDeliveryState; errorText?: string }
  | { status: 'cancelled'; finishedAt: number }

// ── 能力：Agent 能做什么 × Workbench 提供什么（§4.2） ─────────

export interface AgentActionCapabilities {
  send: boolean
  steer: boolean
  cancel: boolean
  rename: boolean
}

export interface AgentHistoryCapabilities {
  list: boolean
  load: boolean
  resume: boolean
  fork: boolean
  close: boolean
  subscribe: boolean
}

export interface AgentInteractionCapabilities {
  permission: boolean
  question: boolean
  elicitation: boolean
  plan: boolean
  modes: boolean
  configOptions: boolean
}

export interface AgentSubagentCapabilities {
  visible: boolean
  cancel: boolean
}

export interface AgentAuthenticationCapabilities {
  terminal: boolean
  browser: boolean
}

/** Agent 能消费哪些 MCP Server 传输形态（initialize 声明，stdio 属协议基线不单列）。 */
export interface AgentMcpCapabilities {
  http: boolean
  sse: boolean
}

/** Agent 自身能力：initialize 响应与我方策略逐项取交集后的结果。 */
export interface AgentCapabilitySnapshot {
  protocol: AgentRuntimeProtocol
  protocolVersion?: AgentProtocolVersion
  actions: AgentActionCapabilities
  history: AgentHistoryCapabilities
  interactions: AgentInteractionCapabilities
  subagents: AgentSubagentCapabilities
  authentication: AgentAuthenticationCapabilities
  mcp: AgentMcpCapabilities
}

export type AgentCapabilityDraft = {
  [K in keyof AgentCapabilitySnapshot]?: K extends 'protocol' | 'protocolVersion' ? AgentCapabilitySnapshot[K] : Partial<AgentCapabilitySnapshot[K]>
}

/** Workbench 能向 Agent 提供什么，按真实实现如实声明（属于连接，不属于会话）。 */
export interface HostCapabilityAdvertisement {
  filesystem: { readTextFile: boolean; writeTextFile: boolean }
  terminal: { create: boolean; output: boolean; waitForExit: boolean; kill: boolean; release: boolean }
  permissions: { request: boolean }
  elicitation: { form: boolean; url: boolean }
  mcp: { forward: boolean }
}

// ── 结构化消息内容（§4.4） ──────────────────────────────────

export type AgentContentBlockOp = 'append' | 'update' | 'replace'

export type AgentContentBlockStatus = 'streaming' | 'complete' | 'failed'

export interface AgentContentBlockBase {
  /** 稳定块 id：优先协议 id（按 kind 加前缀），否则由 (messageId, 序位, kind) 派生 */
  blockId: string
  kind: string
  status?: AgentContentBlockStatus
}

export type AgentTextBlock = AgentContentBlockBase & { kind: 'text'; text: string }
export type AgentMediaBlock = AgentContentBlockBase & { kind: 'image' | 'resource'; mimeType?: string; uri?: string; data?: string }
export type AgentToolCallBlock = AgentContentBlockBase & { kind: 'tool-call'; toolCallId: string; title?: string; rawInput?: unknown }
export type AgentToolResultBlock = AgentContentBlockBase & { kind: 'tool-result'; toolCallId: string; rawOutput?: unknown; isError?: boolean }
export type AgentDiffBlock = AgentContentBlockBase & { kind: 'diff'; path: string; oldText?: string; newText?: string }
export type AgentTerminalBlock = AgentContentBlockBase & { kind: 'terminal'; terminalId: string; output: string; exitCode?: number }
export type AgentReasoningBlock = AgentContentBlockBase & { kind: 'reasoning'; text: string }
export type AgentStructuredBlock = AgentContentBlockBase & { kind: 'structured'; data: unknown; schema?: string }
export type AgentUnknownBlock = AgentContentBlockBase & { kind: 'unknown'; contentType?: string; raw: unknown }

export type AgentContentBlock = AgentTextBlock | AgentMediaBlock | AgentToolCallBlock | AgentToolResultBlock | AgentDiffBlock | AgentTerminalBlock | AgentReasoningBlock | AgentStructuredBlock | AgentUnknownBlock

// ── 工具状态机（保留协议原始状态，§2.3 / §6.2） ──────────────

export type AgentToolCallStatus = 'pending' | 'waiting-for-confirmation' | 'in-progress' | 'paused' | 'completed' | 'failed' | 'rejected' | 'canceled'

export interface AgentToolLocation {
  path: string
  line?: number
}

/** AgentUiToolInfo 的运行时扩展：原始状态与原始输入输出分开保存，互不覆盖。 */
export interface AgentRuntimeToolInfo extends AgentUiToolInfo {
  protocolStatus?: AgentToolCallStatus
  /** 协议里的工具类别（read / edit / execute ...） */
  kind?: string
  rawInput?: unknown
  rawOutput?: unknown
  locations?: AgentToolLocation[]
}

// ── 计划 / 用量 / 模式 / 配置 ───────────────────────────────

export type AgentPlanItemStatus = 'pending' | 'in-progress' | 'completed'

export interface AgentPlanItem {
  content: string
  status: AgentPlanItemStatus
  priority?: number
}

export type AgentPlanSnapshot = { kind: 'items'; items: AgentPlanItem[]; planId?: string } | { kind: 'markdown'; markdown: string; path?: string }

export type AgentUsageSummary = AgentUiUsageSummary & {
  /** 上下文占用（若 Agent 上报） */
  contextUsed?: number
  contextSize?: number
  costUsd?: number
}

export interface AgentModeInfo {
  id: string
  name: string
  description?: string
}

/** ACP session/new 声明的可选模型。 */
export interface AgentModelInfo {
  id: string
  name: string
  description?: string
}

export interface AgentModeState {
  currentModeId: string
  availableModes: AgentModeInfo[]
}

export type AgentConfigOptionValue = string | number | boolean | null

export interface AgentConfigOptionChoice {
  value: string
  name: string
  description?: string
}

export interface AgentConfigOption {
  id: string
  name: string
  description?: string
  type: 'select' | 'boolean' | 'unknown'
  currentValue?: AgentConfigOptionValue
  options?: AgentConfigOptionChoice[]
  raw?: unknown
}

// ── 权限与 Elicitation（§8） ────────────────────────────────

export type AgentPermissionOutcome = 'allow-once' | 'allow-always' | 'reject-once' | 'reject-always' | 'action'

export interface AgentPermissionOption {
  optionId: string
  name: string
  kind: AgentPermissionOutcome
}

export interface AgentPermissionRequest {
  requestId: string
  sessionRef: AgentSessionRef
  toolCallId?: string
  title: string
  toolKind?: string
  options: AgentPermissionOption[]
  /** 原始协议载荷，调试与降级展示用 */
  raw: unknown
  createdAt: number
  /** 映射到统一审批通道后的审批 id */
  approvalRequestId?: string
}

export type AgentElicitationFieldType = 'string' | 'number' | 'boolean' | 'enum'

export interface AgentElicitationField {
  name: string
  label?: string
  description?: string
  required: boolean
  type: AgentElicitationFieldType
  options?: Array<{ value: string; label?: string }>
  raw?: unknown
}

export interface AgentElicitationRequest {
  requestId: string
  sessionRef: AgentSessionRef
  mode: 'form' | 'url'
  message: string
  url?: string
  fields: AgentElicitationField[]
  raw: unknown
  createdAt: number
}

// ── 子会话（§7） ────────────────────────────────────────────

export interface AgentSubagentAssociation {
  title?: string
  description?: string
  canCancel: boolean
  cwd?: string
  additionalDirectories?: string[]
}

export interface AgentSubagentLink {
  session: AgentSessionRef
  association: AgentSubagentAssociation
}

// ── 会话与线程快照（§4.3） ──────────────────────────────────

export interface AgentQueuedTurn {
  operationId: string
  messageRef: string
  enqueuedAt: number
  state: 'queued' | 'sending' | 'delivery-unknown'
  /** 排队正文预览：队列卡直接展示用户写的内容，而不是内部 operationId。 */
  text?: string
  /** 派发前被拒的原因（缺密钥、正文超长等）：非空时不再自动派发，等用户重试或撤回。 */
  error?: string
  /** 附件数量摘要：正文与图片跨窗口广播时只带计数，图片本体留在 pendingPrompts 里。 */
  imageCount?: number
  fileCount?: number
  noteCount?: number
}

export interface AgentSessionMeta {
  ref: AgentSessionRef
  parent?: AgentSessionRef
  title: string
  /** 用户手动改名后置位：Agent 自动标题（session_info_update / 列表刷新）不再覆盖。 */
  titleLocked?: boolean
  state: AgentSessionState
  /** 连接维度投影；断线不推进会话状态 */
  connection: AgentConnectionStatus
  auth: AgentAuthState
  turn: AgentTurnState
  capabilities: AgentCapabilitySnapshot
  cwd?: string
  createdAt: number
  updatedAt: number
  children: AgentSessionRef[]
  mode?: string
  /** Agent 声明的可选模式（session/new 响应）；能力未开放时 UI 不渲染切换入口。 */
  availableModes?: AgentModeInfo[]
  /** ACP 当前模型；缺省表示 Agent 未声明模型。 */
  model?: string
  /** ACP 声明的可选模型（session/new 响应）。 */
  availableModels?: AgentModelInfo[]
  configOptions?: AgentConfigOption[]
  /** native：本机 Agent 线程摘要投影（桌面工作台迁移期展示用）；其他来源缺省。 */
  nativeThread?: LocalAgentThreadSummary
}

/** AgentUiMessage 的运行时扩展：结构化块与来源标记由事件归约生成。 */
export interface AgentRuntimeMessage extends AgentUiMessage {
  blocks?: AgentContentBlock[]
  permission?: AgentPermissionRequest
  subagentRef?: AgentSessionRef
  source?: AgentRuntimeProtocol
  /** 归属轮次：本机 Agent 的 run id；ACP/transcript 可能缺省。 */
  runId?: string
  /** native：运行中插话注入的用户消息（桌面队列按它做落地对账）。 */
  interjection?: boolean
}

/**
 * 本机 Agent 的轮次扩展：改动、日志与完整摘要只在本机 Agent 上有意义。
 * 统一模型保留这些字段供桌面工作台无损迁移，其他 Adapter 不填。
 */
export interface AgentRuntimeRunExtras {
  summary: LocalAgentRunSummary
  messageIds: string[]
  changes: LocalAgentRunChange[]
  journal: LocalAgentJournalEntry[]
}

export interface AgentRuntimeSessionExtras {
  runs: AgentRuntimeRunExtras[]
}

export interface AgentThreadSnapshot {
  session: AgentSessionMeta
  /** 正文来源：Agent 回放 or 本地事件日志（§6.4） */
  authority: 'agent' | 'local'
  replay: AgentReplayState
  messages: AgentRuntimeMessage[]
  children: AgentSubagentLink[]
  pendingPermissions: AgentPermissionRequest[]
  /** Elicitation 请求与权限请求同构，单独列；UI 复用提问卡 */
  pendingElicitations?: AgentElicitationRequest[]
  plan?: AgentPlanSnapshot
  usage?: AgentUsageSummary
  queue: AgentQueuedTurn[]
  /** 本机 Agent 专属轮次扩展；其他来源缺省。 */
  extras?: AgentRuntimeSessionExtras
}

// ── 事件（§4.5） ────────────────────────────────────────────

export interface AgentSessionEventEnvelope {
  sessionRef: AgentSessionRef
  event: AgentRuntimeEvent
}

export type AgentRuntimeEvent =
  | { type: 'session-updated'; session: AgentSessionMeta }
  | { type: 'turn-updated'; turn: AgentTurnState }
  | { type: 'connection-updated'; connection: AgentConnectionStatus; auth: AgentAuthState }
  | { type: 'message'; message: AgentRuntimeMessage }
  | { type: 'message-block'; messageId: string; blockId: string; op: AgentContentBlockOp; block: AgentContentBlock }
  | { type: 'tool-updated'; tool: AgentRuntimeToolInfo }
  | { type: 'plan-updated'; plan: AgentPlanSnapshot }
  | { type: 'permission-requested'; request: AgentPermissionRequest }
  | { type: 'permission-resolved'; requestId: string; approved: boolean; outcome?: AgentPermissionOutcome }
  | { type: 'elicitation-requested'; request: AgentElicitationRequest }
  | { type: 'elicitation-resolved'; requestId: string; cancelled?: boolean }
  | { type: 'subagent-updated'; parent: AgentSessionRef; link: AgentSubagentLink }
  | { type: 'queue'; queue: AgentQueuedTurn[] }
  | { type: 'mode'; mode: string }
  | { type: 'config'; options: AgentConfigOption[] }
  | { type: 'usage'; usage: AgentUsageSummary }
  | { type: 'extras-updated'; extras: AgentRuntimeSessionExtras }
  | { type: 'error'; errorCode: string; operationId?: string; text?: string }

// ── 动作输入 / 结果 ────────────────────────────────────────

export interface AgentPromptContextNote {
  id: string
  kind: string
  title: string
  text: string
}

export interface AgentPromptInput {
  text: string
  operationId: string
  messageRef?: string
  attachments?: AgentUiImageAttachment[]
  files?: AgentUiFileAttachment[]
  contextNotes?: AgentPromptContextNote[]
  /** native：本轮使用的模型；缺省沿用新建会话时的选择或项目默认模型。 */
  modelId?: string
  /**
   * 运行中的处理意图：'auto' 由主进程按能力决定（native 一律插话），'queue' 强制排在本轮之后。
   * 队列真相在主进程，所以「排队等待」这个用户选择必须随消息一起送进来，不能靠渲染层拦。
   */
  intent?: AgentPromptIntent
}

export type AgentPromptIntent = 'auto' | 'queue'

export interface AgentSteerInput {
  text: string
  operationId: string
  messageRef?: string
  attachments?: AgentUiImageAttachment[]
  files?: AgentUiFileAttachment[]
  contextNotes?: AgentPromptContextNote[]
}

export interface AgentSteerResult {
  mode: 'steer' | 'queued'
  operationId: string
}

/** 发送受理结果：sent=已派发；steer=插进当前轮；queued=排在本轮之后。 */
export interface AgentPromptResult {
  mode: 'sent' | 'steer' | 'queued'
  operationId: string
  duplicate?: boolean
}

export interface AgentForkInput {
  title?: string
  cwd?: string
}

export interface AgentCreateSessionInput {
  cwd?: string
  title?: string
  additionalDirectories?: string[]
  mcpServers?: unknown[]
  /** native：新会话首轮使用的模型；ACP 忽略（模型走会话配置）。 */
  modelId?: string
}

/** ACP 每连接同时运行的会话数：默认 4，设置里可调（1–12）。 */
export const DEFAULT_ACP_SESSION_CONCURRENCY = 4
export const MIN_ACP_SESSION_CONCURRENCY = 1
export const MAX_ACP_SESSION_CONCURRENCY = 12

export interface AgentAuthInput {
  methodId: string
  /** 终端登录时使用的命令；浏览器流程为空 */
  command?: string
}

export interface AgentAuthResult {
  ok: boolean
  auth: AgentAuthState
  errorCode?: string
}

/** 会话列表的轻量摘要：历史列表只带元信息，正文按需 load。 */
export interface AgentSessionSummary {
  ref: AgentSessionRef
  title?: string
  updatedAt?: number
  cwd?: string
}

export interface AgentAuthMethod {
  id: string
  name: string
  description?: string
}

export interface AgentProbeResult {
  available: boolean
  binary?: string
  version?: string
  acp: boolean
  protocolVersions: AgentProtocolVersion[]
  errorCode?: string
  /** 真实 initialize 交换得到的能力快照（探测时做过握手才有）。 */
  capabilities?: AgentCapabilitySnapshot
  /** initialize 返回的登录方式；UI 的登录入口据此渲染。 */
  authMethods?: AgentAuthMethod[]
}

// ── Adapter / Connection / Session 句柄契约（§5.2 / §9.1） ──

export interface AgentConnectionContext {
  key: AgentConnectionKey
  projectPath?: string
  /** 连接关闭时中止启动与进行中的请求 */
  signal?: AbortSignal
}

export interface AgentSessionHandle {
  readonly session: AgentSessionMeta
  prompt(input: AgentPromptInput): Promise<void>
  steer(input: AgentSteerInput): Promise<AgentSteerResult>
  cancel(): Promise<void>
  load(): Promise<void>
  resume(): Promise<void>
  fork(input: AgentForkInput): Promise<AgentSessionHandle>
  close(): Promise<void>
  setMode(modeId: string): Promise<void>
  setConfigOption(optionId: string, value: unknown): Promise<void>
  dispose(): Promise<void>
}

export interface AgentConnection {
  readonly key: AgentConnectionKey
  readonly connectionId: string
  readonly status: AgentConnectionStatus
  readonly auth: AgentAuthState
  readonly protocolVersion: AgentProtocolVersion
  readonly capabilities: AgentCapabilitySnapshot
  readonly hostAdvertisement: HostCapabilityAdvertisement
  authenticate(input: AgentAuthInput): Promise<AgentAuthResult>
  listSessions(): Promise<AgentSessionMeta[]>
  createSession(input: AgentCreateSessionInput): Promise<AgentSessionHandle>
  loadSession(sessionId: string): Promise<AgentSessionHandle>
  close(): Promise<void>
}

export interface AgentAdapter {
  readonly agentId: string
  probe(): Promise<AgentProbeResult>
  connect(ctx: AgentConnectionContext): Promise<AgentConnection>
}

/** Adapter 未声明的能力统一返回该错误码，UI 提前隐藏入口而不是运行时才报错。 */
export const AGENT_RUNTIME_UNSUPPORTED = 'unsupported'
