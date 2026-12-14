/**
 * ACP sessionUpdate → AgentRuntimeEvent 的纯映射（docs/reference/agent-runtime-architecture.md §6.1）。
 *
 * 原则：
 * - 映射层允许字段缺省，不能因为一个字段缺失丢整条消息；
 * - 未知 sessionUpdate / 未知内容类型不丢弃，落成 unknown 块并保留原始数据；
 * - 不在这里做流式合并与消息分配：调用方（投影层）提供 messageId 与块序位。
 */
import type {
  AgentConfigOption,
  AgentContentBlock,
  AgentElicitationField,
  AgentElicitationRequest,
  AgentPermissionOption,
  AgentPermissionOutcome,
  AgentPermissionRequest,
  AgentPlanItem,
  AgentPlanItemStatus,
  AgentRuntimeEvent,
  AgentRuntimeMessage,
  AgentRuntimeToolInfo,
  AgentSessionRef,
  AgentSubagentAssociation,
  AgentToolCallStatus,
  AgentToolLocation,
  AgentUsageSummary,
} from './types'
import { deriveContentBlockId } from './contentBlocks'
import { childSessionRef } from './sessionKeys'

export interface AcpSessionUpdateLike {
  sessionUpdate: string
  [key: string]: unknown
}

export interface AcpSessionUpdateContext {
  sessionRef: AgentSessionRef
  /** 内容类 update 的归属消息 id；缺失时映射层只能透传原始通知 */
  messageId?: string
  /** 当前文本/推理块的序位（流式期间保持不变） */
  blockIndex?: number
  now?: number
}

export interface AcpMappingResult {
  events: AgentRuntimeEvent[]
  /** 不能归一会话事件、但需要上层保存的原始通知（replay_complete / 命令 / 元信息） */
  passthrough: Array<{ kind: string; raw: unknown }>
  /** 内容块写完后建议使用的下一个序位（文本流式块不递增） */
  nextBlockIndex?: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function contentList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  return value === undefined || value === null ? [] : [value]
}

function textOfContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content
  const record = asRecord(content)
  if (!record) return undefined
  if (record.type === 'text' || record.type === undefined) return typeof record.text === 'string' ? record.text : undefined
  return undefined
}

function contentTypeOf(content: unknown): string | undefined {
  const record = asRecord(content)
  return asString(record?.type)
}

function passthrough(kind: string, raw: unknown): AcpMappingResult {
  return { events: [], passthrough: [{ kind, raw }] }
}

function textBlock(blockId: string, text: string, kind: 'text' | 'reasoning'): AgentContentBlock {
  return { blockId, kind, text, status: 'streaming' } as AgentContentBlock
}

function mapToolStatus(raw: string | undefined): AgentToolCallStatus | undefined {
  switch (raw) {
    case 'pending':
      return 'pending'
    case 'waiting-for-confirmation':
    case 'waiting_for_confirmation':
    case 'waitingForConfirmation':
      return 'waiting-for-confirmation'
    case 'in-progress':
    case 'in_progress':
    case 'inProgress':
      return 'in-progress'
    case 'paused':
      return 'paused'
    case 'completed':
      return 'completed'
    case 'failed':
      return 'failed'
    case 'rejected':
      return 'rejected'
    case 'canceled':
    case 'cancelled':
      return 'canceled'
    default:
      return undefined
  }
}

function displayToolStatus(status: AgentToolCallStatus | undefined): AgentRuntimeToolInfo['status'] {
  switch (status) {
    case 'waiting-for-confirmation':
      return 'waiting-approval'
    case 'completed':
      return 'success'
    case 'failed':
      return 'failed'
    case 'rejected':
      return 'rejected'
    case 'canceled':
      return 'interrupted'
    default:
      return 'running'
  }
}

function toolLocations(value: unknown): AgentToolLocation[] | undefined {
  if (!Array.isArray(value)) return undefined
  const locations: AgentToolLocation[] = []
  for (const item of value) {
    const record = asRecord(item)
    const path = asString(record?.path)
    if (!path) continue
    locations.push({ path, line: asNumber(record?.line) })
  }
  return locations.length ? locations : undefined
}

