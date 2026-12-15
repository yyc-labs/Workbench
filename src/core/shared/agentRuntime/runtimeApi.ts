/**
 * Agent Runtime 跨层 IPC 契约（docs/reference/agent-runtime-architecture.md §13.6）。
 *
 * main → IPC → preload → renderer 的载荷形状统一放这里；
 * renderer 不 import 主进程实现，主进程也不依赖 renderer 类型。
 */

import type { LocalAgentCommandSuggestion } from '../localAgent/commandRules'
import type { LocalAgentContextNote, LocalAgentErrorCode, LocalAgentFileAttachment, LocalAgentImageAttachment } from '../localAgent/types'
import type { AgentStoredEvent } from './eventEnvelope'
import type { AgentAuthMethod, AgentAuthResult, AgentCapabilitySnapshot, AgentConfigOption, AgentConnectionStatus, AgentModeInfo, AgentModelInfo, AgentRuntimeEvent, AgentRuntimeProtocol, AgentSessionMeta, AgentSessionRef, AgentSessionState, AgentThreadSnapshot } from './types'

export interface AgentRuntimeListQuery {
  agentId?: string
  /** 远程目录用：排除只读协议来源（如 CLI 转录），避免上千条历史占满分页。 */
  excludeProtocols?: AgentRuntimeProtocol[]
  projectId?: string | null
  state?: AgentSessionState[]
  cursor?: string
  limit: number
}

export interface AgentRuntimeSessionList {
  items: AgentSessionMeta[]
  nextCursor?: string
}

/** native 项目级排队项（实体是 LocalAgentService 的 run，不是统一调度器的 Turn）。 */
export interface AgentNativeQueueItem {
  runId: string
  threadId: string
  /** 撤回/置顶/排序用的会话引用。 */
  ref: AgentSessionRef
  /** 0 基：界面显示 #position + 1。 */
  position: number
  title: string
  modelId: string
  modelName: string
  model: string
  startedAt: number
  /** 排队正文：从 queued 快照读出，队列卡展示用户写的原文而不是截断标题。 */
  prompt: string
  /** 已落盘的图片附件（只有路径引用，渲染层按既有链路读回缩略图）。 */
  attachments: LocalAgentImageAttachment[]
  files: LocalAgentFileAttachment[]
  contextNotes: LocalAgentContextNote[]
  /** 派发失败后留在队列里的原因；非空时不再自动重试，等用户点重试或撤回。 */
  error?: string
}

/** 探测结果 + 能力策略：renderer 只按这里声明渲染入口。 */
export interface AgentRuntimeAgentInfo {
  agentId: string
  label: string
  protocol: AgentRuntimeProtocol
  available: boolean
  acp: boolean
  version?: string
  protocolVersions: string[]
  capabilities: AgentCapabilitySnapshot
  /** initialize 声明的登录方式；空/缺省时不渲染登录入口。 */
  authMethods?: AgentAuthMethod[]
  errorCode?: string
  /** 最近一次会话缓存下来的元信息：新对话首连前先复用，不必为渲染控件提前建会话。 */
  cachedSession?: AgentRuntimeCachedSessionSchema
  /** 用户上次显式切换的模式 / 模型（agent-runtime/preferences.json）。 */
  preferredMode?: string
  preferredModel?: string
  /** 描述符 / agent_servers.json 声明的默认模式：没有偏好时新对话控件与新建会话都取它。 */
  defaultModeId?: string
}

/** 从已落盘的会话元信息里摘出的模式/模型/配置清单，只用于输入区渲染。 */
export interface AgentRuntimeCachedSessionSchema {
  availableModes: AgentModeInfo[]
  availableModels: AgentModelInfo[]
  configOptions?: AgentConfigOption[]
  /** 最近会话的当前模式 / 模型（没有显式偏好时作为控件初值）。 */
  mode?: string
  model?: string
}

/** 自定义 ACP Agent 文件快照：设置页编辑器直接读写 `agent_servers.json`。 */
export interface AgentRuntimeCustomAgentsSnapshot {
  path: string
  agents: import('../types').AgentRuntimeAcpAgentConfig[]
}

