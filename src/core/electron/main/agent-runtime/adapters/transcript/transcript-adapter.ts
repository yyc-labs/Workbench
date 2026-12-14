/**
 * transcript Adapter（docs/reference/agent-runtime-architecture.md §9.2 / §13.4）。
 *
 * CLI Agent 的 JSONL 只读接入：包装 CliTranscriptService，声明只读能力，
 * 不伪装可交互；实时增量通过 messageSink 转成统一会话事件。
 */
import type { AgentProbeResult, AgentRuntimeMessage, AgentSessionEventEnvelope, AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../../../../shared/agentRuntime/types'
import { conservativeCapabilities } from '../../../../../shared/agentRuntime/capabilities'
import { deriveConnectionId, sessionRefKey } from '../../../../../shared/agentRuntime/sessionKeys'
import type { AgentSessionListResult, AgentSessionQuery, AgentSessionRepository } from '../../../../../shared/agentRuntime/repository'
import type { CliAgentKind, CliTranscriptMessage, CliTranscriptSession } from '../../../../../shared/cliTranscript'
import type { AgentAdapterLike } from '../adapter'

export interface TranscriptSource {
  listSessions(projectId?: string): CliTranscriptSession[]
  getSessionHistory(sessionId: string, before?: number, limit?: number): CliTranscriptMessage[]
  setMessageSink?(sink: ((sessionId: string, messages: CliTranscriptMessage[]) => void) | null): void
}

export interface TranscriptAdapterOptions {
  source: TranscriptSource
  agentId?: string
  /** 是否由 Adapter 自己接管 source 的 messageSink；宿主已有扇出链时传 false，改由宿主调用 repository.ingest。 */
  bindMessageSink?: boolean
  now?: () => number
}

function toRuntimeMessage(message: CliTranscriptMessage): AgentRuntimeMessage {
  const blocks: NonNullable<AgentRuntimeMessage['blocks']> = []
  if (message.content) blocks.push({ blockId: `${message.id}:0:text`, kind: 'text', text: message.content, status: 'complete' })
  if (message.reasoning) blocks.push({ blockId: `${message.id}:1:reasoning`, kind: 'reasoning', text: message.reasoning, status: 'complete' })
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    at: message.at,
    reasoning: message.reasoning,
    tool: message.tool
      ? {
          callId: message.tool.callId,
          name: message.tool.name,
          source: 'external',
          status: message.tool.status === 'success' ? 'success' : message.tool.status === 'failed' ? 'failed' : 'running',
          summary: message.tool.detail,
          detail: message.tool.detail,
        }
      : undefined,
    source: 'transcript',
    blocks: blocks.length ? blocks : undefined,
  }
}

export class TranscriptSessionRepository implements AgentSessionRepository {
  private readonly listeners = new Map<string, Set<(envelope: AgentSessionEventEnvelope) => void>>()
  private readonly sessions = new Map<string, CliTranscriptSession>()

  constructor(private readonly adapter: TranscriptAgentAdapter) {}

  private index(): CliTranscriptSession[] {
    const sessions = this.adapter.source().listSessions()
    for (const session of sessions) this.sessions.set(session.sessionId, session)
    return sessions
  }

  private refFor(session: CliTranscriptSession): AgentSessionRef {
    return this.adapter.refForSession(session)
  }

  private metaFor(session: CliTranscriptSession): AgentSessionMeta {
    return {
      ref: this.refFor(session),
      title: session.title,
      state: 'active',
      connection: 'ready',
      auth: 'authenticated',
      turn: { status: 'idle' },
      capabilities: conservativeCapabilities('transcript'),
      cwd: session.cwd,
      createdAt: session.firstAt,
      updatedAt: session.lastActivityAt,
      children: [],
    }
  }

  async get(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null> {
    const session = this.index().find((item) => item.sessionId === ref.sessionId && item.agentKind === ref.agentId)
    if (!session) return null
    const messages = this.adapter.source().getSessionHistory(session.sessionId).map(toRuntimeMessage)
    return {
      session: this.metaFor(session),
      authority: 'local',
      replay: 'live',
      messages,
      children: [],
      pendingPermissions: [],
      pendingElicitations: [],
      queue: [],
    }
  }

  async list(query: AgentSessionQuery): Promise<AgentSessionListResult> {
    const sessions = this.index()
      .filter((session) => (query.agentId ? session.agentKind === query.agentId : true))
      .filter((session) => (query.projectId !== undefined ? (session.projectId ?? null) === query.projectId : true))
      .sort((left, right) => right.lastActivityAt - left.lastActivityAt)
    const offset = query.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0
    const items = sessions.slice(offset, offset + query.limit).map((session) => this.metaFor(session))
    const next = offset + items.length
    return { items, nextCursor: next < sessions.length ? String(next) : undefined }
  }

  subscribe(ref: AgentSessionRef, listener: (envelope: AgentSessionEventEnvelope) => void): () => void {
    const key = sessionRefKey(ref)
    const bucket = this.listeners.get(key) ?? new Set()
    bucket.add(listener)
    this.listeners.set(key, bucket)
    return () => {
      bucket.delete(listener)
      if (!bucket.size) this.listeners.delete(key)
    }
  }

  /** 由 messageSink 调用：增量消息 → 统一 message 事件。 */
  ingest(sessionId: string, messages: CliTranscriptMessage[]): void {
    const session = this.index().find((item) => item.sessionId === sessionId)
    if (!session) return
    const ref = this.refFor(session)
    const bucket = this.listeners.get(sessionRefKey(ref))
    if (!bucket?.size) return
    for (const message of messages) {
      const envelope: AgentSessionEventEnvelope = { sessionRef: ref, event: { type: 'message', message: toRuntimeMessage(message) } }
      for (const listener of bucket) {
        try {
          listener(envelope)
        } catch {
          /* 订阅者异常不能打断扇出 */
        }
      }
    }
  }
}

export class TranscriptAgentAdapter implements AgentAdapterLike {
  readonly agentId: string
  readonly repository: TranscriptSessionRepository
  private readonly options: TranscriptAdapterOptions
  private readonly connectionIds = new Map<CliAgentKind, string>()

  constructor(options: TranscriptAdapterOptions) {
    this.options = options
    this.agentId = options.agentId ?? 'transcript'
    this.repository = new TranscriptSessionRepository(this)
    if (options.bindMessageSink !== false) {
      this.options.source.setMessageSink?.((sessionId, messages) => this.repository.ingest(sessionId, messages))
    }
  }

  source(): TranscriptSource {
    return this.options.source
  }

  probe(): Promise<AgentProbeResult> {
    return Promise.resolve({ available: true, acp: false, protocolVersions: [] })
  }

  connectionIdFor(kind: CliAgentKind): string {
    const existing = this.connectionIds.get(kind)
    if (existing) return existing
    const connectionId = deriveConnectionId({
      agentId: kind,
      projectId: null,
      env: { kind: 'windows' },
      cwd: 'transcript',
      configFingerprint: 'transcript-readonly',
    })
    this.connectionIds.set(kind, connectionId)
    return connectionId
  }

  refForSession(session: CliTranscriptSession): AgentSessionRef {
    return {
      agentId: session.agentKind,
      connectionId: this.connectionIdFor(session.agentKind),
      projectId: session.projectId ?? null,
      sessionId: session.sessionId,
    }
  }
}