function mapToolCallUpdate(update: Record<string, unknown>): AgentRuntimeToolInfo | null {
  const toolCallId = asString(update.toolCallId)
  if (!toolCallId) return null
  const protocolStatus = mapToolStatus(asString(update.status))
  const title = asString(update.title)
  const kind = asString(update.kind)
  const locations = toolLocations(update.locations)
  const tool: AgentRuntimeToolInfo = {
    callId: toolCallId,
    name: title ?? kind ?? 'tool',
    source: 'external',
    status: displayToolStatus(protocolStatus),
    summary: title,
    target: locations?.[0]?.path,
    durationMs: asNumber(update.durationMs),
    protocolStatus,
    kind,
    rawInput: update.rawInput,
    rawOutput: update.rawOutput,
    locations,
  }
  return tool
}

function normalizePlanStatus(value: unknown): AgentPlanItemStatus {
  if (value === 'completed' || value === 'done') return 'completed'
  if (value === 'in-progress' || value === 'in_progress' || value === 'inProgress') return 'in-progress'
  return 'pending'
}

function mapPlanItems(value: unknown): AgentPlanItem[] {
  if (!Array.isArray(value)) return []
  const items: AgentPlanItem[] = []
  for (const entry of value) {
    const record = asRecord(entry)
    if (!record) continue
    const content = asString(record.content) ?? asString(record.title)
    if (!content) continue
    items.push({ content, status: normalizePlanStatus(record.status), priority: asNumber(record.priority) })
  }
  return items
}

function emptyUsage(): AgentUsageSummary {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 0 }
}

function mapUsage(update: Record<string, unknown>): AgentUsageSummary {
  const usage = emptyUsage()
  usage.inputTokens = asNumber(update.inputTokens) ?? 0
  usage.outputTokens = asNumber(update.outputTokens) ?? 0
  usage.cachedInputTokens = asNumber(update.cachedInputTokens) ?? 0
  usage.reasoningTokens = asNumber(update.reasoningTokens) ?? 0
  usage.cacheWriteInputTokens = asNumber(update.cacheWriteInputTokens) ?? 0
  usage.calls = asNumber(update.calls) ?? 1
  usage.contextUsed = asNumber(update.used) ?? usage.contextUsed
  usage.contextSize = asNumber(update.size) ?? usage.contextSize
  usage.costUsd = asNumber(update.costUsd) ?? usage.costUsd
  return usage
}

function mapConfigOption(value: unknown): AgentConfigOption | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record.id)
  if (!id) return null
  const type = record.type === 'boolean' ? 'boolean' : Array.isArray(record.options) ? 'select' : record.type === 'select' ? 'select' : 'unknown'
  const rawOptions = Array.isArray(record.options) ? record.options : []
  const options = rawOptions.flatMap((item) => {
    const option = asRecord(item)
    const optionValue = asString(option?.value)
    if (!optionValue) return []
    return [{ value: optionValue, name: asString(option?.name) ?? optionValue, description: asString(option?.description) }]
  })
  const rawValue = record.currentValue ?? record.value
  return {
    id,
    name: asString(record.name) ?? id,
    description: asString(record.description),
    type,
    currentValue: typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean' || rawValue === null ? rawValue : undefined,
    options: options.length ? options : undefined,
    raw: value,
  }
}

function mapSubagentAssociation(update: Record<string, unknown>): AgentSubagentAssociation {
  const capabilities = asRecord(update.capabilities)
  const additional = update.additionalDirectories
  return {
    title: asString(update.title),
    description: asString(update.description),
    canCancel: update.canCancel === true || capabilities?.canCancel === true,
    cwd: asString(update.cwd),
    additionalDirectories: Array.isArray(additional) ? additional.filter((item): item is string => typeof item === 'string') : undefined,
  }
}

function systemMessage(id: string, text: string, now: number, compressSummary?: string): AgentRuntimeMessage {
  return { id, role: 'system', content: text, at: now, compressSummary }
}

