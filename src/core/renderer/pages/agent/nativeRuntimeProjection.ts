/**
 * 本机 Agent 的旧工作台投影（docs/reference/agent-runtime-architecture.md §13.8）。
 *
 * 桌面工作台已从 `localAgentSlice` 迁到统一快照：
 * - 线程摘要来自 `AgentSessionMeta.nativeThread`；
 * - 轮次 / 消息来自 `AgentThreadSnapshot.extras`（native Adapter 写入）。
 * extras 只在轮次终态定稿（改动、日志要等收尾），运行中的轮次因此需要在这里
 * 按 `message.runId` + 会话 turn 状态补一条实时投影，否则发送后整段对话不可见。
 */
import type { AgentRuntimeMessage, AgentSessionMeta, AgentThreadSnapshot } from '../../../shared/agentRuntime/types'
import type { LocalAgentMessage, LocalAgentRunDetail, LocalAgentRunStatus, LocalAgentRunSummary, LocalAgentThreadSummary } from '../../../shared/localAgent/types'

function turnStatus(meta: AgentSessionMeta): LocalAgentRunStatus {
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

/**
 * 统一 meta → 旧工作台的线程摘要。
 * nativeThread 是 Adapter 读盘聚合出的完整摘要（模型/用量/计数），但其中的运行状态会落后于实时
 * `meta.turn`：状态、更新时间、错误与归档一律以 meta 为准，其余字段沿用摘要。
 */
export function nativeThreadOf(meta: AgentSessionMeta): LocalAgentThreadSummary {
  const status = turnStatus(meta)
  const activeRunStartedAt = status === 'running' ? (meta.turn.status === 'running' ? meta.turn.startedAt : meta.updatedAt) : null
  const error = status === 'failed' ? (meta.turn.status === 'failed' ? (meta.turn.errorCode ?? null) : null) : null
  const archivedAt = meta.state === 'archived' ? meta.updatedAt : null
  const thread = meta.nativeThread
  if (thread) {
    return { ...thread, title: meta.title || thread.title, status, updatedAt: meta.updatedAt, activeRunStartedAt, error, archivedAt }
  }
  return {
    id: meta.ref.sessionId,
    projectId: meta.ref.projectId ?? '',
    projectPath: meta.cwd ?? '',
    title: meta.title,
    status,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    lastRunId: '',
    runCount: 0,
    changeCount: 0,
    activeRunStartedAt,
    modelId: '',
    modelName: '',
    model: '',
    error,
    contextTokens: null,
    titleLocked: false,
    archivedAt,
  }
}

function toLocalMessage(message: AgentRuntimeMessage): LocalAgentMessage {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    at: message.at,
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    ...(message.files?.length ? { files: message.files } : {}),
    ...(message.contextNotes?.length ? { contextNotes: message.contextNotes } : {}),
    ...(message.tool ? { tool: message.tool } : {}),
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(message.stream ? { stream: message.stream } : {}),
    ...(message.pending ? { pending: true } : {}),
    ...(message.compressSummary ? { compressSummary: message.compressSummary } : {}),
    ...(message.interjection ? { interjection: true } : {}),
  }
}

/** 会话 turn 状态能确定的轮次状态：running / queued / waiting-approval 带 operationId。 */
function liveRunStatus(meta: AgentSessionMeta, runId: string, latest: boolean): LocalAgentRunStatus {
  const turn = meta.turn
  if (turn.status === 'running' && turn.operationId === runId) return 'running'
  if (turn.status === 'queued' && turn.operationId === runId) return 'queued'
  if (turn.status === 'waiting-approval' && turn.operationId === runId) return 'waiting-approval'
  // 终态事件不带 operationId：只能把最后一个实时轮次当成失败/取消的归属。
  if (latest && turn.status === 'failed') return 'failed'
  if (latest && turn.status === 'cancelled') return 'cancelled'
  return 'success'
}

function buildLiveSummary(meta: AgentSessionMeta, runId: string, messages: AgentRuntimeMessage[], latest: boolean): LocalAgentRunSummary {
  const status = liveRunStatus(meta, runId, latest)
  const turn = meta.turn
  const startedAt = (turn.status === 'running' && turn.operationId === runId ? turn.startedAt : undefined) ?? messages[0]?.at ?? meta.updatedAt
  const terminal = status === 'success' || status === 'failed' || status === 'cancelled'
  const userMessage = messages.find((message) => message.role === 'user')
  const thread = meta.nativeThread
  return {
    id: runId,
    threadId: meta.ref.sessionId,
    projectId: meta.ref.projectId ?? '',
    projectPath: meta.cwd ?? thread?.projectPath ?? '',
    title: (userMessage?.content ?? '').trim() || meta.title,
    status,
    modelId: thread?.modelId ?? '',
    modelName: thread?.modelName ?? '',
    model: thread?.model ?? '',
    step: 0,
    startedAt,
    endedAt: terminal ? (messages.at(-1)?.at ?? meta.updatedAt) : null,
    error: status === 'failed' ? (meta.turn.status === 'failed' ? (meta.turn.errorCode ?? null) : null) : null,
    changeCount: 0,
    commandCount: 0,
  }
}

/**
 * 快照 → 旧工作台轮次。
 *
 * - extras 里的轮次是权威摘要（改动 / 日志 / 用量）；
 * - extras 覆盖不到的消息（运行中的当前轮、打开会话后新到的消息）按 runId 补投影；
 * - 没有任何可展示内容（ACP / transcript，或尚未产生消息）返回 null。
 */
export function nativeTurnsOf(snapshot: AgentThreadSnapshot | null | undefined): LocalAgentRunDetail[] | null {
  if (!snapshot) return null
  const runs = snapshot.extras?.runs ?? []
  const byId = new Map(snapshot.messages.map((message) => [message.id, message]))
  const messagesByRun = new Map<string, AgentRuntimeMessage[]>()
  for (const message of snapshot.messages) {
    if (!message.runId) continue
    const bucket = messagesByRun.get(message.runId) ?? []
    bucket.push(message)
    messagesByRun.set(message.runId, bucket)
  }

  const turns: LocalAgentRunDetail[] = runs.map((run) => {
    const live = messagesByRun.get(run.summary.id) ?? []
    const stored = run.messageIds.map((id) => byId.get(id)).filter((message): message is AgentRuntimeMessage => Boolean(message))
    // extras 里的 messageIds 是上次读盘时的快照：追加之后才到的消息（会话打开时本轮还在跑）。
    const seen = new Set(stored.map((message) => message.id))
    const appended = live.filter((message) => !seen.has(message.id))
    return { summary: run.summary, changes: run.changes, journal: run.journal, messages: [...stored, ...appended].map(toLocalMessage) }
  })

  const known = new Set(runs.map((run) => run.summary.id))
  const liveOnly = [...messagesByRun.entries()].filter(([runId]) => !known.has(runId))
  liveOnly.sort((left, right) => (left[1][0]?.at ?? 0) - (right[1][0]?.at ?? 0))
  liveOnly.forEach(([runId, messages], index) => {
    const latest = index === liveOnly.length - 1
    turns.push({ summary: buildLiveSummary(snapshot.session, runId, messages, latest), changes: [], journal: [], messages: messages.map(toLocalMessage) })
  })

  if (turns.length === 0) return null
  return turns.sort((left, right) => left.summary.startedAt - right.summary.startedAt)
}
