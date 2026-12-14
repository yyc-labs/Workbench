/**
 * Agent Runtime 跨层 IPC 契约（docs/reference/agent-runtime-architecture.md §13.6）。
 *
 * main → IPC → preload → renderer 的载荷形状统一放这里；
 * renderer 不 import 主进程实现，主进程也不依赖 renderer 类型。
 */
import type { AgentStoredEvent } from './eventEnvelope'
import type { AgentAuthMethod, AgentAuthResult, AgentCapabilitySnapshot, AgentRuntimeEvent, AgentRuntimeProtocol, AgentSessionMeta, AgentSessionRef, AgentSessionState, AgentThreadSnapshot } from './types'
import type { LocalAgentCommandSuggestion } from '../localAgent/commandRules'
import type { LocalAgentErrorCode } from '../localAgent/types'

export interface AgentRuntimeListQuery {
  agentId?: string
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
  /** 撤回/置顶用的会话引用。 */
  ref: AgentSessionRef
  /** 0 基：界面显示 #position + 1。 */
  position: number
  title: string
  modelId: string
  modelName: string
  model: string
  startedAt: number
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
}

export interface AgentRuntimeCreateSessionRequest {
  agentId: string
  projectId: string | null
  title?: string
  cwd?: string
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
