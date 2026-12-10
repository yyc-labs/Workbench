import {
  AUTH_CHALLENGE_TTL_MS,
  AUTH_FAILURE_LIMIT_PER_MINUTE,
  authRequestParamsSchema,
  helloParamsSchema,
  pairRequestParamsSchema,
  REMOTE_CLOSE_CODES,
  type RemoteEventName,
  RemoteProtocolError,
  type RemoteRequest,
  type RemoteScope,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_MAX_DURATION_MS,
} from '../../../../../../packages/remote-protocol/src'
import type { RemoteConnection } from '../gateway/connection'
import type { HostIdentity } from '../host-identity'
import type { GatewayEventBridge } from '../protocol/event-bridge'
import type { RemoteCommandRouter } from '../router/remote-command-router'
import type { PairingManager } from '../security/pairing-manager'
import type { SessionManager } from '../security/session-manager'
import type { DeviceRegistry } from '../storage/devices'

type LogLevel = 'info' | 'warn' | 'error'

export type ConnectionManagerDeps = {
  hostId: string
  getIdentity: () => HostIdentity
  registry: DeviceRegistry
  sessions: SessionManager
  pairing: PairingManager
  router: RemoteCommandRouter
  bridge: GatewayEventBridge
  log: (level: LogLevel, message: string) => void
  /** 会话数变化时回调：渲染层靠它收到状态推送，不依赖日志是否开启。 */
  onSessionChange?: () => void
  /** 连接关闭时的额外清理（如释放该设备的文件订阅与 watcher 引用）。 */
  onConnectionClosed?: (connection: RemoteConnection) => void
  now?: () => number
}

const AUTH_FAILURE_WINDOW_MS = 60_000

export class RemoteConnectionManager {
  private readonly deps: ConnectionManagerDeps
  private readonly now: () => number
  private readonly connections = new Set<RemoteConnection>()
  private readonly authFailures = new Map<string, { start: number; count: number }>()
  private cleanupTimer: NodeJS.Timeout | null = null

  constructor(deps: ConnectionManagerDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  start(): void {
    if (this.cleanupTimer) return
    this.cleanupTimer = setInterval(() => this.cleanup(), 30_000)
  }

  stop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
    for (const connection of [...this.connections]) connection.close('gateway stopping')
    this.connections.clear()
  }

  get connectionCount(): number {
    return this.connections.size
  }

  get authenticatedCount(): number {
    return [...this.connections].filter((connection) => connection.isAuthenticated).length
  }

  register(connection: RemoteConnection): void {
    this.connections.add(connection)
  }

  /** 按连接 id 取回连接：文件订阅下行需要定位到具体设备。 */
  find(connectionId: string): RemoteConnection | undefined {
    for (const connection of this.connections) {
      if (connection.id === connectionId) return connection
    }
    return undefined
  }

  handleFrame(connection: RemoteConnection, request: RemoteRequest): void {
    if (request.type !== 'request') return
    switch (request.method) {
      case 'hello':
        this.handleHello(connection, request)
        return
      case 'pair.request':
        void this.handlePairRequest(connection, request)
        return
      case 'auth.request':
        this.handleAuthRequest(connection, request)
        return
      default:
        void this.deps.router.handle(connection, request)
    }
  }

  handleClose(connection: RemoteConnection, reason: string, code: number): void {
    this.connections.delete(connection)
    this.deps.pairing.handleConnectionClosed(connection)
    this.deps.onConnectionClosed?.(connection)
    // 关闭前 state 已置 closed，只能用 wasAuthenticated 判断；未认证就断开也要留痕，否则掉线排查无从下手。
    const who = connection.deviceName ?? connection.deviceId ?? connection.ip
    if (connection.wasAuthenticated) this.deps.log('info', `Session closed for ${who} (${reason}, code ${code}).`)
    else this.deps.log('info', `Connection from ${connection.ip} closed before authentication (${reason}, code ${code}).`)
    this.deps.onSessionChange?.()
  }

  /** 按 Scope 过滤广播；无内容权限的设备收不到正文事件（§8.2）。 */
  broadcast(event: RemoteEventName, data: unknown, scope: RemoteScope | null): void {
    const entry = this.deps.bridge.publish(event, data, scope)
    for (const connection of [...this.connections]) {
      if (!connection.isAuthenticated) continue
      if (scope !== null && !connection.hasScope(scope)) continue
      connection.sendEvent(entry, this.deps.bridge.streamId)
    }
  }

  sendTo(connection: RemoteConnection, event: RemoteEventName, data: unknown, scope: RemoteScope | null): void {
    const entry = this.deps.bridge.publish(event, data, scope)
    connection.sendEvent(entry, this.deps.bridge.streamId)
  }

  sendError(connection: RemoteConnection, requestId: string, error: RemoteProtocolError): void {
    connection.sendResponse(requestId, false, { error: { code: error.code, message: error.message } })
  }

  private handleHello(connection: RemoteConnection, request: RemoteRequest): void {
    if (connection.isAuthenticated) {
      this.sendError(connection, request.requestId, new RemoteProtocolError('PROTOCOL_VIOLATION', 'hello is only valid before authentication.'))
      return
    }
    const parsed = helloParamsSchema.safeParse(request.params ?? {})
    if (!parsed.success) {
      this.sendError(connection, request.requestId, new RemoteProtocolError('INVALID_PARAMS', 'Unsupported hello payload.'))
      return
    }
    const challenge = this.deps.sessions.issueChallenge(connection)
    connection.sendResponse(request.requestId, true, {
      data: {
        streamId: this.deps.bridge.streamId,
        serverTime: this.now(),
        hostId: this.deps.hostId,
        challenge: challenge.challenge,
        sessionId: connection.handshakeSessionId,
        expiresAt: challenge.expiresAt,
        authMode: parsed.data.deviceId ? 'device' : 'pairing',
      },
    })
  }

