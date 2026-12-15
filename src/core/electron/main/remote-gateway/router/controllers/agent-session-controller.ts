/**
 * 统一会话路由（docs/reference/agent-runtime-architecture.md §13.7）。
 *
 * 所有方法都只认 `AgentSessionRef`，实际能力由 AgentRuntimeService 提供；
 * 响应按单帧预算裁剪（字符串截断 + 历史/快照分页），超限时由订阅端改用 resync。
 */
import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import type { AgentStoredEvent } from '../../../../../shared/agentRuntime/eventEnvelope'
import type { AgentRuntimeHistoryResult, AgentRuntimeListQuery } from '../../../../../shared/agentRuntime/runtimeApi'
import type { AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../../../../shared/agentRuntime/types'
import type { RemoteConnection } from '../../gateway/connection'
import type { RemoteRouterDeps } from '../context'

/** 单帧预算：MAX_FRAME_BYTES 为 64KB，留出信封与 JSON 转义余量。 */
const WIRE_BUDGET = 40 * 1024
const LONG_STRING_LIMIT = 8 * 1024
const DEFAULT_HISTORY_LIMIT = 100
/** 会话列表单帧预算：列表还要带 nextCursor 与信封，单独留一份略宽的额度。 */
const LIST_WIRE_BUDGET = 48 * 1024

type RuntimeSessionRefInput = { agentId: string; connectionId: string; projectId?: string | null; sessionId: string }

function toRef(input: RuntimeSessionRefInput): AgentSessionRef {
  return { agentId: input.agentId, connectionId: input.connectionId, projectId: input.projectId ?? null, sessionId: input.sessionId }
}

/** 深拷贝并截断超长字符串：保证单帧不因单个大字段（diff/工具输出）永久发不出去。 */
function shrinkValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > LONG_STRING_LIMIT ? `${value.slice(0, LONG_STRING_LIMIT)}…[truncated]` : value
  if (Array.isArray(value)) return depth > 8 ? value.slice(0, 200) : value.map((item) => shrinkValue(item, depth + 1))
  if (value && typeof value === 'object') {
    if (depth > 8) return value
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = shrinkValue(item, depth + 1)
    return out
  }
  return value
}

function wireEvent(event: AgentStoredEvent): AgentStoredEvent {
  if (JSON.stringify(event).length <= LONG_STRING_LIMIT * 2) return event
  return { ...event, payload: shrinkValue(event.payload) }
}

/** 可选 Agent 清单：手机新建会话时选择目标（native / ACP / transcript）。 */
export async function listRuntimeAgents(deps: RemoteRouterDeps) {
  const agents = await deps.agentRuntime.listAgents(false)
  return { agents }
}

export async function createRuntimeSession(deps: RemoteRouterDeps, params: { agentId: string; projectId: string; title?: string; cwd?: string; modelId?: string }) {
  const snapshot = await deps.agentRuntime.createSession({
    agentId: params.agentId,
    projectId: params.projectId,
    title: params.title,
    cwd: params.cwd,
    modelId: params.modelId,
  })
  return { session: fitSessionMeta(snapshot.session) }
}

/**
 * 列表投影：ACP 会把可选模型 / 模式 / 配置选项（含原始 raw）挂在 meta 上，
 * 单个会话就可能撑爆 64KB 帧；手机列表只消费标题、状态与能力，
 * 模型与配置在打开会话时由快照补全。
 */
function listWireMeta(meta: AgentSessionMeta): AgentSessionMeta {
  const { availableModels, availableModes, configOptions, children, ...rest } = meta
  void availableModels
  void availableModes
  void configOptions
  void children
  return { ...rest, children: [] }
}

function cursorOffset(cursor: string | undefined): number {
  const offset = Number.parseInt(cursor ?? '0', 10)
  return Number.isFinite(offset) && offset >= 0 ? offset : 0
}