/** 把一条 ACP 会话通知归一成运行时事件。 */
export function mapAcpSessionUpdate(context: AcpSessionUpdateContext, update: AcpSessionUpdateLike): AcpMappingResult {
  const now = context.now ?? Date.now()
  const record = asRecord(update) ?? {}
  const kind = String(update.sessionUpdate ?? '')

  switch (kind) {
    case 'replay_complete':
      return passthrough('replay-complete', update)

    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const blockKind = kind === 'agent_message_chunk' ? 'text' : 'reasoning'
      if (!context.messageId) return passthrough('missing-message-id', update)
      const contents = contentList(record.content)
      if (!contents.length) return passthrough('empty-content', update)
      const index = Math.max(0, Math.floor(context.blockIndex ?? 0))
      const events: AgentRuntimeEvent[] = []
      let nextBlockIndex = index
      contents.forEach((content, offset) => {
        const text = textOfContent(content)
        if (text !== undefined) {
          const blockId = deriveContentBlockId({ messageId: context.messageId as string, index, kind: blockKind })
          events.push({ type: 'message-block', messageId: context.messageId as string, blockId, op: 'append', block: textBlock(blockId, text, blockKind) })
          return
        }
        const media = asRecord(content)
        const blockId = deriveContentBlockId({ messageId: context.messageId as string, index: index + offset, kind: media?.type === 'image' ? 'image' : 'unknown' })
        if (media?.type === 'image' || media?.type === 'resource') {
          events.push({
            type: 'message-block',
            messageId: context.messageId as string,
            blockId,
            op: 'replace',
            block: { blockId, kind: 'image', mimeType: asString(media.mimeType), uri: asString(media.uri), data: asString(media.data) },
          })
        } else {
          events.push({
            type: 'message-block',
            messageId: context.messageId as string,
            blockId,
            op: 'replace',
            block: { blockId, kind: 'unknown', contentType: contentTypeOf(content), raw: content },
          })
        }
        nextBlockIndex = index + offset + 1
      })
      return { events, passthrough: [], nextBlockIndex }
    }

    case 'user_message_chunk': {
      const contents = contentList(record.content)
      const text = contents
        .map(textOfContent)
        .filter((item): item is string => typeof item === 'string')
        .join('')
      const messageId = context.messageId ?? `user:${context.sessionRef.sessionId}:${Math.max(0, Math.floor(context.blockIndex ?? 0))}`
      const blocks: AgentContentBlock[] = []
      contents.forEach((content, offset) => {
        const media = asRecord(content)
        if (media?.type !== 'image' && media?.type !== 'resource') return
        const blockId = deriveContentBlockId({ messageId, index: offset, kind: 'image' })
        blocks.push({ blockId, kind: 'image', mimeType: asString(media.mimeType), uri: asString(media.uri), data: asString(media.data) })
      })
      return {
        events: [{ type: 'message', message: { id: messageId, role: 'user', content: text, at: now, ...(blocks.length ? { blocks } : {}) } }],
        passthrough: [],
      }
    }

    case 'session_message': {
      const text = contentList(record.content)
        .map(textOfContent)
        .filter((item): item is string => typeof item === 'string')
        .join('')
      if (!text) return passthrough('empty-session-message', update)
      const messageId = context.messageId ?? `system:${context.sessionRef.sessionId}:${Math.max(0, Math.floor(context.blockIndex ?? 0))}`
      return { events: [{ type: 'message', message: systemMessage(messageId, text, now) }], passthrough: [] }
    }

    case 'tool_call':
    case 'tool_call_update': {
      const tool = mapToolCallUpdate(record)
      return tool ? { events: [{ type: 'tool-updated', tool }], passthrough: [] } : passthrough('missing-tool-call-id', update)
    }

    case 'tool_call_content_chunk': {
      const toolCallId = asString(record.toolCallId)
      if (!toolCallId) return passthrough('missing-tool-call-id', update)
      const messageId = context.messageId ?? `tool:${toolCallId}`
      const index = Math.max(0, Math.floor(asNumber(record.contentIndex) ?? context.blockIndex ?? 0))
      const contents = contentList(record.content)
      if (!contents.length) return passthrough('empty-content', update)
      let nextBlockIndex = index
      const events: AgentRuntimeEvent[] = contents.map((content, offset) => {
        const media = asRecord(content)
        let block: AgentContentBlock
        if (media?.type === 'diff') {
          const blockId = deriveContentBlockId({ messageId, index: index + offset, kind: 'diff', protocolBlockId: `${toolCallId}:${index + offset}` })
          block = { blockId, kind: 'diff', path: asString(media.path) ?? '', oldText: asString(media.oldText), newText: asString(media.newText) }
        } else if (media?.type === 'terminal') {
          const blockId = deriveContentBlockId({ messageId, index: index + offset, kind: 'terminal', protocolBlockId: `${toolCallId}:${index + offset}` })
          block = { blockId, kind: 'terminal', terminalId: asString(media.terminalId) ?? toolCallId, output: asString(media.output) ?? '', exitCode: asNumber(media.exitCode) }
        } else {
          const text = textOfContent(content)
          if (text !== undefined) {
            const blockId = deriveContentBlockId({ messageId, index: index + offset, kind: 'text', protocolBlockId: `${toolCallId}:${index + offset}` })
            block = textBlock(blockId, text, 'text')
          } else {
            const blockId = deriveContentBlockId({ messageId, index: index + offset, kind: 'unknown', protocolBlockId: `${toolCallId}:${index + offset}` })
            block = { blockId, kind: 'unknown', contentType: contentTypeOf(content), raw: content }
          }
        }
        nextBlockIndex = index + offset + 1
        return { type: 'message-block', messageId, blockId: block.blockId, op: 'append', block }
      })
      return { events, passthrough: [], nextBlockIndex }
    }

    case 'plan':
    case 'plan_items': {
      const rawItems = record.entries ?? record.items
      return { events: [{ type: 'plan-updated', plan: { kind: 'items', items: mapPlanItems(rawItems), planId: asString(record.planId) } }], passthrough: [] }
    }

    case 'plan_markdown': {
      const markdown = asString(record.markdown)
      if (markdown === undefined) return passthrough('empty-plan-markdown', update)
      return { events: [{ type: 'plan-updated', plan: { kind: 'markdown', markdown, path: asString(record.path) } }], passthrough: [] }
    }

    case 'plan_removed':
      return { events: [{ type: 'plan-updated', plan: { kind: 'items', items: [], planId: asString(record.planId) } }], passthrough: [] }

    case 'usage':
    case 'usage_update':
      return { events: [{ type: 'usage', usage: mapUsage(record) }], passthrough: [] }

    case 'current_mode_update': {
      const mode = asString(record.currentModeId) ?? asString(record.mode)
      return mode ? { events: [{ type: 'mode', mode }], passthrough: [] } : passthrough('empty-mode', update)
    }

    case 'config_option_update': {
      const rawOptions = Array.isArray(record.configOptions) ? record.configOptions : undefined
      if (!rawOptions) return passthrough('config-option-update', update)
      const options = rawOptions.flatMap((item) => {
        const option = mapConfigOption(item)
        return option ? [option] : []
      })
      return { events: [{ type: 'config', options }], passthrough: [] }
    }

    case 'subagent_update': {
      const childSessionId = asString(record.sessionId) ?? asString(record.subagentSessionId) ?? asString(record.childSessionId)
      if (!childSessionId) return passthrough('missing-subagent-session-id', update)
      return {
        events: [{ type: 'subagent-updated', parent: context.sessionRef, link: { session: childSessionRef(context.sessionRef, childSessionId), association: mapSubagentAssociation(record) } }],
        passthrough: [],
      }
    }

    case 'notice':
    case 'compaction': {
      const text =
        asString(record.text) ??
        asString(record.summary) ??
        contentList(record.content)
          .map(textOfContent)
          .find((item): item is string => typeof item === 'string')
      if (!text) return passthrough(kind, update)
      const messageId = context.messageId ?? `${kind}:${context.sessionRef.sessionId}:${Math.max(0, Math.floor(context.blockIndex ?? 0))}`
      return { events: [{ type: 'message', message: systemMessage(messageId, text, now, kind === 'compaction' ? text : undefined) }], passthrough: [] }
    }

    case 'available_commands_update':
    case 'session_info_update':
    case 'cursor':
    case 'state':
      return passthrough(kind, update)

    default: {
      if (record.content !== undefined && context.messageId) {
        const index = Math.max(0, Math.floor(context.blockIndex ?? 0))
        const blockId = deriveContentBlockId({ messageId: context.messageId, index, kind: 'unknown' })
        return {
          events: [{ type: 'message-block', messageId: context.messageId, blockId, op: 'replace', block: { blockId, kind: 'unknown', contentType: kind || undefined, raw: update } }],
          passthrough: [],
          nextBlockIndex: index + 1,
        }
      }
      return passthrough(`unknown-session-update:${kind}`, update)
    }
  }
}