export interface AgentRuntimeCreateSessionRequest {
  agentId: string
  projectId: string | null
  title?: string
  /** 会话自己的工作目录；缺省用项目根。 */
  cwd?: string
  /** ACP：会话附加目录，随 session/new 原样上报。 */
  additionalDirectories?: string[]
  /** native：新会话后续轮次的默认模型。 */
  modelId?: string
}

/** native 专属实时信号：不参与统一 Thread 归约，但旧工作台仍需展示（压缩进度/重连/命令规则候选）。 */
export type AgentNativeSignal =
  | { kind: 'compress-progress'; projectId: string; threadId: string; content: string }
  | { kind: 'retry'; projectId: string; threadId: string; runId: string; attempt: number; maxRetries: number; delayMs: number; errorCode: LocalAgentErrorCode }
  | { kind: 'command-rules-suggested'; projectId: string; runId: string; threadId?: string; item: LocalAgentCommandSuggestion }

/** 主进程广播：snapshot 为权威，event 供增量归约与断线续传。 */
export type AgentRuntimeBroadcast =
  | { kind: 'event'; sessionRef: AgentSessionRef; event: AgentRuntimeEvent; seq: number; eventId: string; receivedAt: number }
  | { kind: 'snapshot'; snapshot: AgentThreadSnapshot }
  | { kind: 'session-meta'; meta: AgentSessionMeta }
  | { kind: 'auth'; agentId: string; connectionId?: string; result: AgentAuthResult }
  | { kind: 'native-signal'; signal: AgentNativeSignal }

export interface AgentRuntimeHistoryResult {
  events: AgentStoredEvent[]
  snapshotSeq: number | null
  truncatedTail: boolean
}

export interface AgentRuntimeDebugConnection {
  connectionId: string
  agentId: string
  status: string
}

/** 运行中的 ACP 进程（每个 Agent×项目一个连接）：设置页列出并手动结束没用的连接。 */
export interface AgentRuntimeConnectionInfo {
  connectionId: string
  agentId: string
  agentLabel: string
  projectId: string | null
  cwd: string
  status: AgentConnectionStatus
  /** 最近一次活动时间（ms）：发送、取消、收到通知都会续期。 */
  lastUsedAt: number
  /** 该连接下的会话总数与正在运行/等待审批的数量。 */
  sessions: number
  runningSessions: number
}

export type AgentRuntimeDebugDirection = 'incoming' | 'outgoing' | 'stderr'
export type AgentRuntimeDebugKind = 'request' | 'response' | 'notification' | 'error' | 'stderr'

export interface AgentRuntimeDebugQuery {
  connectionId?: string
  direction?: AgentRuntimeDebugDirection
  kind?: AgentRuntimeDebugKind
  method?: string
  contains?: string
}

/** 与主进程 AcpLogEntry 结构兼容；payloadText 已脱敏。 */
export interface AgentRuntimeDebugEntry {
  seq: number
  at: number
  direction: AgentRuntimeDebugDirection
  kind: AgentRuntimeDebugKind
  method?: string
  requestId?: string | number
  errorCode?: number
  durationMs?: number
  payloadText: string
  payloadBytes: number
  redacted: boolean
  /** 命中的连接（多连接合并查询时由主进程补上） */
  connectionId?: string
  agentId?: string
}

export interface AgentRuntimeDebugSnapshot {
  entries: AgentRuntimeDebugEntry[]
  connections: AgentRuntimeDebugConnection[]
  usage: { entries: number; bytes: number; maxEntries: number; maxBytes: number }
}

export interface AgentRuntimeElicitationResponse {
  requestId: string
  action: 'accept' | 'decline' | 'cancel'
  answers?: Record<string, unknown>
}

/** Host 写入备份元数据（G7）：主进程落盘，桌面工具卡展开区展示与恢复。 */
export interface AgentHostBackupRecord {
  id: string
  originalPath: string
  backupPath: string
  /** 发起写入的 ACP 会话（可解析时）。 */
  sessionRef?: AgentSessionRef
  /** 协议工具调用 id（Host fs 请求暂不携带，保留字段）。 */
  toolCallId?: string
  createdAt: number
  size: number
  sha256: string
}

export interface AgentHostBackupListQuery {
  sessionRef?: AgentSessionRef
  originalPath?: string
  limit?: number
}

export interface AgentHostBackupRestoreResult {
  ok: boolean
  restoredPath?: string
  error?: string
}
