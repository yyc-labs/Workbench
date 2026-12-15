import type { WebSocket } from 'ws'
import { HEARTBEAT_TIMEOUT_MS, MAX_FRAME_BYTES, parseRemoteFrame, PROTOCOL_VERSION, REMOTE_CLOSE_CODES, REQUEST_RATE_LIMIT_PER_SECOND, type RemoteEnvelope, type RemoteErrorCode, type RemoteRequest, type RemoteResponse, type RemoteScope, SEND_QUEUE_BYTES_LIMIT } from '../../../../../../packages/remote-protocol/src'
import type { BufferedEvent } from '../protocol/buffer'

export type ConnectionState = 'awaiting-auth' | 'authenticated' | 'closed'

export type ConnectionHooks = {
  onFrame: (connection: RemoteConnection, envelope: RemoteEnvelope) => void
  onClose: (connection: RemoteConnection, reason: string, code: number) => void
}

export class RemoteConnection {
  readonly id = crypto.randomUUID()
  readonly ip: string
  readonly connectedAt: number
  /** 认证握手用的临时会话标识（hello 生成，认证成功后沿用）。 */
  readonly handshakeSessionId = crypto.randomUUID()
  challenge: { value: Uint8Array; expiresAt: number } | null = null
  deviceId: string | null = null
  deviceName: string | null = null
  platform: string | null = null
  scopes: RemoteScope[] = []
  /** 最近一次应用层请求时间，只用于空闲超时，不代表链路存活。 */
  lastActivityAt: number
  inflight = 0
  lastRequestSeq = 0

  private readonly socket: WebSocket
  private readonly hooks: ConnectionHooks
  private readonly now: () => number
  private lastHeartbeatAt: number
  private closed = false
  private currentState: ConnectionState = 'awaiting-auth'
  private everAuthenticated = false
  private rateWindowStart: number
  private rateCount = 0

  constructor(socket: WebSocket, ip: string, hooks: ConnectionHooks, now: () => number = Date.now) {
    this.socket = socket
    this.ip = ip
    this.hooks = hooks
    this.now = now
    this.connectedAt = now()
    this.lastActivityAt = now()
    this.lastHeartbeatAt = now()
    this.rateWindowStart = now()

    socket.on('message', (data, isBinary) => this.handleMessage(data, isBinary))
    // pong 与客户端主动 ping 都能证明链路存活；应用层是否发请求与心跳无关。
    socket.on('pong', () => {
      this.lastHeartbeatAt = this.now()
    })
    socket.on('ping', () => {
      this.lastHeartbeatAt = this.now()
    })
    socket.on('close', () => this.handleClose('socket closed'))
    socket.on('error', () => this.handleClose('socket error'))
  }

  get state(): ConnectionState {
    return this.currentState
  }

  set state(next: ConnectionState) {
    if (next === 'authenticated') this.everAuthenticated = true
    this.currentState = next
  }

  get isAuthenticated(): boolean {
    return this.currentState === 'authenticated'
  }

  /** 关闭后 state 已是 closed，审计仍需要知道这条连接是否曾经通过认证。 */
  get wasAuthenticated(): boolean {
    return this.everAuthenticated
  }

  get isClosed(): boolean {
    return this.closed
  }

  hasScope(scope: RemoteScope): boolean {
    return this.scopes.includes(scope)
  }

  touch(): void {
    this.lastActivityAt = this.now()
  }

  /** 心跳探测：持续发 ping，只有超过 HEARTBEAT_TIMEOUT_MS 完全没有 pong/ping 才判定断线。返回 false 表示已终止。 */
  heartbeat(): boolean {
    if (this.closed) return false
    if (this.now() - this.lastHeartbeatAt >= HEARTBEAT_TIMEOUT_MS) {
      this.terminate('heartbeat timeout')
      return false
    }
    try {
      this.socket.ping()
    } catch {
      this.terminate('ping failed')
      return false
    }
    return true
  }