// ── 权限请求（session/request_permission，请求而非通知） ─────

export interface AcpPermissionRequestLike {
  sessionId?: string
  toolCall?: { toolCallId?: string; title?: string; kind?: string; status?: string }
  options?: Array<{ optionId?: string; name?: string; kind?: string }>
}

function mapPermissionKind(kind: string | undefined): AgentPermissionOutcome {
  switch (kind) {
    case 'allow_once':
    case 'allow-once':
      return 'allow-once'
    case 'allow_always':
    case 'allow-always':
      return 'allow-always'
    case 'reject_once':
    case 'reject-once':
      return 'reject-once'
    case 'reject_always':
    case 'reject-always':
      return 'reject-always'
    default:
      return 'action'
  }
}

function mapPermissionOptions(options: AcpPermissionRequestLike['options']): AgentPermissionOption[] {
  if (!options?.length) return []
  return options.flatMap((option) => {
    const optionId = option.optionId?.trim()
    if (!optionId) return []
    return [{ optionId, name: option.name ?? optionId, kind: mapPermissionKind(option.kind) }]
  })
}

export function mapAcpPermissionRequest(input: { requestId: string; sessionRef: AgentSessionRef; request: AcpPermissionRequestLike; now?: number }): AgentPermissionRequest {
  const { request } = input
  return {
    requestId: input.requestId,
    sessionRef: input.sessionRef,
    toolCallId: request.toolCall?.toolCallId,
    title: request.toolCall?.title ?? request.toolCall?.kind ?? 'Permission requested',
    toolKind: request.toolCall?.kind,
    options: mapPermissionOptions(request.options),
    raw: request,
    createdAt: input.now ?? Date.now(),
  }
}

