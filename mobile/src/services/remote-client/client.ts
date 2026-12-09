import { buildAuthPayload, fromBase64Url, type PairingPayload, PROTOCOL_VERSION, parseRemoteFrame, type RemoteEvent, type RemoteRequest, type RemoteResponse, toBase64Url } from 'workbench-remote-protocol'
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

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000]
const PAIRING_TIMEOUT_MS = 180_000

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

  async connect(link: SavedHostLink): Promise<void> {
    this.desired = true
    this.lastLink = link
    this.hostId = link.hostId
    await this.ensureDeviceKey()
    this.setStatus('connecting')
    const token = ++this.currentToken
    this.createReadyPromise(20_000)
    try {
      await this.transport.connect({
        url: `wss://${link.ip}:${link.port}/ws`,
        spkiSha256: link.spki,
        expectedIp: link.ip,
      })
      if (token !== this.currentToken) throw new Error('Connection was superseded.')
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
      await this.transport.disconnect().catch(() => undefined)
      const callError = error instanceof Error ? error : new Error(String(error))
      this.setStatus('error', (callError as { code?: string }).code, callError.message)
      throw error
    }
  }

  disconnect(): void {
    this.desired = false
    this.currentToken += 1
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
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
        v: 1 as const,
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
      void this.transport.send(JSON.stringify(request)).catch((error) => {
        window.clearTimeout(timer)
        this.pending.delete(requestId)
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  private handleFrame(frame: string): void {
    const parsed = parseRemoteFrame(frame, 256 * 1024)
    if (!parsed.ok) return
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

  private handleClosed(_code: number, reason: string): void {
    this.rejectPending(new RemoteCallError('SESSION_EXPIRED', reason || 'Connection closed.'))
    this.readyReceived?.reject(new Error(reason || 'Connection closed.'))
    if (!this.desired || !this.lastLink) {
      this.setStatus('disconnected')
      return
    }
    this.scheduleReconnect(reason)
  }

  private scheduleReconnect(reason: string): void {
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)]
    this.reconnectAttempt += 1
    this.setStatus('connecting', undefined, reason)
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = window.setTimeout(() => {
      const link = this.lastLink
      if (!link || !this.desired) return
      void this.connect(link).catch(() => undefined)
    }, delay)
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
    for (const listener of this.statusListeners) listener({ status, errorCode, message, latencyMs: this.latencyMs })
  }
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
