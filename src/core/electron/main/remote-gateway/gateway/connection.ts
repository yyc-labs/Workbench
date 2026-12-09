import type { WebSocket } from 'ws'
import { MAX_FRAME_BYTES, parseRemoteFrame, REQUEST_RATE_LIMIT_PER_SECOND, type RemoteEnvelope, type RemoteErrorCode, type RemoteRequest, type RemoteResponse, type RemoteScope, SEND_QUEUE_BYTES_LIMIT } from '../../../../../../packages/remote-protocol/src'
import type { BufferedEvent } from '../protocol/buffer'

export type ConnectionState = 'awaiting-auth' | 'authenticated' | 'closed'

export type ConnectionHooks = {
  onFrame: (connection: RemoteConnection, envelope: RemoteEnvelope) => void
  onClose: (connection: RemoteConnection, reason: string) => void
}

export class RemoteConnection {
  readonly id = crypto.randomUUID()
  readonly ip: string
  readonly connectedAt = Date.now()
  state: ConnectionState = 'awaiting-auth'
  /** 认证握手用的临时会话标识（hello 生成，认证成功后沿用）。 */
  readonly handshakeSessionId = crypto.randomUUID()
  challenge: { value: Uint8Array; expiresAt: number } | null = null
  deviceId: string | null = null
  deviceName: string | null = null
  platform: string | null = null
  scopes: RemoteScope[] = []
  lastActivityAt = Date.now()
  inflight = 0
  lastRequestSeq = 0

  private readonly socket: WebSocket
  private readonly hooks: ConnectionHooks
  private alive = true
  private closed = false
  private rateWindowStart = Date.now()
  private rateCount = 0

  constructor(socket: WebSocket, ip: string, hooks: ConnectionHooks) {
    this.socket = socket
    this.ip = ip
    this.hooks = hooks

    socket.on('message', (data, isBinary) => this.handleMessage(data, isBinary))
    socket.on('pong', () => {
      this.alive = true
    })
    socket.on('close', () => this.handleClose('socket closed'))
    socket.on('error', () => this.handleClose('socket error'))
  }

  get isAuthenticated(): boolean {
    return this.state === 'authenticated'
  }

  get isClosed(): boolean {
    return this.closed
  }

  hasScope(scope: RemoteScope): boolean {
    return this.scopes.includes(scope)
  }

  touch(): void {
    this.lastActivityAt = Date.now()
  }

  /** 心跳探测：上一轮 ping 没回 pong 就当作断线。返回 false 表示已终止。 */
  heartbeat(): boolean {
    if (this.closed) return false
    if (!this.alive) {
      this.terminate('heartbeat timeout')
      return false
    }
    this.alive = false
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
      v: 1,
      type: 'response',
      requestId,
      ok,
      ...(input?.data !== undefined ? { data: input.data } : {}),
      ...(input?.error ? { error: input.error } : {}),
    }
    this.sendJson(response)
  }

  sendEvent(entry: BufferedEvent, streamId: string): void {
    if (this.socket.bufferedAmount > SEND_QUEUE_BYTES_LIMIT) {
      // 慢消费者：可合并的 delta 直接丢弃，其它事件保留在缓冲里等待客户端追平。
      if (entry.event === 'agent.message-delta') return
      this.terminate('slow consumer')
      return
    }
    this.sendJson({
      v: 1,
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

  close(reason: string): void {
    if (this.closed) return
    this.closed = true
    this.state = 'closed'
    try {
      this.socket.close(1000, reason.slice(0, 120))
    } catch {
      this.terminate(reason)
    }
    this.hooks.onClose(this, reason)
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
    this.hooks.onClose(this, reason)
  }

  private handleMessage(data: WebSocket.RawData, isBinary: boolean): void {
    if (this.closed) return
    if (isBinary) {
      this.terminate('binary frames are not allowed')
      return
    }
    const text = data.toString()
    if (!this.allowRequest()) {
      this.sendResponse('rate-limited', false, { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } })
      this.terminate('rate limited')
      return
    }
    const parsed = parseRemoteFrame(text, MAX_FRAME_BYTES)
    if (!parsed.ok) {
      if (parsed.code === 'PAYLOAD_TOO_LARGE') this.close('payload too large')
      else this.close('protocol violation')
      return
    }
    const envelope = parsed.envelope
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
    const now = Date.now()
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
    this.hooks.onClose(this, reason)
  }
}

export function isRequestEnvelope(envelope: RemoteEnvelope): envelope is RemoteRequest {
  return envelope.type === 'request'
}
