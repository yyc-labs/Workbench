import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server as HttpsServer } from 'node:https'
import type { Socket } from 'node:net'
import type { TLSSocket } from 'node:tls'
import { WebSocketServer } from 'ws'
import { AUTH_CHALLENGE_TTL_MS, HEARTBEAT_INTERVAL_MS, MAX_CONNECTIONS, MAX_FRAME_BYTES, MAX_UNAUTHENTICATED_PER_IP, REMOTE_CLOSE_CODES, UNAUTHENTICATED_RATE_LIMIT_PER_MINUTE } from '../../../../../../packages/remote-protocol/src'
import { type ConnectionHooks, RemoteConnection } from './connection'

type LogLevel = 'info' | 'warn' | 'error'

/** 刚认证过又被服务端关闭（限流、重启）的 IP：这段时间内重连不再计入未认证升级额度。 */
const RECENT_AUTH_RECONNECT_GRACE_MS = 2 * 60_000

export interface LanServerOptions {
  hooks: ConnectionHooks
  /** 新连接建立后先交给连接管理器登记，后续帧与关闭事件才会进入同一份状态。 */
  onConnection: (connection: RemoteConnection) => void
  log: (level: LogLevel, message: string) => void
  now?: () => number
}

export class LanGatewayServer {
  private server: HttpsServer | null = null
  private wss: WebSocketServer | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private readonly connections = new Set<RemoteConnection>()
  private readonly upgradeWindowByIp = new Map<string, { start: number; count: number }>()
  private readonly recentlyAuthenticatedAt = new Map<string, number>()
  private readonly options: LanServerOptions
  private readonly now: () => number

  constructor(options: LanServerOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  async start(input: { certPem: string; keyPem: string; bindAddress: string; port: number }): Promise<number> {
    await this.stop()
    const server = createServer({ cert: input.certPem, key: input.keyPem }, (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('Not found')
    })
    // 握手阶段也必须限时，否则未认证连接可以先占住 socket。
    server.on('connection', (socket: Socket) => {
      socket.setTimeout(AUTH_CHALLENGE_TTL_MS, () => socket.destroy())
    })

    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES })
    server.on('upgrade', (request, socket, head) => this.handleUpgrade(wss, request, socket as Socket, head))

    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(input.port, input.bindAddress, () => {
        server.off('error', reject)
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : input.port)
      })
    })

    this.server = server
    this.wss = wss
    this.heartbeatTimer = setInterval(() => this.heartbeatAll(), HEARTBEAT_INTERVAL_MS)
    this.options.log('info', `Listening on ${input.bindAddress}:${port}.`)
    return port
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    for (const connection of [...this.connections]) connection.close('server stopping', REMOTE_CLOSE_CODES.gatewayStopping)
    this.connections.clear()
    const wss = this.wss
    const server = this.server
    this.wss = null
    this.server = null
    if (wss) {
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections?.()
    }
  }

  getPort(): number | null {
    const address = this.server?.address()
    return typeof address === 'object' && address ? address.port : null
  }

  getConnectionCount(): number {
    return this.connections.size
  }

  getActiveConnections(): RemoteConnection[] {
    return [...this.connections]
  }

  dropDeviceConnections(deviceId: string): void {
    for (const connection of [...this.connections]) {
      if (connection.deviceId === deviceId) connection.close('device revoked', REMOTE_CLOSE_CODES.deviceRevoked)
    }
  }

  closeAll(reason: string, code: number = REMOTE_CLOSE_CODES.normal): void {
    for (const connection of [...this.connections]) connection.close(reason, code)
  }

  private handleUpgrade(wss: WebSocketServer, request: IncomingMessage, socket: Socket, head: Buffer): void {
    if (this.connections.size >= MAX_CONNECTIONS) {
      socket.destroy()
      return
    }
    const ip = request.socket.remoteAddress ?? 'unknown'
    let pathname = ''
    try {
      pathname = new URL(request.url ?? '/', 'https://localhost').pathname
    } catch {
      socket.destroy()
      return
    }
    if (pathname !== '/ws') {
      socket.destroy()
      return
    }
    const unauthForIp = [...this.connections].filter((connection) => connection.ip === ip && !connection.isAuthenticated).length
    if (unauthForIp >= MAX_UNAUTHENTICATED_PER_IP) {
      this.options.log('warn', `Rejected upgrade from ${ip}: too many unauthenticated connections.`)
      socket.destroy()
      return
    }
    if (!this.allowUpgrade(ip)) {
      this.options.log('warn', `Rejected upgrade from ${ip}: unauthenticated rate limit.`)
      socket.destroy()
      return
    }

    // Node 的 socket 超时是每个 socket 对象自己的 JS 定时器：只清 TLS socket 不会清掉原始 TCP socket 的，
    // 结果是升级后一停流就被握手超时 destroy（表现为每 10 秒掉线一次）。这里两个都要清。
    const tlsSocket = request.socket as TLSSocket
    tlsSocket.setTimeout(0)
    const rawSocket = (tlsSocket as TLSSocket & { _parent?: Socket })._parent
    rawSocket?.setTimeout(0)

    wss.handleUpgrade(request, socket, head, (webSocket) => {
      const connection = new RemoteConnection(
        webSocket,
        ip,
        {
          onFrame: (conn, envelope) => this.options.hooks.onFrame(conn, envelope),
          onClose: (conn, reason, code) => {
            this.connections.delete(conn)
            if (conn.wasAuthenticated) this.recentlyAuthenticatedAt.set(conn.ip, this.now())
            this.options.hooks.onClose(conn, reason, code)
          },
        },
        this.now,
      )
      this.connections.add(connection)
      this.options.onConnection(connection)
      this.options.log('info', `Connection from ${ip} accepted.`)
    })
  }

  private allowUpgrade(ip: string): boolean {
    const now = this.now()
    // 设备刚被我们主动关闭过（限流/网关重启）：重连是预期行为，不能拿未认证额度惩罚它。
    const authenticatedAt = this.recentlyAuthenticatedAt.get(ip)
    if (authenticatedAt !== undefined) {
      if (now - authenticatedAt < RECENT_AUTH_RECONNECT_GRACE_MS) return true
      this.recentlyAuthenticatedAt.delete(ip)
    }
    const window = this.upgradeWindowByIp.get(ip)
    if (!window || now - window.start >= 60_000) {
      this.upgradeWindowByIp.set(ip, { start: now, count: 1 })
      this.pruneUpgradeWindows(now)
      return true
    }
    window.count += 1
    return window.count <= UNAUTHENTICATED_RATE_LIMIT_PER_MINUTE
  }

  private pruneUpgradeWindows(now: number): void {
    for (const [ip, window] of this.upgradeWindowByIp) {
      if (now - window.start >= 60_000) this.upgradeWindowByIp.delete(ip)
    }
  }

  private heartbeatAll(): void {
    for (const connection of [...this.connections]) {
      if (!connection.heartbeat()) this.connections.delete(connection)
    }
  }
}