  sendResponse(requestId: string, ok: boolean, input?: { data?: unknown; error?: { code: RemoteErrorCode; message: string } }): void {
    const response: RemoteResponse = {
      v: PROTOCOL_VERSION,
      type: 'response',
      requestId,
      ok,
      ...(input?.data !== undefined ? { data: input.data } : {}),
      ...(input?.error ? { error: input.error } : {}),
    }
    // 超限响应不能静默丢弃：客户端会一直挂到超时，且无法据此调整分页。
    if (!this.sendJson(response) && input?.data !== undefined) {
      this.sendJson({
        v: PROTOCOL_VERSION,
        type: 'response',
        requestId,
        ok: false,
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'The response exceeds the frame limit; request a smaller page.' },
      })
    }
  }

  sendEvent(entry: BufferedEvent, streamId: string): void {
    if (this.socket.bufferedAmount > SEND_QUEUE_BYTES_LIMIT) {
      // 慢消费者：终止连接，客户端重连后按游标补齐；不再对旧的事件类型做静默丢弃。
      this.terminate('slow consumer')
      return
    }
    this.sendJson({
      v: PROTOCOL_VERSION,
      type: 'event',
      event: entry.event,
      streamId,
      seq: entry.seq,
      ts: entry.ts,
      data: entry.data,
    })
  }

  sendJson(payload: unknown): boolean {
    if (this.closed) return false
    const text = JSON.stringify(payload)
    if (text.length > MAX_FRAME_BYTES) return false
    try {
      this.socket.send(text)
      return true
    } catch {
      this.terminate('send failed')
      return false
    }
  }

  close(reason: string, code: number = REMOTE_CLOSE_CODES.normal): void {
    if (this.closed) return
    this.closed = true
    this.state = 'closed'
    try {
      this.socket.close(code, reason.slice(0, 120))
    } catch {
      this.terminate(reason)
    }
    this.hooks.onClose(this, reason, code)
  }

  terminate(reason: string): void {
    if (this.closed) {
      try {
        this.socket.terminate()
      } catch {
        // ignore
      }
      return
    }
    this.closed = true
    this.state = 'closed'
    try {
      this.socket.terminate()
    } catch {
      // ignore
    }
    this.hooks.onClose(this, reason, REMOTE_CLOSE_CODES.abnormal)
  }

  private handleMessage(data: WebSocket.RawData, isBinary: boolean): void {
    if (this.closed) return
    if (isBinary) {
      this.terminate('binary frames are not allowed')
      return
    }
    const parsed = parseRemoteFrame(data.toString(), MAX_FRAME_BYTES)
    if (!parsed.ok) {
      if (parsed.code === 'UPGRADE_REQUIRED') {
        // 旧版本重连也没用：用专用关闭码让客户端提示升级，而不是反复重试。
        this.close(parsed.message, REMOTE_CLOSE_CODES.upgradeRequired)
        return
      }
      if (parsed.code === 'PAYLOAD_TOO_LARGE') this.close('payload too large', REMOTE_CLOSE_CODES.protocolViolation)
      else this.close('protocol violation', REMOTE_CLOSE_CODES.protocolViolation)
      return
    }
    const envelope = parsed.envelope
    // 限流只拒这一帧：断开连接会让在途请求全部作废，客户端随即重连并再次触发同一波突发。
    if (!this.allowRequest()) {
      if (envelope.type === 'request') {
        this.sendResponse(envelope.requestId, false, { error: { code: 'RATE_LIMITED', message: 'Too many requests; retry shortly.' } })
      }
      return
    }
    if (envelope.type === 'request') {
      if (this.socket.bufferedAmount > SEND_QUEUE_BYTES_LIMIT) {
        this.terminate('slow consumer')
        return
      }
      if (envelope.seq <= this.lastRequestSeq) {
        this.sendResponse(envelope.requestId, false, {
          error: { code: 'STALE_SEQUENCE', message: 'Request sequence must increase monotonically.' },
        })
        this.terminate('stale sequence')
        return
      }
      this.lastRequestSeq = envelope.seq
    }
    this.touch()
    this.hooks.onFrame(this, envelope)
  }

  private allowRequest(): boolean {
    const now = this.now()
    if (now - this.rateWindowStart >= 1000) {
      this.rateWindowStart = now
      this.rateCount = 0
    }
    this.rateCount += 1
    return this.rateCount <= REQUEST_RATE_LIMIT_PER_SECOND
  }

  private handleClose(reason: string): void {
    if (this.closed) return
    this.closed = true
    this.state = 'closed'
    this.hooks.onClose(this, reason, REMOTE_CLOSE_CODES.abnormal)
  }
}

export function isRequestEnvelope(envelope: RemoteEnvelope): envelope is RemoteRequest {
  return envelope.type === 'request'
}
