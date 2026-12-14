/**
 * 手机端统一会话正文缓存（回归兜底）。
 *
 * 新会话页只从桌面拉 subscribe/history/load，本地库不再天然有正文；
 * 这里把 native 会话快照写回本地（沿用旧版 threads/runs/messages 三张表），
 * 远端超时或离线时至少能展示上次看过的内容。
 */

import { type AgentRuntimeMessage, type AgentSessionMeta, type AgentSessionRef, type AgentThreadSnapshot, conservativeCapabilities } from 'workbench-agent-runtime'
import type { AgentUiToolStatus } from 'workbench-agent-ui'
import type { CachedMessage, CachedRun, CachedThread, LocalStore } from '../services/local-store/types'

const TOOL_STATUSES = new Set<AgentUiToolStatus>(['running', 'success', 'failed', 'rejected', 'waiting-approval', 'interrupted'])
const ROLES = new Set<AgentRuntimeMessage['role']>(['user', 'assistant', 'tool', 'system'])

function cachedTool(message: CachedMessage): AgentRuntimeMessage['tool'] | undefined {
  if (!message.toolJson) return undefined
  try {
    const raw = JSON.parse(message.toolJson) as Record<string, unknown>
    if (typeof raw.name !== 'string' || !raw.name) return undefined
    const status = typeof raw.status === 'string' && TOOL_STATUSES.has(raw.status as AgentUiToolStatus) ? (raw.status as AgentUiToolStatus) : 'success'
    return {
      callId: typeof raw.callId === 'string' ? raw.callId : `${message.id}:tool`,
      name: raw.name,
      source: raw.source === 'app' || raw.source === 'external' ? raw.source : 'builtin',
      status,
      ...(typeof raw.summary === 'string' ? { summary: raw.summary } : {}),
      ...(typeof raw.detail === 'string' ? { detail: raw.detail } : {}),
      ...(typeof raw.target === 'string' ? { target: raw.target } : {}),
      ...(typeof raw.durationMs === 'number' ? { durationMs: raw.durationMs } : {}),
      ...(typeof raw.errorCode === 'string' ? { errorCode: raw.errorCode } : {}),
    }
  } catch {
    return undefined
  }
}

function cachedMessageToRuntime(message: CachedMessage): AgentRuntimeMessage {
  const tool = cachedTool(message)
  const role = ROLES.has(message.role as AgentRuntimeMessage['role']) ? (message.role as AgentRuntimeMessage['role']) : 'assistant'
  return {
    id: message.id,
    role,
    content: message.content,
    at: message.createdAt,
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(tool ? { tool } : {}),
    source: 'native',
    ...(message.runId ? { runId: message.runId } : {}),
  }
}

function cachedMeta(ref: AgentSessionRef, thread: CachedThread | undefined): AgentSessionMeta {
  const now = thread?.updatedAt ?? Date.now()
  return {
    ref,
    title: thread?.title || ref.sessionId,
    state: thread?.archivedAt ? 'archived' : 'active',
    connection: 'disconnected',
    auth: 'unknown',
    turn: { status: 'idle' },
    capabilities: conservativeCapabilities('native'),
    ...(thread?.projectPath ? { cwd: thread.projectPath } : {}),
    createdAt: now,
    updatedAt: now,
    children: [],
  }
}

/** 把远端快照写回本地库；只处理 native（ACP/CLI 的 sessionId 与本地线程表不一一对应）。 */
export async function cacheRuntimeSnapshot(store: LocalStore, snapshot: AgentThreadSnapshot): Promise<void> {
  const session = snapshot.session
  const projectId = session.ref.projectId
  if (!projectId || session.capabilities.protocol !== 'native') return
  const projectPath = session.nativeThread?.projectPath ?? session.cwd
  const thread: CachedThread = {
    projectId,
    threadId: session.ref.sessionId,
    title: session.title,
    status: session.turn.status,
    archivedAt: session.state === 'archived' ? session.updatedAt : null,
    updatedAt: session.updatedAt,
    ...(projectPath ? { projectPath } : {}),
  }
  await store.upsertThreads([thread])
  const runs: CachedRun[] = (snapshot.extras?.runs ?? []).map(({ summary }) => ({
    runId: summary.id,
    projectId: summary.projectId || projectId,
    threadId: summary.threadId ?? session.ref.sessionId,
    status: summary.status,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
    error: summary.error,
    modelName: summary.modelName,
    changeCount: summary.changeCount,
    updatedAt: summary.endedAt ?? summary.startedAt,
  }))
  if (runs.length > 0) await store.upsertRuns(runs)
  const messages: CachedMessage[] = snapshot.messages.map((message) => ({
    id: message.id,
    runId: message.runId ?? '',
    threadId: session.ref.sessionId,
    projectId,
    role: message.role,
    content: message.content,
    reasoning: message.reasoning ?? null,
    toolJson: message.tool ? JSON.stringify(message.tool) : null,
    createdAt: message.at,
    updatedAt: message.at,
  }))
  if (messages.length > 0) await store.upsertMessages(messages)
}

/** 读本地缓存拼回一份只读快照；没有正文时返回 null。 */
export async function loadCachedRuntimeSnapshot(store: LocalStore, ref: AgentSessionRef, meta?: AgentSessionMeta | null): Promise<AgentThreadSnapshot | null> {
  const messages = await store.listMessages(ref.sessionId).catch(() => [])
  if (messages.length === 0) return null
  const threads = await store.listThreads().catch(() => [])
  const thread = threads.find((item) => item.threadId === ref.sessionId)
  const base = meta ?? cachedMeta(ref, thread)
  const latestAt = messages.reduce((latest, message) => Math.max(latest, message.createdAt), base.updatedAt)
  const session: AgentSessionMeta = { ...base, title: base.title || thread?.title || ref.sessionId, updatedAt: Math.max(latestAt, thread?.updatedAt ?? 0) }
  return {
    session,
    authority: 'local',
    replay: 'idle',
    messages: messages.map(cachedMessageToRuntime),
    children: [],
    pendingPermissions: [],
    pendingElicitations: [],
    queue: [],
  }
}
