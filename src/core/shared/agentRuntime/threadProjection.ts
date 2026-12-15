/**
 * 事件 → Thread 快照的幂等归约（docs/reference/agent-runtime-architecture.md §4.5 / §13.3）。
 *
 * 放在 shared：主进程（事件落盘后归约）与 renderer（实时事件归约到 UI 状态）共用同一份实现，
 * 不允许两端各写一套，避免快照与界面语义漂移。
 *
 * - 同一事件重放多次结果一致；messageId / blockId / toolCallId / requestId 相同按 upsert；
 * - 只做投影，不读 UI store，不执行网络或文件操作；
 * - 事件去重由 Event Store 负责，这里处理「同一 id 的更新」与块级增量。
 */
import { applyContentBlockOp, projectMessageReasoning, projectMessageText, upsertContentBlocks } from './contentBlocks'
import { sessionRefKey, sessionRefsEqual } from './sessionKeys'
import type { AgentContentBlock, AgentElicitationRequest, AgentPermissionRequest, AgentRuntimeEvent, AgentRuntimeMessage, AgentRuntimeToolInfo, AgentSessionEventEnvelope, AgentSessionMeta, AgentSubagentLink, AgentThreadSnapshot } from './types'

export function createEmptyThread(session: AgentSessionMeta): AgentThreadSnapshot {
  return {
    session,
    authority: 'agent',
    replay: 'idle',
    messages: [],
    children: [],
    pendingPermissions: [],
    pendingElicitations: [],
    queue: [],
  }
}

function withoutUndefined<T extends object>(value: T): Partial<T> {
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) result[key] = item
  }
  return result as Partial<T>
}

function mergeMessage(existing: AgentRuntimeMessage, incoming: AgentRuntimeMessage): AgentRuntimeMessage {
  const merged: AgentRuntimeMessage = { ...existing, ...withoutUndefined(incoming) }
  if (incoming.blocks?.length) {
    const blocks = upsertContentBlocks(existing.blocks ?? [], incoming.blocks)
    merged.blocks = blocks
    const text = projectMessageText(blocks)
    if (text) merged.content = text
    const reasoning = projectMessageReasoning(blocks)
    if (reasoning) merged.reasoning = reasoning
  } else if (incoming.role === 'user' && existing.content && incoming.content && incoming.id === existing.id) {
    // v1 legacy 用户消息按分块回放：同一 MessageIdentity 追加，不覆盖前文
    merged.content = existing.content + incoming.content
  }
  return merged
}

function upsertMessage(messages: AgentRuntimeMessage[], incoming: AgentRuntimeMessage): AgentRuntimeMessage[] {
  const index = messages.findIndex((message) => message.id === incoming.id)
  if (index < 0) return [...messages, incoming]
  const next = messages.slice()
  next[index] = mergeMessage(next[index], incoming)
  return next
}

function ensureMessage(messages: AgentRuntimeMessage[], messageId: string, at: number): AgentRuntimeMessage[] {
  if (messages.some((message) => message.id === messageId)) return messages
  const role = messageId.startsWith('tool:') ? 'tool' : messageId.startsWith('system:') ? 'system' : 'assistant'
  return [...messages, { id: messageId, role, content: '', at }]
}

function applyMessageBlock(state: AgentThreadSnapshot, messageId: string, op: 'append' | 'update' | 'replace', block: AgentContentBlock): AgentRuntimeMessage[] {
  const messages = ensureMessage(state.messages, messageId, Date.now())
  const index = messages.findIndex((message) => message.id === messageId)
  const existing = messages[index]
  const blocks = applyContentBlockOp(existing.blocks ?? [], op, block)
  const text = projectMessageText(blocks)
  const reasoning = projectMessageReasoning(blocks)
  const streaming = blocks.some((item) => item.status === 'streaming')
  const next = messages.slice()
  next[index] = {
    ...existing,
    blocks,
    content: text || existing.content,
    reasoning: reasoning || existing.reasoning,
    pending: streaming,
  }
  return next
}

function mergeTool(existing: AgentRuntimeToolInfo | undefined, incoming: AgentRuntimeToolInfo): AgentRuntimeToolInfo {
  if (!existing) return incoming
  const merged = { ...existing, ...withoutUndefined(incoming) }
  // ACP tool_call_update 常省略 title/kind，映射层会用 'tool' 兜底；不能让它盖掉初始 tool_call 的真实名称。
  if (incoming.name === 'tool' && existing.name && existing.name !== 'tool') merged.name = existing.name
  return merged as AgentRuntimeToolInfo
}

function upsertTool(messages: AgentRuntimeMessage[], tool: AgentRuntimeToolInfo, at: number): AgentRuntimeMessage[] {
  const messageId = `tool:${tool.callId}`
  const index = messages.findIndex((message) => message.id === messageId)
  if (index < 0) {
    return [...messages, { id: messageId, role: 'tool', content: tool.summary ?? tool.name, at, tool, pending: tool.status === 'running' || tool.status === 'waiting-approval' }]
  }
  const next = messages.slice()
  const existing = next[index]
  const merged = mergeTool(existing.tool, tool)
  next[index] = { ...existing, tool: merged, content: merged.summary ?? merged.name, pending: merged.status === 'running' || merged.status === 'waiting-approval' }
  return next
}

