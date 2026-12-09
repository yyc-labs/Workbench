import { fromBase64Url, toBase64Url } from 'workbench-remote-protocol'
import { addPluginListener, isNativeRuntime, type PluginClosedEvent, type PluginListenerHandle, type PluginMessageEvent, WorkbenchNetwork } from './workbenchNetwork'

export type NetworkTransport = {
  connect: (options: { url: string; spkiSha256: string; expectedIp: string }) => Promise<void>
  disconnect: () => Promise<void>
  send: (frame: string) => Promise<void>
  signChallenge: (payloadBase64Url: string) => Promise<string>
  ensureDeviceKey: () => Promise<{ spki: string; hardwareBacked: boolean }>
  scanPairingQr: () => Promise<string>
  getDatabasePassphrase: () => Promise<string>
  getDatabaseFileSizes: () => Promise<{ db: number; wal: number; shm: number }>
  onMessage: (callback: (frame: string) => void) => () => void
  onClosed: (callback: (code: number, reason: string) => void) => () => void
}

class NativeTransport implements NetworkTransport {
  private readonly messageSubs = new Set<(frame: string) => void>()
  private readonly closedSubs = new Set<(code: number, reason: string) => void>()
  private handles: PluginListenerHandle[] = []
  private listening = false

  private async ensureListeners(): Promise<void> {
    if (this.listening) return
    this.listening = true
    this.handles.push(
      await addPluginListener<PluginMessageEvent>('message', (payload) => {
        for (const callback of this.messageSubs) callback(payload.frame)
      }),
    )
    this.handles.push(
      await addPluginListener<PluginClosedEvent>('closed', (payload) => {
        for (const callback of this.closedSubs) callback(payload.code, payload.reason)
      }),
    )
  }

  async connect(options: { url: string; spkiSha256: string; expectedIp: string }): Promise<void> {
    await this.ensureListeners()
    await WorkbenchNetwork.connect(options)
  }

  disconnect(): Promise<void> {
    return WorkbenchNetwork.disconnect()
  }

  send(frame: string): Promise<void> {
    return WorkbenchNetwork.send({ frame })
  }

  async signChallenge(payloadBase64Url: string): Promise<string> {
    const result = await WorkbenchNetwork.signChallenge({ payload: payloadBase64Url })
    return result.signature
  }

  ensureDeviceKey(): Promise<{ spki: string; hardwareBacked: boolean }> {
    return WorkbenchNetwork.ensureDeviceKey()
  }

  async scanPairingQr(): Promise<string> {
    const result = await WorkbenchNetwork.scanPairingQr()
    return result.payload
  }

  async getDatabasePassphrase(): Promise<string> {
    const result = await WorkbenchNetwork.getDatabasePassphrase()
    return result.passphrase
  }

  getDatabaseFileSizes(): Promise<{ db: number; wal: number; shm: number }> {
    return WorkbenchNetwork.getDatabaseFileSizes()
  }

  onMessage(callback: (frame: string) => void): () => void {
    this.messageSubs.add(callback)
    return () => this.messageSubs.delete(callback)
  }

  onClosed(callback: (code: number, reason: string) => void): () => void {
    this.closedSubs.add(callback)
    return () => this.closedSubs.delete(callback)
  }
}

const WEB_KEY_STORAGE = 'workbenchRemote.webDeviceKey'

function encodeSpki(publicKey: CryptoKey): Promise<string> {
  return crypto.subtle.exportKey('spki', publicKey).then((der) => toBase64Url(new Uint8Array(der)))
}

function stripLeadingZeros(bytes: Uint8Array): Uint8Array {
  let index = 0
  while (index < bytes.length - 1 && bytes[index] === 0) index += 1
  return bytes.slice(index)
}

function wrapInteger(bytes: Uint8Array): number[] {
  const trimmed = stripLeadingZeros(bytes)
  if (trimmed[0] & 0x80) return [0x02, trimmed.length + 1, 0x00, ...trimmed]
  return [0x02, trimmed.length, ...trimmed]
}