/** 订阅 / 新建回包只带一个 meta：放得下就保留模型与配置，放不下再退回列表投影。 */
function fitSessionMeta(meta: AgentSessionMeta): AgentSessionMeta {
  const wire = shrinkValue(meta) as AgentSessionMeta
  return JSON.stringify(wire).length <= LIST_WIRE_BUDGET ? wire : listWireMeta(wire)
}

export async function listRuntimeSessions(deps: RemoteRouterDeps, params: { agentId?: string; projectId?: string | null; state?: Array<'active' | 'archived' | 'closed'>; cursor?: string; limit?: number; includeRemote?: boolean }) {
  const limit = Math.min(params.limit ?? 50, 100)
  if (params.includeRemote && params.agentId) {
    // ACP Agent 侧历史（Qoder 可能数百条）只在显式请求时拉取；失败不阻塞本地列表。
    await deps.agentRuntime.listRemoteSessions(params.agentId, params.projectId ?? null).catch((error) => {
      deps.log?.('warn', `agent.sessions.list remote history failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  const query: AgentRuntimeListQuery = {
    agentId: params.agentId,
    // 手机端只同步内置工作台会话：CLI 转录动辄上千条，会把分页请求压成突发帧，且本来也不可操作。
    ...(params.agentId ? {} : { excludeProtocols: ['transcript'] }),
    projectId: params.projectId,
    state: params.state,
    cursor: params.cursor,
    limit,
  }
  const result = await deps.agentRuntime.listSessions(query)
  const offset = cursorOffset(params.cursor)
  const items: AgentSessionMeta[] = []
  let bytes = 0
  for (const meta of result.items) {
    const wire = shrinkValue(listWireMeta(meta)) as AgentSessionMeta
    const size = JSON.stringify(wire).length
    // 至少放出第一条：单条投影后仍超预算时也要让手机看到会话，而不是整页空转。
    if (items.length > 0 && bytes + size > LIST_WIRE_BUDGET) break
    items.push(wire)
    bytes += size
  }
  // 按实际返回条数前移游标：否则手机按原 nextCursor 翻页会跳过被裁掉的会话。
  const nextCursor = items.length < result.items.length ? String(offset + items.length) : result.nextCursor
  return { items, nextCursor }
}

export async function getRuntimeSessionHistory(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; afterSeq?: number; limit?: number }) {
  const ref = toRef(params.session)
  const result: AgentRuntimeHistoryResult = await deps.agentRuntime.getHistory(ref, params.afterSeq ?? 0)
  const limit = Math.min(params.limit ?? DEFAULT_HISTORY_LIMIT, 200)
  const events: AgentStoredEvent[] = []
  let bytes = 0
  let truncated = false
  for (const event of result.events) {
    const wire = wireEvent(event)
    const size = JSON.stringify(wire).length
    if (events.length >= limit || (events.length > 0 && bytes + size > WIRE_BUDGET)) {
      truncated = true
      break
    }
    events.push(wire)
    bytes += size
  }
  return {
    events,
    snapshotSeq: result.snapshotSeq,
    truncatedTail: result.truncatedTail || truncated,
    lastSeq: events[events.length - 1]?.seq ?? params.afterSeq ?? 0,
  }
}

export async function loadRuntimeSession(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput }) {
  const ref = toRef(params.session)
  const snapshot = await deps.agentRuntime.getSnapshot(ref)
  if (!snapshot) throw new RemoteProtocolError('NOT_FOUND', 'Session was not found.')
  return shrinkSnapshot(snapshot)
}

/** 快照可能包含整个历史：超预算时截断文本，仍超则只保留尾部消息并标记 truncated。 */
function shrinkSnapshot(snapshot: AgentThreadSnapshot): { snapshot: AgentThreadSnapshot; truncated: boolean } {
  let current = shrinkValue(snapshot) as AgentThreadSnapshot
  if (JSON.stringify(current).length <= WIRE_BUDGET) return { snapshot: current, truncated: false }
  let truncated = true
  while (JSON.stringify(current).length > WIRE_BUDGET && current.messages.length > 10) {
    current = { ...current, messages: current.messages.slice(Math.ceil(current.messages.length / 4)) }
  }
  return { snapshot: current, truncated }
}

export async function subscribeRuntimeSession(deps: RemoteRouterDeps, connection: RemoteConnection, params: { session: RuntimeSessionRefInput; afterSeq?: number }) {
  const ref = toRef(params.session)
  const snapshot = await deps.agentRuntime.getSnapshot(ref)
  if (!snapshot) throw new RemoteProtocolError('NOT_FOUND', 'Session was not found.')
  const history = await deps.agentRuntime.getHistory(ref, 0)
  const latestSeq = history.events[history.events.length - 1]?.seq ?? 0
  try {
    const result = deps.runtimeSubscriptions.subscribe(connection, ref, params.afterSeq ?? 0)
    return { session: fitSessionMeta(snapshot.session), lastSeq: Math.max(result.lastSeq, latestSeq) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'SUBSCRIPTION_LIMIT') throw new RemoteProtocolError('RATE_LIMITED', 'Too many session subscriptions.')
    throw error
  }
}

export function unsubscribeRuntimeSession(deps: RemoteRouterDeps, connection: RemoteConnection, params: { session?: RuntimeSessionRefInput; all?: boolean }) {
  if (params.all || !params.session) deps.runtimeSubscriptions.unsubscribe(connection)
  else deps.runtimeSubscriptions.unsubscribe(connection, toRef(params.session))
  return { ok: true }
}

export function ackRuntimeSession(deps: RemoteRouterDeps, connection: RemoteConnection, params: { session: RuntimeSessionRefInput; seq: number }) {
  const ref = toRef(params.session)
  deps.runtimeSubscriptions.ack(connection, ref, params.seq)
  return { acked: params.seq }
}

export async function sendRuntimePrompt(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; text: string; operationId: string; messageRef?: string }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  const result = await deps.agentRuntime.sendPrompt(ref, { text: params.text, operationId: params.operationId, messageRef: params.messageRef })
  return { mode: result.mode, operationId: result.operationId, duplicate: result.duplicate === true }
}

export async function cancelRuntimeSession(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.cancel(ref)
  return { ok: true }
}

export async function setRuntimeMode(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; modeId: string }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.setMode(ref, params.modeId)
  return { ok: true }
}

export async function setRuntimeModel(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; modelId: string }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.setModel(ref, params.modelId)
  return { ok: true }
}

export async function setRuntimeConfig(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; optionId: string; value: unknown }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.setConfigOption(ref, params.optionId, params.value)
  return { ok: true }
}

export async function archiveRuntimeSession(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; archived: boolean }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.archive(ref, params.archived)
  return { ok: true }
}

export async function renameRuntimeSession(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; title: string }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.rename(ref, params.title)
  return { ok: true }
}

export async function removeRuntimeQueued(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; operationId: string }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  return { removed: await deps.agentRuntime.removeQueued(ref, params.operationId) }
}

export async function resolveRuntimeDelivery(deps: RemoteRouterDeps, params: { session: RuntimeSessionRefInput; operationId: string }) {
  const ref = toRef(params.session)
  await assertLoadableSession(deps, ref)
  await deps.agentRuntime.resolveDeliveryUnknown(ref, params.operationId)
  return { ok: true }
}

/** 远端 ACP 会话可直接 load；本地未收录的引用交给 runtime 判断，失败统一 NOT_FOUND。 */
async function assertLoadableSession(deps: RemoteRouterDeps, ref: AgentSessionRef): Promise<void> {
  if (deps.agentRuntime.hasSession(ref)) return
  const snapshot = await deps.agentRuntime.getSnapshot(ref)
  if (!snapshot) throw new RemoteProtocolError('NOT_FOUND', 'Session was not found.')
}