  private async handlePairRequest(connection: RemoteConnection, request: RemoteRequest): Promise<void> {
    if (connection.isAuthenticated) {
      this.sendError(connection, request.requestId, new RemoteProtocolError('CONFLICT', 'This connection is already authenticated.'))
      return
    }
    const parsed = pairRequestParamsSchema.safeParse(request.params ?? {})
    if (!parsed.success) {
      this.sendError(connection, request.requestId, new RemoteProtocolError('INVALID_PARAMS', 'Pairing payload is invalid.'))
      return
    }
    const result = await this.deps.pairing.handlePairRequest(connection, parsed.data)
    if (!result.ok) {
      // 二维码过期/无效时手机侧只会拿到 AUTH_FAILED，桌面端原本连一条痕迹都没有：
      // 用户看到的就是「扫码了电脑没反应」，所以这里必须留一行日志。
      this.deps.log('warn', `Pairing request from ${connection.ip} rejected: ${result.message}`)
      this.sendError(connection, request.requestId, new RemoteProtocolError(result.code, result.message))
      return
    }
    connection.sendResponse(request.requestId, true, { data: { requestId: result.requestId, pending: true } })
  }

  private handleAuthRequest(connection: RemoteConnection, request: RemoteRequest): void {
    if (connection.isAuthenticated) {
      this.sendError(connection, request.requestId, new RemoteProtocolError('CONFLICT', 'This connection is already authenticated.'))
      return
    }
    if (this.isAuthRateLimited(connection.ip)) {
      this.deps.log('warn', `Authentication rate limit hit for ${connection.ip}.`)
      connection.close('authentication rate limited')
      return
    }
    const parsed = authRequestParamsSchema.safeParse(request.params ?? {})
    if (!parsed.success) {
      this.sendError(connection, request.requestId, new RemoteProtocolError('INVALID_PARAMS', 'Auth payload is invalid.'))
      return
    }
    const device = this.deps.registry.find(parsed.data.deviceId)
    if (!device || device.revokedAt) {
      this.recordAuthFailure(connection.ip)
      this.sendError(connection, request.requestId, new RemoteProtocolError('AUTH_FAILED', 'Unknown or revoked device.'))
      return
    }
    const verified = this.deps.sessions.verifyAuthentication({
      hostId: this.deps.hostId,
      connection,
      device,
      signatureBase64Url: parsed.data.signature,
    })
    if (!verified) {
      this.recordAuthFailure(connection.ip)
      this.sendError(connection, request.requestId, new RemoteProtocolError('AUTH_FAILED', 'Signature verification failed.'))
      return
    }
    this.deps.sessions.bindSession(connection, device, device.scopes)
    this.deps.registry.touch(device.deviceId, connection.ip, this.now())
    connection.sendResponse(request.requestId, true, {
      data: {
        ok: true,
        device: { deviceId: device.deviceId, name: device.name, platform: device.platform },
        scopes: device.scopes,
        streamId: this.deps.bridge.streamId,
        serverTime: this.now(),
      },
    })
    this.sendTo(
      connection,
      'connection.ready',
      {
        streamId: this.deps.bridge.streamId,
        serverTime: this.now(),
        deviceId: device.deviceId,
      },
      null,
    )
    this.deps.log('info', `Device authenticated: ${device.name}.`)
    this.deps.onSessionChange?.()
  }

  /** 只统计验签失败（未知/撤销设备、签名错误）：正常认证不消耗额度，避免合法设备被自己挤掉。 */
  private isAuthRateLimited(ip: string): boolean {
    const window = this.authFailures.get(ip)
    if (!window) return false
    if (this.now() - window.start >= AUTH_FAILURE_WINDOW_MS) {
      this.authFailures.delete(ip)
      return false
    }
    return window.count >= AUTH_FAILURE_LIMIT_PER_MINUTE
  }

  private recordAuthFailure(ip: string): void {
    const now = this.now()
    const window = this.authFailures.get(ip)
    if (!window || now - window.start >= AUTH_FAILURE_WINDOW_MS) {
      this.authFailures.set(ip, { start: now, count: 1 })
      return
    }
    window.count += 1
  }

  private cleanup(): void {
    const now = this.now()
    for (const connection of [...this.connections]) {
      if (!connection.isAuthenticated) {
        if (now - connection.connectedAt > AUTH_CHALLENGE_TTL_MS * 6) connection.close('handshake timeout')
        continue
      }
      // 这里只处理会话生命周期；链路存活由 connection.heartbeat() 依据 pong/ping 判定，
      // 不能再用应用层请求间隔，否则纯收流的手机每 2.5 分钟就会被误杀。
      const idleMs = now - connection.lastActivityAt
      const ageMs = now - connection.connectedAt
      if (idleMs > SESSION_IDLE_TIMEOUT_MS) connection.close('session idle timeout', REMOTE_CLOSE_CODES.sessionIdle)
      else if (ageMs > SESSION_MAX_DURATION_MS) connection.close('session max duration reached', REMOTE_CLOSE_CODES.sessionExpired)
    }
    this.deps.pairing.expire(now)
  }
}
