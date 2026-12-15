import { buildAuthPayload, fromBase64Url, type PairingPayload, PROTOCOL_VERSION, parseRemoteFrame, REMOTE_CLOSE_CODES, type RemoteEvent, type RemoteRequest, type RemoteResponse, toBase64Url } from 'workbench-remote-protocol'
import { createUuid } from '../../lib/uuid'
import { createTransport, type NetworkTransport } from '../../native/transport'

export type ClientStatus = 'disconnected' | 'connecting' | 'authenticating' | 'ready' | 'error'

export type SavedHostLink = {
  hostId: string
  spki: string
  ip: string
  port: number
  deviceId: string
  deviceName: string
  platform: 'android' | 'ios' | 'web'
  hostName?: string
  pairedAt: number
  lastConnectedAt?: number
}

export type ClientStatusInfo = {
  status: ClientStatus
  errorCode?: string
  message?: string
  latencyMs?: number
}

export class RemoteCallError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RemoteCallError'
    this.code = code
  }
}

type PendingCall = {
  resolve: (data: unknown) => void
  reject: (error: Error) => void
  timer: number
}

/** 单个响应帧上限：与网关发送队列上限一致，容纳会话列表等大索引响应。 */
const RESPONSE_FRAME_MAX_BYTES = 1024 * 1024

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000]
const PAIRING_TIMEOUT_MS = 180_000
/** 回前台探活：系统挂起后可能收不到 closed 事件，状态还停在 ready，短超时用来判定僵尸连接。 */
const PROBE_TIMEOUT_MS = 5_000
/** 前台空闲保活：WebView 可能收不到 closed 事件，定时探活直到发现僵尸连接为止。 */
const LIVENESS_INTERVAL_MS = 30_000
/** 网关按连接限制 20 帧/秒；客户端主动压到 12 帧/秒留余量，避免分页等突发把连接打成限流。 */
const OUTBOUND_FRAMES_PER_SECOND = 12

export class RemoteClient {
  private readonly transport: NetworkTransport = createTransport()
  private readonly eventListeners = new Set<(event: RemoteEvent) => void>()
  private readonly statusListeners = new Set<(info: ClientStatusInfo) => void>()
  private readonly pending = new Map<string, PendingCall>()
  private status: ClientStatus = 'disconnected'
  private desired = false
  private seq = 0
  private inflight = 0
  private readyReceived: { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void; settled: boolean } | null = null
  private lastCallStartedAt = 0
  private reconnectAttempt = 0
  private reconnectTimer: number | null = null
  private currentToken = 0
  private probing = false
  private livenessTimer: number | null = null
  /** 出站节流：滚动的发送时间戳 + 串行队列，保证帧按发起顺序（seq 单调）离开。 */
  private sendTimestamps: number[] = []
  private sendChain: Promise<unknown> = Promise.resolve()
  /** 认证被拒或收到必须人工处理的关闭码后置位：不再自动重连，直到用户显式重连。 */
  private retrySuppressed = false

  lastSeq = 0
  streamId = ''
  serverTime = 0
  hostId = ''
  latencyMs = 0
  lastLink: SavedHostLink | null = null
  deviceInfo: { spki: string; hardwareBacked: boolean } | null = null
  scopes: string[] = []

  constructor() {
    this.transport.onMessage((frame) => this.handleFrame(frame))
    this.transport.onClosed((code, reason) => this.handleClosed(code, reason))
  }

  get deviceName(): string {
    return this.lastLink?.deviceName ?? defaultDeviceName()
  }

  get platform(): 'android' | 'ios' | 'web' {
    return this.lastLink?.platform ?? defaultPlatform()
  }

  onEvent(callback: (event: RemoteEvent) => void): () => void {
    this.eventListeners.add(callback)
    return () => this.eventListeners.delete(callback)
  }

  onStatus(callback: (info: ClientStatusInfo) => void): () => void {
    this.statusListeners.add(callback)
    return () => this.statusListeners.delete(callback)
  }

  getStatus(): ClientStatusInfo {
    return { status: this.status, latencyMs: this.latencyMs }
  }

  async ensureDeviceKey(): Promise<{ spki: string; hardwareBacked: boolean }> {
    if (!this.deviceInfo) this.deviceInfo = await this.transport.ensureDeviceKey()
    return this.deviceInfo
  }

  scanPairingQr(): Promise<string> {
    return this.transport.scanPairingQr()
  }

