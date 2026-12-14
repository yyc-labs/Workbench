import { z } from 'zod'
import { REMOTE_ERROR_CODES } from './errors'
import { PROTOCOL_VERSION } from './limits'

export const remoteRequestSchema = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  type: z.literal('request'),
  requestId: z.string().min(1).max(128),
  /** 连接内单调递增；重连重置。 */
  seq: z.number().int().positive(),
  method: z.string().min(1).max(64),
  params: z.unknown(),
})

export const remoteResponseSchema = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  type: z.literal('response'),
  requestId: z.string().min(1).max(128),
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z
    .strictObject({
      code: z.enum(REMOTE_ERROR_CODES),
      message: z.string(),
    })
    .optional(),
})

export const remoteEventSchema = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  type: z.literal('event'),
  event: z.string().min(1).max(64),
  /** 网关进程事件流标识；变化即需要全量重同步。 */
  streamId: z.string().min(1).max(64),
  seq: z.number().int().positive(),
  ts: z.number().int().nonnegative(),
  data: z.unknown(),
})

export const remoteEnvelopeSchema = z.discriminatedUnion('type', [remoteRequestSchema, remoteResponseSchema, remoteEventSchema])

export type RemoteRequest = z.infer<typeof remoteRequestSchema>
export type RemoteResponse = z.infer<typeof remoteResponseSchema>
export type RemoteEvent = z.infer<typeof remoteEventSchema>
export type RemoteEnvelope = z.infer<typeof remoteEnvelopeSchema>

export type ParseFrameResult = { ok: true; envelope: RemoteEnvelope } | { ok: false; code: 'PAYLOAD_TOO_LARGE' | 'PROTOCOL_VIOLATION' | 'UPGRADE_REQUIRED'; message: string; clientVersion?: number }

export function parseRemoteFrame(text: string, maxBytes: number): ParseFrameResult {
  if (text.length > maxBytes) {
    return { ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'Frame exceeds the size limit.' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, code: 'PROTOCOL_VIOLATION', message: 'Frame is not valid JSON.' }
  }
  // 旧客户端要能收到明确的升级信号：版本不匹配单独返回 UPGRADE_REQUIRED，
  // 让网关用专用关闭码断开，而不是笼统的协议违规。
  const rawVersion = (raw as { v?: unknown } | null)?.v
  if (typeof rawVersion === 'number' && rawVersion !== PROTOCOL_VERSION) {
    return { ok: false, code: 'UPGRADE_REQUIRED', message: `Protocol v${rawVersion} is no longer supported; upgrade the app.`, clientVersion: rawVersion }
  }
  const parsed = remoteEnvelopeSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, code: 'PROTOCOL_VIOLATION', message: 'Frame does not match the protocol.' }
  }
  return { ok: true, envelope: parsed.data }
}
