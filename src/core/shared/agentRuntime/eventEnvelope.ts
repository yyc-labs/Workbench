/**
 * 事件持久化信封（docs/reference/agent-runtime-architecture.md §6.4）。
 *
 * 承诺口径：至少一次接收 + 幂等归约，不承诺端到端 exactly-once。
 * 去重主键是 eventId，辅助键是 (sessionRef, source, protocolEventId)；
 * seq 每会话单调连续，重放 / 重投递按去重键归并。
 */

import { normalizeSessionRef, sessionRefKey } from './sessionKeys'
import type { AgentRuntimeEvent, AgentRuntimeProtocol, AgentSessionEventEnvelope, AgentSessionRef } from './types'

export const AGENT_EVENT_SCHEMA_VERSION = 1

export interface AgentStoredEvent {
  /** 去重主键；native 由 (runId, index) 确定性生成 */
  eventId: string
  /** 每会话单调、连续、无空洞 */
  seq: number
  /** 事件 schema 版本，破坏性变更必须递增 */
  schemaVersion: number
  sessionRef: AgentSessionRef
  source: AgentRuntimeProtocol
  eventType: string
  receivedAt: number
  /** JSON-RPC id / ACP update id（可得时） */
  protocolEventId?: string
  payload: unknown
  /** 入库前发生过键值 / URL 脱敏（docs/reference/agent-runtime-architecture.md §8.2） */
  redacted?: boolean
  /** payload 超过单事件上限被截断（§8.2：单事件 4MiB） */
  truncated?: boolean
}

export interface CreateStoredEventInput {
  eventId: string
  seq: number
  sessionRef: AgentSessionRef
  source: AgentRuntimeProtocol
  eventType: string
  payload: unknown
  protocolEventId?: string
  receivedAt?: number
  schemaVersion?: number
  redacted?: boolean
  truncated?: boolean
}

export function createStoredEvent(input: CreateStoredEventInput): AgentStoredEvent {
  const eventId = input.eventId?.trim()
  if (!eventId) throw new Error('AgentStoredEvent requires a non-empty eventId')
  if (!Number.isInteger(input.seq) || input.seq < 0) throw new Error(`AgentStoredEvent requires a non-negative integer seq, got ${input.seq}`)
  const event: AgentStoredEvent = {
    eventId,
    seq: input.seq,
    schemaVersion: input.schemaVersion ?? AGENT_EVENT_SCHEMA_VERSION,
    sessionRef: normalizeSessionRef(input.sessionRef),
    source: input.source,
    eventType: input.eventType,
    receivedAt: input.receivedAt ?? Date.now(),
    protocolEventId: input.protocolEventId,
    payload: input.payload,
  }
  // 只在真的发生脱敏 / 截断时写标记，正常事件信封保持原样。
  if (input.redacted) event.redacted = true
  if (input.truncated) event.truncated = true
  return event
}

/** 去重键：eventId 永远生效；协议 id 可得时再用 (session, source, protocolId) 兜底跨投递重复。 */
export function storedEventDedupeKeys(event: Pick<AgentStoredEvent, 'eventId' | 'sessionRef' | 'source' | 'protocolEventId'>): string[] {
  const keys = [`event:${event.eventId}`]
  const protocolId = event.protocolEventId?.trim()
  if (protocolId) keys.push(`protocol:${sessionRefKey(event.sessionRef)}:${event.source}:${protocolId}`)
  return keys
}

export function isAgentStoredEvent(value: unknown): value is AgentStoredEvent {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  const ref = record.sessionRef as Record<string, unknown> | undefined
  return (
    typeof record.eventId === 'string' &&
    record.eventId.length > 0 &&
    typeof record.seq === 'number' &&
    Number.isInteger(record.seq) &&
    typeof record.schemaVersion === 'number' &&
    (record.source === 'native' || record.source === 'acp' || record.source === 'transcript') &&
    typeof record.eventType === 'string' &&
    typeof record.receivedAt === 'number' &&
    typeof ref === 'object' &&
    ref !== null &&
    typeof ref.agentId === 'string' &&
    typeof ref.connectionId === 'string' &&
    typeof ref.sessionId === 'string'
  )
}

/** 存储事件 → 发布信封；payload 按业务事件解释（调用方保证版本匹配）。 */
export function toSessionEventEnvelope(event: AgentStoredEvent): AgentSessionEventEnvelope {
  return { sessionRef: event.sessionRef, event: event.payload as AgentRuntimeEvent }
}