  /** 首次配对：按二维码候选地址逐个尝试，成功后返回可持久化的主机链接。 */
  async pair(payload: PairingPayload, existingDeviceId?: string): Promise<SavedHostLink> {
    const key = await this.ensureDeviceKey()
    const deviceId = existingDeviceId ?? (await loadOrCreateDeviceId())
    const deviceName = defaultDeviceName()
    const platform = defaultPlatform()
    let lastError: Error = new Error('No reachable address in the pairing payload.')
    for (const address of payload.addr) {
      try {
        this.desired = true
        this.setStatus('connecting')
        const token = ++this.currentToken
        this.createReadyPromise(PAIRING_TIMEOUT_MS)
        await this.transport.connect({
          url: `wss://${address.ip}:${address.port}/ws`,
          spkiSha256: payload.spki,
          expectedIp: address.ip,
        })
        if (token !== this.currentToken) throw new Error('Connection was superseded.')
        this.setStatus('authenticating')
        this.hostId = payload.hostId
        await this.request('hello', { v: PROTOCOL_VERSION, deviceId, deviceName, platform })
        await this.request('pair.request', {
          nonce: payload.nonce,
          deviceId,
          deviceName,
          platform: platform === 'web' ? 'android' : platform,
          devicePublicKeySpki: key.spki,
          hardwareBacked: key.hardwareBacked,
        })
        const approved = await this.waitForPairApproval(PAIRING_TIMEOUT_MS)
        await this.ready
        const link: SavedHostLink = {
          hostId: payload.hostId,
          spki: payload.spki,
          ip: address.ip,
          port: address.port,
          deviceId,
          deviceName,
          platform,
          pairedAt: Date.now(),
          lastConnectedAt: Date.now(),
        }
        this.hostId = approved.hostId
        this.scopes = approved.scopes
        this.lastLink = link
        this.setStatus('ready')
        return link
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await this.transport.disconnect().catch(() => undefined)
      }
    }
    this.desired = false
    this.setStatus('error', undefined, lastError.message)
    throw lastError
  }

  async connect(link: SavedHostLink, options?: { auto?: boolean }): Promise<void> {
    this.desired = true
    this.retrySuppressed = false
    this.lastLink = link
    this.hostId = link.hostId
    await this.ensureDeviceKey()
    this.clearReconnectTimer()
    this.setStatus('connecting')
    const token = ++this.currentToken
    this.createReadyPromise(20_000)
    try {
      await this.transport.connect({
        url: `wss://${link.ip}:${link.port}/ws`,
        spkiSha256: link.spki,
        expectedIp: link.ip,
      })
      if (token !== this.currentToken) return
      this.setStatus('authenticating')
      this.lastCallStartedAt = performance.now()
      const hello = (await this.request('hello', { v: PROTOCOL_VERSION, deviceId: link.deviceId })) as {
        challenge: string
        sessionId: string
        hostId: string
        expiresAt: number
      }
      if (!hello.hostId) throw new RemoteCallError('PROTOCOL_VIOLATION', 'Missing hostId in hello response.')
      this.hostId = hello.hostId
      const payload = buildAuthPayload({
        hostId: hello.hostId,
        sessionId: hello.sessionId,
        deviceId: link.deviceId,
        challenge: fromBase64Url(hello.challenge),
      })
      const signature = await this.transport.signChallenge(toBase64Url(payload))
      const auth = (await this.request('auth.request', { deviceId: link.deviceId, signature })) as {
        scopes: string[]
      }
      this.scopes = auth.scopes ?? []
      await this.ready
      this.reconnectAttempt = 0
      this.lastLink = { ...link, lastConnectedAt: Date.now() }
      this.setStatus('ready')
    } catch (error) {
      // 已被更新的连接取代：transport 归新连接所有，不能在这里顺手断开。
      if (token !== this.currentToken) return
      const callError = error instanceof Error ? error : new Error(String(error))
      const code = (callError as { code?: string }).code
      // §12.4：认证被拒与主机密钥变更必须由用户重新配对，自动重连只会反复撞墙。
      if (code === 'AUTH_FAILED' || code === 'HOST_KEY_CHANGED' || isPinningFailure(callError)) this.retrySuppressed = true
      await this.transport.disconnect().catch(() => undefined)
      // 关闭事件可能已经安排了下一轮重连；不要再把状态覆盖回错误态。
      if (this.reconnectTimer !== null) return
      if (this.retrySuppressed) {
        this.setStatus('error', isPinningFailure(callError) ? 'HOST_KEY_CHANGED' : code, callError.message)
        throw error
      }
      // 自动重连期间（网关重启、网络抖动）失败是预期内的：继续按退避重试，别停在「连接失败」。
      if (options?.auto && this.desired && this.lastLink) {
        this.scheduleReconnect('reconnect attempt failed')
        return
      }
      this.setStatus('error', code, callError.message)
      throw error
    }
  }

