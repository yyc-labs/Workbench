/**
 * 统一数据访问契约（docs/reference/agent-runtime-architecture.md §4.6）。
 *
 * native / acp / transcript 各实现一份，物理存储互不迁移：
 * Session Manager、IPC、Remote Gateway、手机只消费这组契约与统一数据模型。
 */
import type { AgentSessionEventEnvelope, AgentSessionMeta, AgentSessionRef, AgentSessionState, AgentThreadSnapshot } from './types'

export interface AgentSessionQuery {
  agentId?: string
  projectId?: string | null
  state?: AgentSessionState[]
  cursor?: string
  limit: number
}

export interface AgentSessionListResult {
  items: AgentSessionMeta[]
  nextCursor?: string
}

export interface AgentSessionRepository {
  get(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null>
  list(query: AgentSessionQuery): Promise<AgentSessionListResult>
  subscribe(ref: AgentSessionRef, listener: (envelope: AgentSessionEventEnvelope) => void): () => void
}

export const DEFAULT_SESSION_QUERY_LIMIT = 50
export const MAX_SESSION_QUERY_LIMIT = 200

/** 列表必须分页；超限显式报错，不静默截断。 */
export function normalizeSessionQuery(query: AgentSessionQuery): AgentSessionQuery {
  if (!Number.isInteger(query.limit) || query.limit <= 0) {
    throw new Error(`AgentSessionQuery.limit must be a positive integer, got ${query.limit}`)
  }
  if (query.limit > MAX_SESSION_QUERY_LIMIT) {
    throw new Error(`AgentSessionQuery.limit ${query.limit} exceeds max ${MAX_SESSION_QUERY_LIMIT}`)
  }
  const states = query.state?.length ? [...new Set(query.state)] : undefined
  return {
    agentId: query.agentId?.trim() || undefined,
    projectId: query.projectId,
    state: states,
    cursor: query.cursor?.trim() || undefined,
    limit: query.limit,
  }
}
