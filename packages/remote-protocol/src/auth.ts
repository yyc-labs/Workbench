const AUTH_PURPOSE = 'workbench-remote-auth/v1'
const encoder = new TextEncoder()

export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function u16be(value: number): Uint8Array {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff])
}

function lengthPrefixed(bytes: Uint8Array): Uint8Array {
  return concatBytes(u16be(bytes.length), bytes)
}

/**
 * 用途区分签名消息（§7.5）：purpose | 0x00 | len(hostId) | hostId | len(sessionId) | sessionId |
 * len(deviceId) | deviceId | len(challenge) | challenge。字段顺序固定，不拼 JSON。
 */
export function buildAuthPayload(input: { hostId: string; sessionId: string; deviceId: string; challenge: Uint8Array }): Uint8Array {
  return concatBytes(encoder.encode(AUTH_PURPOSE), new Uint8Array([0x00]), lengthPrefixed(encoder.encode(input.hostId)), lengthPrefixed(encoder.encode(input.sessionId)), lengthPrefixed(encoder.encode(input.deviceId)), lengthPrefixed(input.challenge))
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * 双端验证码：sha256(spki | devicePublicKey | nonce) 的 base64 表示，取前 6 个字母数字并大写。
 * 两个实现必须共用本函数，避免两端编码差异（§5）。
 */
export async function derivePairingCode(input: { spki: string; devicePublicKey: string; nonce: string }): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${input.spki}|${input.devicePublicKey}|${input.nonce}`))
  let binary = ''
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte)
  return btoa(binary)
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 6)
    .toUpperCase()
}

export function randomNonce(bytes = 32): string {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  return toBase64Url(buffer)
}