  /** 回前台：有挂起的退避就提前触发；状态仍是 ready 时先探活，僵尸连接要主动重连。 */
  wake(): void {
    const link = this.lastLink
    if (!this.desired || !link) return
    if (this.retrySuppressed) return
    if (this.status === 'ready') {
      void this.probe()
      return
    }
    if (this.status === 'authenticating') return
    // 已有一轮连接在途（退避定时器为空）时不重复发起。
    if (this.status === 'connecting' && this.reconnectTimer === null) return
    this.clearReconnectTimer()
    void this.connect(link).catch(() => undefined)
  }

  /**
   * 前台探活：系统挂起期间 closed 事件可能丢失，本地状态还停在 ready。
   * 服务端有应答（哪怕是权限/参数错误）就算链路通；只有超时或发送失败才判定为僵尸连接。
   */
  private async probe(): Promise<void> {
    if (this.probing) return
    if (this.status !== 'ready') return
    this.probing = true
    try {
      await this.request('system.getStatus', {}, PROBE_TIMEOUT_MS)
    } catch (error) {
      // 服务端明确应答过（权限/参数错误）说明链路活着；只有超时与出站失败才算僵尸连接。
      if (!isLinkFailure(error)) return
      if (!this.desired || this.status !== 'ready' || this.retrySuppressed) return
      // 复用断线流程：拒绝挂起调用、清退避计时并安排重连。
      this.handleClosed(REMOTE_CLOSE_CODES.abnormal, 'liveness probe failed')
    } finally {
      this.probing = false
    }
  }

  disconnect(): void {
    this.desired = false
    this.currentToken += 1
    this.clearReconnectTimer()
    this.transport.disconnect().catch(() => undefined)
    this.rejectPending(new RemoteCallError('SESSION_EXPIRED', 'Connection closed.'))
    this.setStatus('disconnected')
  }

  async replayAfter(cursor: number): Promise<{ missed: boolean; events: RemoteEvent[] }> {
    const result = (await this.request('events.replay', { cursor, max: 500 })) as {
      missed: boolean
      events: Array<{ seq: number; ts: number; event: string; data: unknown }>
    }
    return {
      missed: result.missed,
      events: result.events.map((item) => ({
        v: PROTOCOL_VERSION,
        type: 'event' as const,
        event: item.event,
        streamId: this.streamId,
        seq: item.seq,
        ts: item.ts,
        data: item.data,
      })),
    }
  }

