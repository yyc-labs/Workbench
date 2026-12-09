import { createPublicKey, verify as verifySignature } from 'node:crypto'
import { AUTH_CHALLENGE_TTL_MS, buildAuthPayload, fromBase64Url, type RemoteScope } from '../../../../../../packages/remote-protocol/src'
import type { RemoteTrustedDevice } from '../../../../shared/remoteGateway/types'
import type { RemoteConnection } from '../gateway/connection'

export class SessionManager {
  private readonly now: () => number

  constructor(options?: { now?: () => number }) {
    this.now = options?.now ?? Date.now
  }

  issueChallenge(connection: RemoteConnection): { challenge: string; expiresAt: number } {
    const value = crypto.getRandomValues(new Uint8Array(32))
    const expiresAt = this.now() + AUTH_CHALLENGE_TTL_MS
    connection.challenge = { value, expiresAt }
    return { challenge: toBase64UrlForNode(value), expiresAt }
  }

  verifyAuthentication(input: { hostId: string; connection: RemoteConnection; device: RemoteTrustedDevice; signatureBase64Url: string }): boolean {
    const challenge = input.connection.challenge
    if (!challenge) return false
    const { connection } = input
    if (this.now() > challenge.expiresAt) {
      connection.challenge = null
      return false
    }
    // challenge 单次消费：无论验签成败都作废。
    connection.challenge = null
    const payload = buildAuthPayload({
      hostId: input.hostId,
      sessionId: connection.handshakeSessionId,
      deviceId: input.device.deviceId,
      challenge: challenge.value,
    })
    try {
      const publicKey = createPublicKey({ key: Buffer.from(fromBase64Url(input.device.publicKeySpki)), format: 'der', type: 'spki' })
      return verifySignature('sha256', payload, { key: publicKey, dsaEncoding: 'der' }, fromBase64Url(input.signatureBase64Url))
    } catch {
      return false
    }
  }

  bindSession(connection: RemoteConnection, device: RemoteTrustedDevice, scopes: RemoteScope[]): void {
    connection.state = 'authenticated'
    connection.deviceId = device.deviceId
    connection.deviceName = device.name
    connection.platform = device.platform
    connection.scopes = [...scopes]
    connection.challenge = null
  }
}

function toBase64UrlForNode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}
