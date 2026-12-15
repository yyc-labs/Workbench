/**
 * Agent 工作台侧的运行时投影（docs/reference/agent-runtime-architecture.md §13.8）。
 *
 * Agent 页历史列表与会话正文统一从 Agent Runtime 会话目录取数：
 * - 本机 Agent 沿用 `nativeThread` / `extras` 的既有投影；
 * - ACP / transcript 没有本机轮次扩展，按快照归并成一个只读轮次，交给同一套对话渲染。
 */
import type { AgentRuntimeMessage, AgentRuntimeProtocol, AgentSessionMeta, AgentThreadSnapshot } from '../../../shared/agentRuntime/types'
import type { LocalAgentMessage, LocalAgentRunDetail, LocalAgentRunStatus, LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { nativeThreadOf, nativeTurnsOf } from './nativeRuntimeProjection'

export type AgentWorkspaceThread = LocalAgentThreadSummary & { source: AgentRuntimeProtocol }

function statusOf(meta: AgentSessionMeta): LocalAgentRunStatus {
  switch (meta.turn.status) {
    case 'running':
      return 'running'
    case 'queued':
      return 'queued'
    case 'waiting-approval':
      return 'waiting-approval'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
    default:
      return 'success'
  }
}

function runtimeErrorOf(meta: AgentSessionMeta): string | null {
  if (meta.turn.status !== 'failed') return null
  // 完整原文优先：errorCode 只够分类，原文才能讲清 ACP Agent 为什么没发出消息。
  return meta.turn.errorText || meta.turn.errorCode
}

/** 非本机来源的线程摘要：字段口径与本机摘要一致，模型/计数留空。 */
function externalThreadOf(meta: AgentSessionMeta): LocalAgentThreadSummary {
  return {
    id: meta.ref.sessionId,
    projectId: meta.ref.projectId ?? '',
    projectPath: meta.cwd ?? '',
    title: meta.title || meta.ref.sessionId,
    status: statusOf(meta),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    lastRunId: '',
    runCount: 0,
    changeCount: 0,
    activeRunStartedAt: meta.turn.status === 'running' ? meta.turn.startedAt : null,
    modelId: '',
    modelName: '',
    model: '',
    error: runtimeErrorOf(meta),
    contextTokens: null,
    titleLocked: meta.titleLocked === true,
    archivedAt: meta.state === 'archived' ? meta.updatedAt : null,
  }
}

/** 历史列表行：本机走 Adapter 摘要，其它来源按 meta 兜底；`source` 供列表做格式区分。 */
export function workspaceThreadOf(meta: AgentSessionMeta): AgentWorkspaceThread {
  const source = meta.capabilities.protocol
  const summary = source === 'native' ? nativeThreadOf(meta) : externalThreadOf(meta)
  return { ...summary, source }
}

/** 在统一会话目录中按项目 + 线程反查（优先本机，避免不同来源 sessionId 撞车）。 */
export function runtimeMetaInSessions(sessions: AgentSessionMeta[], projectId: string, threadId: string): AgentSessionMeta | null {
  const match = (meta: AgentSessionMeta) => meta.ref.projectId === projectId && meta.ref.sessionId === threadId
  return sessions.find((meta) => meta.capabilities.protocol === 'native' && match(meta)) ?? sessions.find(match) ?? null
}

function stringifyUnknown(value: unknown): string {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

/** 工具卡展开内容：本机 tool.detail 优先，其它协议从内容块兜底。 */
function toolDetailOf(message: AgentRuntimeMessage): string | undefined {
  if (message.tool?.detail) return message.tool.detail
  const parts: string[] = []
  for (const block of message.blocks ?? []) {
    if (block.kind === 'text') parts.push(block.text)
    else if (block.kind === 'terminal') parts.push(block.output)
    else if (block.kind === 'diff') parts.push(`${block.path}\n${block.newText ?? ''}`)
    else if (block.kind === 'tool-result') parts.push(stringifyUnknown(block.rawOutput))
  }
  const text = parts.filter((part) => part.trim()).join('\n\n')
  return text || undefined
}

/** 归约只替换真正变化的那条消息对象：按对象身份缓存投影结果，未变化的正文段保持引用稳定，下游 memo 才生效。 */
const localMessageCache = new WeakMap<AgentRuntimeMessage, LocalAgentMessage>()

function toLocalMessage(message: AgentRuntimeMessage): LocalAgentMessage {
  const cached = localMessageCache.get(message)
  if (cached) return cached
  const projected = buildLocalMessage(message)
  localMessageCache.set(message, projected)
  return projected
}

function buildLocalMessage(message: AgentRuntimeMessage): LocalAgentMessage {
  const base: LocalAgentMessage = {
    id: message.id,
    role: message.role,
    content: message.content,
    at: message.at,
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    ...(message.files?.length ? { files: message.files } : {}),
    ...(message.contextNotes?.length ? { contextNotes: message.contextNotes } : {}),
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(message.pending ? { pending: true } : {}),
    ...(message.compressSummary ? { compressSummary: message.compressSummary } : {}),
    ...(message.interjection ? { interjection: true } : {}),
  }
  if (!message.tool) return base
  const detail = toolDetailOf(message)
  return {
    ...base,
    role: 'tool',
    content: message.tool.summary ?? message.tool.name,
    tool: {
      callId: message.tool.callId,
      name: message.tool.name,
      source: message.tool.source,
      status: message.tool.status,
      ...(message.tool.summary ? { summary: message.tool.summary } : {}),
      ...(detail ? { detail } : {}),
      ...(message.tool.target ? { target: message.tool.target } : {}),
      ...(message.tool.params?.length ? { params: message.tool.params } : {}),
      ...(typeof message.tool.durationMs === 'number' ? { durationMs: message.tool.durationMs } : {}),
      ...(message.tool.exitCode !== undefined ? { exitCode: message.tool.exitCode } : {}),
    },
  }
}

/** 非本机快照 → 单个只读轮次；空会话也返回详情，正文区给出空态。 */
function externalTurnOf(snapshot: AgentThreadSnapshot): LocalAgentRunDetail {
  const meta = snapshot.session
  const status = statusOf(meta)
  const terminal = status === 'success' || status === 'failed' || status === 'cancelled'
  const messages = snapshot.messages.filter((message) => message.role !== 'tool' || message.tool).map(toLocalMessage)
  return {
    summary: {
      id: `${meta.ref.agentId}:${meta.ref.sessionId}`,
      threadId: meta.ref.sessionId,
      projectId: meta.ref.projectId ?? '',
      projectPath: meta.cwd ?? '',
      title: meta.title || meta.ref.sessionId,
      status,
      modelId: '',
      modelName: '',
      model: '',
      step: 0,
      startedAt: meta.createdAt,
      endedAt: terminal ? meta.updatedAt : null,
      error: runtimeErrorOf(meta),
      changeCount: 0,
      commandCount: 0,
      contextTokens: null,
    },
    messages,
    changes: [],
    journal: [],
  }
}

/** 会话正文：本机按轮次合并成同一份详情，其它来源合成一个只读轮次。 */
export function runtimeTurnDetailOf(snapshot: AgentThreadSnapshot | null | undefined): LocalAgentRunDetail | null {
  if (!snapshot) return null
  if (snapshot.session.capabilities.protocol !== 'native') return externalTurnOf(snapshot)
  const turns = nativeTurnsOf(snapshot)
  if (!turns) return externalTurnOf(snapshot)
  const latest = turns[turns.length - 1]
  return {
    ...latest,
    messages: turns.flatMap((turn) => turn.messages),
    changes: turns.flatMap((turn) => turn.changes),
    journal: turns.flatMap((turn) => turn.journal),
  }
}