  request(method: string, params: unknown, timeoutMs = 20_000): Promise<unknown> {
    if (this.status === 'disconnected' || this.status === 'error') {
      return Promise.reject(new RemoteCallError('AUTH_REQUIRED', 'Not connected.'))
    }
    const requestId = createUuid()
    this.seq += 1
    const request: RemoteRequest = {
      v: PROTOCOL_VERSION,
      type: 'request',
      requestId,
      seq: this.seq,
      method,
      params,
    }
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(requestId)
        reject(new RemoteCallError('TIMEOUT', 'The desktop did not answer in time.'))
      }, timeoutMs)
      this.pending.set(requestId, { resolve, reject, timer })
      void this.enqueueSend(JSON.stringify(request)).catch((error) => {
        window.clearTimeout(timer)
        this.pending.delete(requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
        // socket 已关闭时不能只让这一次调用失败：状态要立即离开 ready 并进入重连。
        if (error instanceof RemoteCallError && error.code === 'SESSION_EXPIRED') this.markTransportLost('send failed: socket closed')
      })
    })
  }

  private enqueueSend(frame: string): Promise<void> {
    const task = this.sendChain.then(async () => {
      await this.waitForSendSlot()
      await this.transport.send(frame)
    })
    this.sendChain = task.catch(() => undefined)
    return task.catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      // 原生层在 socket 已关时直接拒绝；映射成断开语义，别把 socket_not_open 原样漏到界面。
      if (message.includes('socket_not_open') || message.includes('send_failed')) {
        throw new RemoteCallError('SESSION_EXPIRED', 'Connection closed.')
      }
      throw error instanceof Error ? error : new Error(message)
    })
  }

  private async waitForSendSlot(): Promise<void> {
    for (;;) {
      const now = performance.now()
      this.sendTimestamps = this.sendTimestamps.filter((at) => now - at < 1000)
      if (this.sendTimestamps.length < OUTBOUND_FRAMES_PER_SECOND) {
        this.sendTimestamps.push(now)
        return
      }
      const wait = Math.max(1, 1000 - (now - this.sendTimestamps[0]))
      await new Promise<void>((resolve) => window.setTimeout(resolve, wait))
    }
  }

  private handleFrame(frame: string): void {
    // 响应帧（如会话列表）可能携带成百上千条索引，256KB 不够；与服务端的发送队列上限对齐。
    // 被拒的帧必须让在途请求失败，否则调用方只能等 20s 超时，错误被吞掉后表现为“空列表”。
    const parsed = parseRemoteFrame(frame, RESPONSE_FRAME_MAX_BYTES)
    if (!parsed.ok) {
      if (parsed.code === 'PAYLOAD_TOO_LARGE') {
        this.rejectPending(new RemoteCallError('PAYLOAD_TOO_LARGE', parsed.message))
      }
      return
    }
    const envelope = parsed.envelope
    if (envelope.type === 'response') {
      this.settleResponse(envelope)
      return
    }
    if (envelope.type !== 'event') return
    if (envelope.seq > this.lastSeq) this.lastSeq = envelope.seq
    if (envelope.event === 'connection.ready') {
      this.streamId = envelope.streamId
      const data = envelope.data as { serverTime?: number }
      if (typeof data?.serverTime === 'number') this.serverTime = data.serverTime
      this.readyReceived?.resolve()
    }
    for (const listener of this.eventListeners) listener(envelope)
  }

  private settleResponse(response: RemoteResponse): void {
    const call = this.pending.get(response.requestId)
    if (!call) return
    this.pending.delete(response.requestId)
    window.clearTimeout(call.timer)
    if (this.lastCallStartedAt > 0) {
      this.latencyMs = Math.max(1, Math.round(performance.now() - this.lastCallStartedAt))
      this.lastCallStartedAt = 0
    }
    if (response.ok) {
      call.resolve(response.data)
      return
    }
    const code = response.error?.code ?? 'INTERNAL'
    call.reject(new RemoteCallError(code, response.error?.message ?? 'Remote call failed.'))
  }

  private handleClosed(code: number, reason: string): void {
    // 出站失败/探活失败已经让同一段死链进入重连流程：后续重复的关闭事件不再叠加处理。
    if (this.reconnectTimer !== null) {
      this.rejectPending(new RemoteCallError('SESSION_EXPIRED', reason || 'Connection closed.'))
      return
    }
    this.rejectPending(new RemoteCallError('SESSION_EXPIRED', reason || 'Connection closed.'))
    this.readyReceived?.reject(new Error(reason || 'Connection closed.'))
    if (!this.desired || !this.lastLink) {
      this.setStatus('disconnected')
      return
    }
    const fatal = describeFatalClose(code)
    if (fatal) {
      // 设备被撤销、主机密钥变更、协议违规：重连也不会成功，停在错误态让用户处理（§12.4）。
      this.retrySuppressed = true
      this.clearReconnectTimer()
      this.setStatus('error', fatal.errorCode, fatal.message)
      return
    }
    if (this.retrySuppressed) return
    // 服务端按会话生命周期或停机主动收尾：链路本身没问题，不需要退避。
    if (code === REMOTE_CLOSE_CODES.sessionIdle || code === REMOTE_CLOSE_CODES.sessionExpired || code === REMOTE_CLOSE_CODES.gatewayStopping) {
      this.reconnectAttempt = 0
    }
    this.scheduleReconnect(reason)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === null) return
    window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private scheduleReconnect(reason: string): void {
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)]
    this.reconnectAttempt += 1
    this.setStatus('connecting', undefined, reason)
    this.clearReconnectTimer()
    this.reconnectTimer = window.setTimeout(() => {
      const link = this.lastLink
      if (!link || !this.desired) return
      void this.connect(link, { auto: true }).catch(() => undefined)
    }, delay)
  }

  /** 出站失败说明当前 socket 已不可用：按断线处理，别让状态继续停在 ready。 */
  private markTransportLost(reason: string): void {
    if (this.status !== 'ready') return
    if (!this.desired || this.retrySuppressed) return
    this.handleClosed(REMOTE_CLOSE_CODES.abnormal, reason)
  }

  private createReadyPromise(timeoutMs: number): void {
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    const timer = window.setTimeout(() => reject(new Error('Timed out waiting for the gateway.')), timeoutMs)
    this.readyReceived = {
      promise: promise.finally(() => window.clearTimeout(timer)),
      resolve,
      reject,
      settled: false,
    }
    void promise.catch(() => undefined)
  }

  private get ready(): Promise<void> {
    return this.readyReceived?.promise ?? Promise.resolve()
  }

  private waitForPairApproval(timeoutMs: number): Promise<{ hostId: string; scopes: string[] }> {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        unsubscribe()
        reject(new RemoteCallError('AUTH_TIMEOUT', 'The desktop did not approve the pairing request in time.'))
      }, timeoutMs)
      const unsubscribe = this.onEvent((event) => {
        if (event.event === 'pairing.approved') {
          window.clearTimeout(timer)
          unsubscribe()
          const data = event.data as { scopes?: string[] }
          resolve({ hostId: this.hostId, scopes: data.scopes ?? [] })
          return
        }
        if (event.event === 'pairing.rejected') {
          window.clearTimeout(timer)
          unsubscribe()
          const data = event.data as { reason?: string }
          reject(new RemoteCallError('AUTH_FAILED', data.reason ?? 'Pairing was rejected on the desktop.'))
        }
      })
    })
  }

  private rejectPending(error: Error): void {
    for (const [id, call] of this.pending) {
      window.clearTimeout(call.timer)
      call.reject(error)
      this.pending.delete(id)
    }
  }

  private setStatus(status: ClientStatus, errorCode?: string, message?: string): void {
    this.status = status
    this.updateLivenessTimer(status === 'ready')
    for (const listener of this.statusListeners) listener({ status, errorCode, message, latencyMs: this.latencyMs })
  }

  /** ready 期间每 30s 探活一次（仅在页面可见时），后台暂停以省电。 */
  private updateLivenessTimer(active: boolean): void {
    if (active) {
      if (this.livenessTimer !== null) return
      this.livenessTimer = window.setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
        void this.probe()
      }, LIVENESS_INTERVAL_MS)
      return
    }
    if (this.livenessTimer === null) return
    window.clearInterval(this.livenessTimer)
    this.livenessTimer = null
  }
}

