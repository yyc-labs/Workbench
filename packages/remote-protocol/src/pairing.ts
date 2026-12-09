import { z } from 'zod'
import { PROTOCOL_VERSION } from './limits'

export const pairingAddressSchema = z.strictObject({
  ip: z.string().min(1).max(45),
  port: z.number().int().min(1).max(65535),
})

export const pairingPayloadSchema = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  hostId: z.string().min(1).max(64),
  addr: z.array(pairingAddressSchema).min(1).max(8),
  /** base64url(sha256(SPKI DER)) */
  spki: z.string().min(16).max(128),
  nonce: z.string().min(16).max(128),
  /** 绝对过期时间（毫秒时间戳）。 */
  exp: z.number().int().positive(),
})

export type PairingPayload = z.infer<typeof pairingPayloadSchema>

export function encodePairingPayload(payload: PairingPayload): string {
  return JSON.stringify(payload)
}

export function parsePairingPayload(text: string): PairingPayload | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = pairingPayloadSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function isPairingPayloadExpired(payload: PairingPayload, now: number): boolean {
  return payload.exp <= now
}