function upsertPermission(requests: AgentPermissionRequest[], request: AgentPermissionRequest): AgentPermissionRequest[] {
  const index = requests.findIndex((item) => item.requestId === request.requestId)
  if (index < 0) return [...requests, request]
  const next = requests.slice()
  next[index] = request
  return next
}

function upsertElicitation(requests: AgentElicitationRequest[], request: AgentElicitationRequest): AgentElicitationRequest[] {
  const index = requests.findIndex((item) => item.requestId === request.requestId)
  if (index < 0) return [...requests, request]
  const next = requests.slice()
  next[index] = request
  return next
}

function upsertLink(links: AgentSubagentLink[], link: AgentSubagentLink): AgentSubagentLink[] {
  const key = sessionRefKey(link.session)
  const index = links.findIndex((item) => sessionRefKey(item.session) === key)
  if (index < 0) return [...links, link]
  const next = links.slice()
  next[index] = link
  return next
}

function applyEvent(state: AgentThreadSnapshot, event: AgentRuntimeEvent): AgentThreadSnapshot {
  switch (event.type) {
    case 'session-updated': {
      // 用户手动命名的标题是权威：回放中排在后面的 Agent 自动标题事件不能覆盖它。
      if (state.session.titleLocked && !event.session.titleLocked) {
        return { ...state, session: { ...event.session, title: state.session.title, titleLocked: true } }
      }
      return { ...state, session: event.session }
    }
    case 'turn-updated':
      return { ...state, session: { ...state.session, turn: event.turn } }
    case 'connection-updated':
      return { ...state, session: { ...state.session, connection: event.connection, auth: event.auth } }
    case 'message':
      return { ...state, messages: upsertMessage(state.messages, event.message) }
    case 'message-block':
      return { ...state, messages: applyMessageBlock(state, event.messageId, event.op, event.block) }
    case 'tool-updated':
      return { ...state, messages: upsertTool(state.messages, event.tool, Date.now()) }
    case 'plan-updated':
      return { ...state, plan: event.plan }
    case 'permission-requested':
      return { ...state, pendingPermissions: upsertPermission(state.pendingPermissions, event.request) }
    case 'permission-resolved':
      return { ...state, pendingPermissions: state.pendingPermissions.filter((request) => request.requestId !== event.requestId) }
    case 'elicitation-requested':
      return { ...state, pendingElicitations: upsertElicitation(state.pendingElicitations ?? [], event.request) }
    case 'elicitation-resolved':
      return { ...state, pendingElicitations: (state.pendingElicitations ?? []).filter((request) => request.requestId !== event.requestId) }
    case 'subagent-updated': {
      const children = upsertLink(state.children, event.link)
      const parentChildren = state.session.children.some((ref) => sessionRefsEqual(ref, event.link.session)) ? state.session.children : [...state.session.children, event.link.session]
      return { ...state, children, session: { ...state.session, children: parentChildren } }
    }
    case 'queue':
      return { ...state, queue: event.queue }
    case 'mode':
      return { ...state, session: { ...state.session, mode: event.mode, capabilities: { ...state.session.capabilities, interactions: { ...state.session.capabilities.interactions, modes: true } } } }
    case 'config':
      return { ...state, session: { ...state.session, configOptions: event.options, capabilities: { ...state.session.capabilities, interactions: { ...state.session.capabilities.interactions, configOptions: true } } } }
    case 'usage':
      return { ...state, usage: event.usage }
    case 'extras-updated':
      return { ...state, extras: event.extras }
    case 'error': {
      const messageId = `system:error:${event.errorCode}:${event.operationId ?? ''}`
      if (state.messages.some((message) => message.id === messageId)) return state
      // 有完整原文就展示原文（如 ACP 返回的 429 限流说明），否则退回 errorCode。
      return { ...state, messages: [...state.messages, { id: messageId, role: 'system', content: event.text || event.errorCode, at: Date.now() }] }
    }
    default:
      return state
  }
}

/** 幂等归约：事件必须属于该会话；重复事件的结果与只应用一次一致。 */
export function reduceThread(state: AgentThreadSnapshot, envelope: AgentSessionEventEnvelope): AgentThreadSnapshot {
  if (!sessionRefsEqual(envelope.sessionRef, state.session.ref)) return state
  return applyEvent(state, envelope.event)
}

/** 批量回放事件（快照重建）。 */
export function replayThread(state: AgentThreadSnapshot, envelopes: readonly AgentSessionEventEnvelope[]): AgentThreadSnapshot {
  let next = state
  for (const envelope of envelopes) next = reduceThread(next, envelope)
  return next
}