/** WebCrypto 的 ECDSA 输出是 r||s；签名消息按 DER 编码发送。 */
function rawSignatureToDer(raw: Uint8Array): Uint8Array {
  const r = raw.slice(0, 32)
  const s = raw.slice(32)
  const rEncoded = wrapInteger(r)
  const sEncoded = wrapInteger(s)
  return new Uint8Array([0x30, rEncoded.length + sEncoded.length, ...rEncoded, ...sEncoded])
}

/**
 * 浏览器调试用回退：没有 TLS Pinning 与原生密钥区，不能用于生产；
 * 自签证书在浏览器里也会被拒绝，仅用于本地开发联调。
 */
class WebTransport implements NetworkTransport {
  private socket: WebSocket | null = null
  private readonly messageSubs = new Set<(frame: string) => void>()
  private readonly closedSubs = new Set<(code: number, reason: string) => void>()
  private privateJwk: JsonWebKey | null = null

  connect(options: { url: string; spkiSha256: string; expectedIp: string }): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(options.url)
      this.socket = socket
      socket.onopen = () => resolve()
      socket.onerror = () => reject(new Error('tls_pinning_unavailable_in_browser'))
      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') return
        for (const callback of this.messageSubs) callback(event.data)
      }
      socket.onclose = (event) => {
        for (const callback of this.closedSubs) callback(event.code, event.reason)
      }
    })
  }

  disconnect(): Promise<void> {
    this.socket?.close(1000, 'client disconnect')
    this.socket = null
    return Promise.resolve()
  }

  send(frame: string): Promise<void> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('socket_not_open'))
    this.socket.send(frame)
    return Promise.resolve()
  }

  async ensureDeviceKey(): Promise<{ spki: string; hardwareBacked: boolean }> {
    const stored = localStorage.getItem(WEB_KEY_STORAGE)
    if (stored) {
      const jwk = JSON.parse(stored) as JsonWebKey
      this.privateJwk = jwk
      const publicKey = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])
      return { spki: await encodeSpki(publicKey), hardwareBacked: false }
    }
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
    this.privateJwk = jwk
    localStorage.setItem(WEB_KEY_STORAGE, JSON.stringify(jwk))
    return { spki: await encodeSpki(pair.publicKey), hardwareBacked: false }
  }

  async signChallenge(payloadBase64Url: string): Promise<string> {
    if (!this.privateJwk) await this.ensureDeviceKey()
    if (!this.privateJwk) throw new Error('device_key_missing')
    const key = await crypto.subtle.importKey('jwk', this.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64Url(payloadBase64Url) as unknown as BufferSource)
    return toBase64Url(rawSignatureToDer(new Uint8Array(signature)))
  }

  scanPairingQr(): Promise<string> {
    return Promise.reject(new Error('qr_scan_requires_native_app'))
  }

  getDatabasePassphrase(): Promise<string> {
    const key = 'workbenchRemote.dbPassphrase'
    const existing = localStorage.getItem(key)
    if (existing) return Promise.resolve(existing)
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const passphrase = toBase64Url(bytes)
    localStorage.setItem(key, passphrase)
    return Promise.resolve(passphrase)
  }

  getDatabaseFileSizes(): Promise<{ db: number; wal: number; shm: number }> {
    return Promise.resolve({ db: 0, wal: 0, shm: 0 })
  }

  onMessage(callback: (frame: string) => void): () => void {
    this.messageSubs.add(callback)
    return () => this.messageSubs.delete(callback)
  }

  onClosed(callback: (code: number, reason: string) => void): () => void {
    this.closedSubs.add(callback)
    return () => this.closedSubs.delete(callback)
  }
}

export function createTransport(): NetworkTransport {
  return isNativeRuntime() ? new NativeTransport() : new WebTransport()
}