/** 只有超时与出站失败代表链路断开；服务端明确应答过的错误码说明连接还活着。 */
function isLinkFailure(error: unknown): boolean {
  if (error instanceof RemoteCallError) return error.code === 'TIMEOUT' || error.code === 'SESSION_EXPIRED'
  return true
}

/** 必须由用户处理的关闭：重连不会成功，停在错误态并给出可执行的提示（§12.4）。 */
function describeFatalClose(code: number): { errorCode: string; message: string } | null {
  if (code === REMOTE_CLOSE_CODES.deviceRevoked) return { errorCode: 'AUTH_FAILED', message: 'This device was removed on the desktop. Pair again to continue.' }
  if (code === REMOTE_CLOSE_CODES.hostKeyChanged) return { errorCode: 'HOST_KEY_CHANGED', message: 'The desktop security key changed. Scan the pairing code again.' }
  if (code === REMOTE_CLOSE_CODES.protocolViolation) return { errorCode: 'PROTOCOL_VIOLATION', message: 'The desktop closed the connection because of a protocol error.' }
  if (code === REMOTE_CLOSE_CODES.upgradeRequired) return { errorCode: 'UPGRADE_REQUIRED', message: 'This app version is no longer supported. Update Workbench Remote to continue.' }
  return null
}

/** 原生层在 SPKI 校验失败时这样 reject；换钥后旧指纹不再可信，重试无意义。
 *  Android 插件把超时/拒连也套了同一前缀，只有消息里带证书类失败才算真正的换钥。 */
function isPinningFailure(error: Error): boolean {
  if (!error.message.includes('TLS_PINNING_FAILED')) return false
  return /certificate|trust|sslhandshake|peerunverified/i.test(error.message)
}

function defaultPlatform(): 'android' | 'ios' | 'web' {
  const platform = (navigator.platform || '').toLowerCase()
  if (/iphone|ipad|ipod/.test(platform)) return 'ios'
  if (/android/.test(platform)) return 'android'
  return 'web'
}

function defaultDeviceName(): string {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  const android = /Android [^;]+; ([^)]+)\)/.exec(ua)
  if (android?.[1]) return android[1].trim()
  return 'Phone'
}

const DEVICE_ID_STORAGE = 'workbenchRemote.deviceId'

export async function loadOrCreateDeviceId(): Promise<string> {
  const existing = localStorage.getItem(DEVICE_ID_STORAGE)
  if (existing) return existing
  const id = createUuid()
  localStorage.setItem(DEVICE_ID_STORAGE, id)
  return id
}