// ── Elicitation（elicitation/create，请求） ─────────────────

export interface AcpElicitationPropertyLike {
  type?: string
  title?: string
  description?: string
  enum?: string[]
  enumNames?: string[]
}

export interface AcpElicitationSchemaLike {
  type?: string
  properties?: Record<string, AcpElicitationPropertyLike>
  required?: string[]
}

export interface AcpElicitationRequestLike {
  sessionId?: string
  message?: string
  mode?: 'form' | 'url'
  url?: string
  requestedSchema?: AcpElicitationSchemaLike
}

export interface AcpElicitationMapping {
  request: AgentElicitationRequest
  /** 必填但无法渲染的字段：Host 应拒绝该请求（参数错误），不能静默丢字段 */
  unsupportedRequiredFields: string[]
  /** 可选且无法渲染的字段：从表单剔除 */
  droppedOptionalFields: string[]
}

function mapElicitationField(name: string, property: AcpElicitationPropertyLike, required: boolean): AgentElicitationField | null {
  const enumValues = Array.isArray(property.enum) ? property.enum.filter((value): value is string => typeof value === 'string') : []
  const label = property.title ?? undefined
  const description = property.description ?? undefined
  if (enumValues.length) {
    return {
      name,
      label,
      description,
      required,
      type: 'enum',
      options: enumValues.map((value, index) => ({ value, label: property.enumNames?.[index] })),
      raw: property,
    }
  }
  if (property.type === 'string' || property.type === 'number' || property.type === 'integer' || property.type === 'boolean') {
    return { name, label, description, required, type: property.type === 'boolean' ? 'boolean' : property.type === 'string' ? 'string' : 'number', raw: property }
  }
  return null
}

export function mapAcpElicitationRequest(input: { requestId: string; sessionRef: AgentSessionRef; request: AcpElicitationRequestLike; now?: number }): AcpElicitationMapping {
  const { request } = input
  const required = new Set(request.requestedSchema?.required ?? [])
  const properties = request.requestedSchema?.properties ?? {}
  const fields: AgentElicitationField[] = []
  const unsupportedRequiredFields: string[] = []
  const droppedOptionalFields: string[] = []
  for (const [name, property] of Object.entries(properties)) {
    const isRequired = required.has(name)
    const field = mapElicitationField(name, property, isRequired)
    if (field) {
      fields.push(field)
      continue
    }
    if (isRequired) unsupportedRequiredFields.push(name)
    else droppedOptionalFields.push(name)
  }
  return {
    request: {
      requestId: input.requestId,
      sessionRef: input.sessionRef,
      mode: request.mode === 'url' || request.url ? 'url' : 'form',
      message: request.message?.trim() || 'Agent requires input',
      url: request.url,
      fields,
      raw: request,
      createdAt: input.now ?? Date.now(),
    },
    unsupportedRequiredFields,
    droppedOptionalFields,
  }
}
