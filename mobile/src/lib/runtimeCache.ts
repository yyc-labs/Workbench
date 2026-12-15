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

// ── 会话目录 / 正文水位 / 正文快照：拉完就落本地，下次只补增量 ─────────────

const SESSIONS_INDEX_KEY = 'runtime-sessions-index'
const SESSION_MARKS_KEY = 'runtime-session-marks'
const SNAPSHOT_KEY_PREFIX = 'runtime-snapshot:'
const SNAPSHOT_INDEX_KEY = 'runtime-snapshot-index'

/** 目录只留最近这么多条：更早的会话需要时再向下翻页。 */
const SESSIONS_INDEX_LIMIT = 200
/** 每个会话的续传水位：保留最近活跃的这么多条，超出按 updatedAt 淘汰。 */
const SESSION_MARKS_LIMIT = 500
/** 正文快照只留最近常看的这么多份：单份已被网关裁到 ~40KB。 */
const SNAPSHOT_LIMIT = 12
/** 本地快照体积上限：重放出来的完整正文可能很大，超过就只依赖 native 消息表。 */
const SNAPSHOT_MAX_CHARS = 512 * 1024

/** 会话目录快照：`streamId` 用于判断是否还能接着本地目录增量续用。 */
export type RuntimeSessionsIndex = {
  streamId: string
  syncedAt: number
  includeRemote: boolean
  nextCursor: string | null
  sessions: AgentSessionMeta[]
}

/** 会话事件水位：与本地正文快照同时写入，重启后据此只补 afterSeq 之后的事件。 */
export type RuntimeSessionMark = {
  lastSeq: number
  updatedAt: number
}

/** 正文快照 + 水位：ACP / native 都适用，避免重开时整段历史重放。 */
export type CachedSessionSnapshot = {
  lastSeq: number
  savedAt: number
  snapshot: AgentThreadSnapshot
}

function parseCacheJson<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function isPlausibleSessionMeta(value: unknown): value is AgentSessionMeta {
  if (!value || typeof value !== 'object') return false
  const meta = value as Partial<AgentSessionMeta>
  return Boolean(meta.ref && typeof meta.ref.agentId === 'string' && typeof meta.ref.sessionId === 'string' && typeof meta.updatedAt === 'number' && meta.capabilities)
}

export async function loadRuntimeSessionsIndex(store: LocalStore): Promise<RuntimeSessionsIndex | null> {
  const parsed = parseCacheJson<Partial<RuntimeSessionsIndex>>(await store.getMeta(SESSIONS_INDEX_KEY))
  if (!parsed || typeof parsed.streamId !== 'string') return null
  const sessions = Array.isArray(parsed.sessions) ? parsed.sessions.filter(isPlausibleSessionMeta) : []
  return {
    streamId: parsed.streamId,
    syncedAt: Number(parsed.syncedAt ?? 0),
    includeRemote: parsed.includeRemote === true,
    nextCursor: typeof parsed.nextCursor === 'string' ? parsed.nextCursor : null,
    sessions,
  }
}

export async function saveRuntimeSessionsIndex(store: LocalStore, index: RuntimeSessionsIndex): Promise<void> {
  const sessions = [...index.sessions].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, SESSIONS_INDEX_LIMIT)
  await store.setMeta(SESSIONS_INDEX_KEY, JSON.stringify({ ...index, sessions }))
}

export async function loadRuntimeSessionMarks(store: LocalStore): Promise<Map<string, RuntimeSessionMark>> {
  const parsed = parseCacheJson<Record<string, RuntimeSessionMark>>(await store.getMeta(SESSION_MARKS_KEY))
  const marks = new Map<string, RuntimeSessionMark>()
  if (!parsed || typeof parsed !== 'object') return marks
  for (const [key, value] of Object.entries(parsed)) {
    if (!key || typeof value?.lastSeq !== 'number' || value.lastSeq <= 0) continue
    marks.set(key, { lastSeq: value.lastSeq, updatedAt: Number(value.updatedAt ?? 0) })
  }
  return marks
}

export async function saveRuntimeSessionMarks(store: LocalStore, marks: Map<string, RuntimeSessionMark>): Promise<void> {
  const entries = [...marks.entries()].sort((left, right) => right[1].updatedAt - left[1].updatedAt).slice(0, SESSION_MARKS_LIMIT)
  await store.setMeta(SESSION_MARKS_KEY, JSON.stringify(Object.fromEntries(entries)))
}

export async function loadCachedSessionSnapshot(store: LocalStore, key: string): Promise<CachedSessionSnapshot | null> {
  const parsed = parseCacheJson<Partial<CachedSessionSnapshot>>(await store.getMeta(`${SNAPSHOT_KEY_PREFIX}${key}`))
  if (!parsed?.snapshot?.session || typeof parsed.lastSeq !== 'number') return null
  return { lastSeq: parsed.lastSeq, savedAt: Number(parsed.savedAt ?? 0), snapshot: parsed.snapshot }
}

export async function saveCachedSessionSnapshot(store: LocalStore, key: string, entry: CachedSessionSnapshot): Promise<void> {
  const text = JSON.stringify(entry)
  if (text.length > SNAPSHOT_MAX_CHARS) return
  await store.setMeta(`${SNAPSHOT_KEY_PREFIX}${key}`, text)
  const index = parseCacheJson<Record<string, number>>(await store.getMeta(SNAPSHOT_INDEX_KEY)) ?? {}
  index[key] = entry.savedAt
  const ordered = Object.entries(index).sort((left, right) => right[1] - left[1])
  for (const [staleKey] of ordered.slice(SNAPSHOT_LIMIT)) {
    delete index[staleKey]
    await store.deleteMeta(`${SNAPSHOT_KEY_PREFIX}${staleKey}`).catch(() => undefined)
  }
  await store.setMeta(SNAPSHOT_INDEX_KEY, JSON.stringify(Object.fromEntries(ordered.slice(0, SNAPSHOT_LIMIT))))
}

/** 清空会话目录 / 水位 / 正文快照：换电脑或清缓存时调用，项目和最近文件不受影响。 */
export async function clearRuntimeCache(store: LocalStore): Promise<void> {
  const index = parseCacheJson<Record<string, number>>(await store.getMeta(SNAPSHOT_INDEX_KEY)) ?? {}
  for (const key of Object.keys(index)) await store.deleteMeta(`${SNAPSHOT_KEY_PREFIX}${key}`).catch(() => undefined)
  await store.deleteMeta(SNAPSHOT_INDEX_KEY).catch(() => undefined)
  await store.deleteMeta(SESSIONS_INDEX_KEY).catch(() => undefined)
  await store.deleteMeta(SESSION_MARKS_KEY).catch(() => undefined)
}
