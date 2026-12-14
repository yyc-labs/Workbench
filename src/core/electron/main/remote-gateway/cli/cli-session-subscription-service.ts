import type { CliTranscriptMessage } from '../../../../shared/cliTranscript'
import type { RemoteConnection } from '../gateway/connection'
import type { RemoteConnectionManager } from '../gateway/connection-manager'

/** 每连接同时订阅的会话上限：手机一次只看一个会话，留少量余量避免多页面切换时反复订阅。 */
export const MAX_CLI_SESSION_SUBSCRIPTIONS = 8
/** 单条 cli.message 事件携带的消息条数上限。 */
export const MAX_CLI_MESSAGE_BATCH = 32
/** 单帧字节预算：MAX_FRAME_BYTES 为 64KB，留余量给信封与 JSON 转义。 */
const EVENT_BYTES_BUDGET = 48 * 1024

type LogLevel = 'info' | 'warn' | 'error'

export type CliSessionSubscriptionDeps = {
  /** 网关重启/停止时连接管理器可能为空，取用时再问。 */
  getConnections: () => RemoteConnectionManager | null
  /** 订阅时确认会话存在，由 cliTranscript.findFileBySessionId 提供。 */
  sessionExists: (sessionId: string) => boolean
  /** 订阅回执里的当前消息数。 */
  messageCountOf: (sessionId: string) => number
  log?: (level: LogLevel, message: string) => void
}

export type CliSubscribeResult = {
  sessionId: string
  messageCount: number
}

export type CliUnsubscribeResult = {
  /** all=true 时省略 sessionId。 */
  sessionId?: string
  all: boolean
  remaining: number
}

/**
 * CLI 会话正文的每连接订阅集合。
 *
 * 与文件树订阅（FileSubscriptionService）同构：只做订阅记账与精确投递，
 * 文件发现/增量解析仍在 cli-transcript 域，由网关把消费到的新消息喂给 fanout。
 */
export class CliSessionSubscriptionService {
  private readonly deps: CliSessionSubscriptionDeps
  /** connectionId → 订阅的 sessionId 集合。 */
  private readonly subscriptions = new Map<string, Set<string>>()

  constructor(deps: CliSessionSubscriptionDeps) {
    this.deps = deps
  }

  subscribe(connection: RemoteConnection, sessionId: string): CliSubscribeResult {
    if (!this.deps.sessionExists(sessionId)) throw new Error('SESSION_NOT_FOUND')
    let set = this.subscriptions.get(connection.id)
    if (!set) {
      set = new Set<string>()
      this.subscriptions.set(connection.id, set)
    }
    if (!set.has(sessionId) && set.size >= MAX_CLI_SESSION_SUBSCRIPTIONS) throw new Error('SUBSCRIPTION_LIMIT')
    set.add(sessionId)
    return { sessionId, messageCount: this.deps.messageCountOf(sessionId) }
  }

  unsubscribe(connection: RemoteConnection, input: { sessionId?: string; all?: boolean }): CliUnsubscribeResult {
    if (input.all || !input.sessionId) {
      this.subscriptions.delete(connection.id)
      return { all: true, remaining: 0 }
    }
    const set = this.subscriptions.get(connection.id)
    if (!set) return { sessionId: input.sessionId, all: false, remaining: 0 }
    set.delete(input.sessionId)
    if (set.size === 0) this.subscriptions.delete(connection.id)
    return { sessionId: input.sessionId, all: false, remaining: set.size }
  }

  /** 连接关闭 / 设备撤销 / 网关停止时调用，避免订阅记录随连接泄漏。 */
  release(connectionId: string): void {
    this.subscriptions.delete(connectionId)
  }

  releaseAll(): void {
    this.subscriptions.clear()
  }

  /** 订阅总数，供状态诊断与测试。 */
  get subscriptionCount(): number {
    let count = 0
    for (const set of this.subscriptions.values()) count += set.size
    return count
  }

  /**
   * 文件新增消息时扇出：只投给订阅了该会话且已认证的连接。
   * 批量切片避免一个大文件一次追加几百行时撑爆单帧。
   */
  fanout(sessionId: string, messages: CliTranscriptMessage[]): void {
    if (messages.length === 0) return
    const connections = this.deps.getConnections()
    if (!connections) return

    const targets: RemoteConnection[] = []
    for (const [connectionId, set] of this.subscriptions) {
      if (!set.has(sessionId)) continue
      const connection = connections.find(connectionId)
      if (connection?.isAuthenticated) targets.push(connection)
    }
    if (targets.length === 0) return

    for (const batch of batchMessages(messages)) {
      for (const connection of targets) {
        // 订阅方法已校验 transcript:read，这里沿用同一 scope 标记以便重放时按权限裁剪。
        connections.sendTo(connection, 'cli.message', { sessionId, messages: batch }, 'transcript:read')
      }
    }
  }
}

/**
 * 按字节预算切片：CLI 的 assistant 正文可能很长，只按条数切会撑爆单帧而被静默丢弃。
 * 单条超限时截断正文并标注 truncated；手机刷新历史时会按 id 覆盖成完整内容。
 */
function batchMessages(messages: CliTranscriptMessage[]): CliTranscriptMessage[][] {
  const batches: CliTranscriptMessage[][] = []
  let batch: CliTranscriptMessage[] = []
  let bytes = 0
  for (const raw of messages) {
    let message = raw
    let size = JSON.stringify(message).length
    if (size > EVENT_BYTES_BUDGET - 1024) {
      message = { ...raw, content: raw.content.slice(0, EVENT_BYTES_BUDGET - 2048), truncated: true } as CliTranscriptMessage
      size = JSON.stringify(message).length
    }
    if (batch.length > 0 && (bytes + size > EVENT_BYTES_BUDGET || batch.length >= MAX_CLI_MESSAGE_BATCH)) {
      batches.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(message)
    bytes += size
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}
