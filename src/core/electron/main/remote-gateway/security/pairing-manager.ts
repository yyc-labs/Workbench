import { derivePairingCode, encodePairingPayload, PROTOCOL_VERSION, type PairingPayload, type RemoteScope, randomNonce } from '../../../../../../packages/remote-protocol/src'
import type { RemotePairingAddress, RemotePendingPairing, RemoteTrustedDevice } from '../../../../shared/remoteGateway/types'
import type { RemoteConnection } from '../gateway/connection'
import type { DeviceRegistry } from '../storage/devices'
import type { SessionManager } from './session-manager'

export interface PairingManagerOptions {
  hostId: string
  spkiFingerprint: string
  registry: DeviceRegistry
  sessions: SessionManager
  now?: () => number
  onPending?: (pairing: RemotePendingPairing) => void
  onResolved?: (requestId: string, approved: boolean) => void
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

type PendingRecord = {
  view: RemotePendingPairing
  connection: RemoteConnection
  devicePublicKeySpki: string
  expiresAt: number
}

const PAIRING_TTL_MS = 120_000

export class PairingManager {
  private readonly options: PairingManagerOptions
  private readonly now: () => number
  private nonce: { value: string; expiresAt: number } | null = null
  private pending: PendingRecord | null = null
  private addresses: RemotePairingAddress[] = []

  constructor(options: PairingManagerOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  setAddresses(addresses: RemotePairingAddress[]): void {
    this.addresses = addresses
  }

  getPending(): RemotePendingPairing | null {
    if (this.pending && this.pending.expiresAt > this.now()) return this.pending.view
    return null
  }

  createPairingPayload(input?: { refresh?: boolean }): { payload: string; nonce: string; expiresAt: number } | null {
    if (!input?.refresh && this.nonce && this.nonce.expiresAt > this.now()) {
      return { payload: this.buildPayload(this.nonce.value, this.nonce.expiresAt), nonce: this.nonce.value, expiresAt: this.nonce.expiresAt }
    }
    const value = randomNonce()
    const expiresAt = this.now() + PAIRING_TTL_MS
    this.nonce = { value, expiresAt }
    return { payload: this.buildPayload(value, expiresAt), nonce: value, expiresAt }
  }

  async handlePairRequest(
    connection: RemoteConnection,
    params: {
      nonce: string
      deviceId: string
      deviceName: string
      platform: 'android' | 'ios'
      devicePublicKeySpki: string
      hardwareBacked?: boolean
    },
  ): Promise<{ ok: true; requestId: string } | { ok: false; code: 'AUTH_FAILED' | 'CONFLICT'; message: string }> {
    const nonce = this.nonce
    if (!nonce || nonce.value !== params.nonce || nonce.expiresAt <= this.now()) {
      return { ok: false, code: 'AUTH_FAILED', message: 'Pairing code is invalid or expired.' }
    }
    // nonce 一次性：接受请求即作废，重放/二次配对直接失败。
    this.nonce = null

    if (this.pending && this.pending.expiresAt > this.now() && this.pending.connection !== connection) {
      this.reject(this.pending.view.requestId, 'superseded')
    }

    const verificationCode = await derivePairingCode({
      spki: this.options.spkiFingerprint,
      devicePublicKey: params.devicePublicKeySpki,
      nonce: params.nonce,
    })
    const requestId = crypto.randomUUID()
    const view: RemotePendingPairing = {
      requestId,
      deviceId: params.deviceId,
      deviceName: params.deviceName,
      platform: params.platform,
      verificationCode,
      devicePublicKeySpki: params.devicePublicKeySpki,
      hardwareBacked: params.hardwareBacked,
      createdAt: this.now(),
      expiresAt: this.now() + PAIRING_TTL_MS,
    }
    this.pending = {
      view,
      connection,
      devicePublicKeySpki: params.devicePublicKeySpki,
      expiresAt: view.expiresAt,
    }
    this.options.onPending?.(view)
    this.options.log?.('info', `Pairing request from ${params.deviceName} (${params.platform}).`)
    connection.sendJson({
      v: PROTOCOL_VERSION,
      type: 'event',
      event: 'pairing.pending',
      streamId: 'pairing',
      seq: 1,
      ts: this.now(),
      data: { requestId, expiresAt: view.expiresAt, deviceName: view.deviceName, verificationCode },
    })
    return { ok: true, requestId }
  }

  approve(requestId: string, scopes: RemoteScope[]): { device: RemoteTrustedDevice; connection: RemoteConnection; scopes: RemoteScope[] } | null {
    const pending = this.pending
    if (!pending || pending.view.requestId !== requestId || pending.expiresAt <= this.now()) return null
    this.pending = null
    const device: RemoteTrustedDevice = {
      deviceId: pending.view.deviceId,
      name: pending.view.deviceName,
      platform: pending.view.platform,
      publicKeySpki: pending.devicePublicKeySpki,
      scopes,
      pairedAt: this.now(),
      lastSeenAt: this.now(),
      lastIp: pending.connection.ip,
      hardwareBacked: pending.view.hardwareBacked,
    }
    this.options.registry.add(device)
    this.options.sessions.bindSession(pending.connection, device, scopes)
    this.options.onResolved?.(requestId, true)
    this.options.log?.('info', `Approved pairing for ${device.name}.`)
    return { device, connection: pending.connection, scopes }
  }

  reject(requestId: string, reason?: string): boolean {
    const pending = this.pending
    if (!pending || pending.view.requestId !== requestId) return false
    this.pending = null
    pending.connection.sendJson({
      v: PROTOCOL_VERSION,
      type: 'event',
      event: 'pairing.rejected',
      streamId: 'pairing',
      seq: 1,
      ts: this.now(),
      data: { reason },
    })
    this.options.onResolved?.(requestId, false)
    return true
  }

  handleConnectionClosed(connection: RemoteConnection): void {
    if (this.pending?.connection === connection) {
      const requestId = this.pending.view.requestId
      this.pending = null
      this.options.onResolved?.(requestId, false)
    }
  }

  expire(now: number): void {
    if (this.pending && this.pending.expiresAt <= now) {
      const requestId = this.pending.view.requestId
      this.pending.connection.sendJson({
        v: PROTOCOL_VERSION,
        type: 'event',
        event: 'pairing.rejected',
        streamId: 'pairing',
        seq: 1,
        ts: now,
        data: { reason: 'expired' },
      })
      this.pending = null
      this.options.onResolved?.(requestId, false)
    }
    if (this.nonce && this.nonce.expiresAt <= now) this.nonce = null
  }

  private buildPayload(nonce: string, expiresAt: number): string {
    const payload: PairingPayload = {
      v: PROTOCOL_VERSION,
      hostId: this.options.hostId,
      addr: this.addresses.length > 0 ? this.addresses : [{ ip: '127.0.0.1', port: 0 }],
      spki: this.options.spkiFingerprint,
      nonce,
      exp: expiresAt,
    }
    return encodePairingPayload(payload)
  }
}
