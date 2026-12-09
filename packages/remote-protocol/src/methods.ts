import { z } from 'zod'
import type { RemoteScope } from './scopes'

export const REMOTE_METHODS = [
  'hello',
  'pair.request',
  'auth.request',
  'events.replay',
  'system.getStatus',
  'project.list',
  'project.files.list',
  'project.files.read',
  'project.files.readBytes',
  'project.files.subscribe',
  'project.files.unsubscribe',
  'agent.threads.list',
  'agent.runs.status',
  'agent.threads.history',
  'agent.threads.archive',
  'agent.snapshot',
  'agent.create',
  'agent.send',
  'agent.steer',
  'agent.cancel',
  'approval.list',
  'approval.respond',
  'device.getInfo',
] as const

export type RemoteMethod = (typeof REMOTE_METHODS)[number]

export function isRemoteMethod(value: unknown): value is RemoteMethod {
  return typeof value === 'string' && (REMOTE_METHODS as readonly string[]).includes(value)
}

export const HANDSHAKE_METHODS: RemoteMethod[] = ['hello', 'pair.request', 'auth.request']

const emptyParams = z.strictObject({})

export const helloParamsSchema = z.strictObject({
  v: z.literal(1),
  deviceId: z.string().min(1).max(128).optional(),
  deviceName: z.string().min(1).max(128).optional(),
  platform: z.enum(['android', 'ios', 'web']).optional(),
})

export const pairRequestParamsSchema = z.strictObject({
  nonce: z.string().min(16).max(128),
  deviceId: z.string().min(1).max(128),
  deviceName: z.string().min(1).max(128),
  platform: z.enum(['android', 'ios']),
  /** base64url(SPKI DER) */
  devicePublicKeySpki: z.string().min(16).max(512),
  hardwareBacked: z.boolean().optional(),
})

export const authRequestParamsSchema = z.strictObject({
  deviceId: z.string().min(1).max(128),
  /** base64url(DER signature over buildAuthPayload) */
  signature: z.string().min(16).max(512),
})

export const eventsReplayParamsSchema = z.strictObject({
  cursor: z.number().int().nonnegative(),
  max: z.number().int().min(1).max(500).optional(),
})

export const projectListParamsSchema = z.strictObject({})

export const fileListParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  /** 目录相对路径（posix）；null 或省略 = 项目根。服务端不会预展开子目录。 */
  dir: z.string().max(4096).nullable().optional(),
})

export const fileReadParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  path: z.string().min(1).max(4096),
  /** 文本分页偏移（字符数，非字节）；默认 0。 */
  offset: z.number().int().nonnegative().optional(),
  /** 单次返回字符数上限；默认 24K，上限 48K（帧预算 64KB 含信封与 JSON 转义）。 */
  maxChars: z
    .number()
    .int()
    .min(256)
    .max(48 * 1024)
    .optional(),
})

export const fileReadBytesParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  path: z.string().min(1).max(4096),
  /** 字节分页偏移（字节数，非字符）；默认 0。 */
  offset: z.number().int().nonnegative().optional(),
  /** 单次返回字节数上限；默认 24K，服务端再 clamp 到 32K（帧 64KB / base64 膨胀 4/3 + 信封余量）。 */
  maxBytes: z.number().int().min(256).optional(),
})

// 订阅集合用 replace 语义（幂等）：不传即清空对应集合。
export const fileSubscribeParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  dirs: z.array(z.string().max(4096)).max(256).optional(),
  files: z.array(z.string().max(4096)).max(32).optional(),
})

export const fileUnsubscribeParamsSchema = z.strictObject({
  /** all=true 时忽略其它字段，清空该连接的全部文件订阅。 */
  all: z.boolean().optional(),
  projectId: z.string().min(1).max(128).optional(),
  dirs: z.array(z.string().max(4096)).max(256).optional(),
  files: z.array(z.string().max(4096)).max(32).optional(),
})

export const threadsListCursorSchema = z.strictObject({
  updatedAt: z.number().int().nonnegative(),
  id: z.string().min(1).max(128),
})

export const threadsListParamsSchema = z.strictObject({
  projectIds: z.array(z.string().min(1).max(128)).max(64).optional(),
  /** 单页条数：全量会话可能超出单帧上限，客户端按页取元信息。 */
  limit: z.number().int().min(1).max(200).optional(),
  cursor: threadsListCursorSchema.optional(),
})

export const runStatusParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
})

export const threadHistoryParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  threadId: z.string().min(1).max(128),
  /** 每个 run 保留的尾部消息条数；服务端仍会按帧上限再裁剪。 */
  messageLimit: z.number().int().min(1).max(500).optional(),
})

export const threadArchiveParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  threadId: z.string().min(1).max(128),
  /** true 归档、false 恢复；只动归档索引，正文不动。 */
  archived: z.boolean(),
})

export const snapshotParamsSchema = z.strictObject({
  projectIds: z.array(z.string().min(1).max(128)).max(64).optional(),
  threadIds: z
    .array(z.strictObject({ projectId: z.string().min(1).max(128), threadId: z.string().min(1).max(128) }))
    .max(64)
    .optional(),
  maxThreads: z.number().int().min(1).max(100).optional(),
  /** 每个 run 保留的尾部消息条数；缺省 40，服务端仍按帧预算再裁剪。 */
  perThreadLimit: z.number().int().min(1).max(500).optional(),
  /** 按 thread 续拉：从该 thread 之后继续（排序与 threads.list 一致，updatedAt 降序）。 */
  cursor: z.strictObject({ projectId: z.string().min(1).max(128), threadId: z.string().min(1).max(128) }).optional(),
  /** 只要 updatedAt >= since（毫秒时间戳）的会话；手机端用它把自动同步限制在配对之后。 */
  since: z.number().int().nonnegative().optional(),
})

export const agentCreateParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  modelId: z.string().min(1).max(256).optional(),
  prompt: z.string().min(1).max(20_000),
})

export const agentSendParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  threadId: z.string().min(1).max(128),
  modelId: z.string().min(1).max(256).optional(),
  prompt: z.string().min(1).max(20_000),
})

export const agentSteerParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  prompt: z.string().min(1).max(20_000),
})

export const agentCancelParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
})

export const approvalRespondParamsSchema = z.strictObject({
  approvalId: z.string().min(1).max(128),
  approved: z.boolean(),
  remember: z.boolean().optional(),
  answers: z.array(z.array(z.string())).max(32).optional(),
  supplement: z.string().max(4_000).optional(),
})

export const METHOD_PARAMS_SCHEMAS = {
  hello: helloParamsSchema,
  'pair.request': pairRequestParamsSchema,
  'auth.request': authRequestParamsSchema,
  'events.replay': eventsReplayParamsSchema,
  'system.getStatus': emptyParams,
  'project.list': emptyParams,
  'project.files.list': fileListParamsSchema,
  'project.files.read': fileReadParamsSchema,
  'project.files.readBytes': fileReadBytesParamsSchema,
  'project.files.subscribe': fileSubscribeParamsSchema,
  'project.files.unsubscribe': fileUnsubscribeParamsSchema,
  'agent.threads.list': threadsListParamsSchema,
  'agent.runs.status': runStatusParamsSchema,
  'agent.threads.history': threadHistoryParamsSchema,
  'agent.threads.archive': threadArchiveParamsSchema,
  'agent.snapshot': snapshotParamsSchema,
  'agent.create': agentCreateParamsSchema,
  'agent.send': agentSendParamsSchema,
  'agent.steer': agentSteerParamsSchema,
  'agent.cancel': agentCancelParamsSchema,
  'approval.list': emptyParams,
  'approval.respond': approvalRespondParamsSchema,
  'device.getInfo': emptyParams,
} as const satisfies Record<RemoteMethod, z.ZodType>

export type MethodParams = {
  [K in RemoteMethod]: z.infer<(typeof METHOD_PARAMS_SCHEMAS)[K]>
}

export const METHOD_SCOPE: Record<RemoteMethod, RemoteScope | null> = {
  hello: null,
  'pair.request': null,
  'auth.request': null,
  'events.replay': null,
  'system.getStatus': 'system:read',
  'project.list': 'project:read',
  // 文件正文与结构属敏感数据，独立 scope（默认不授予，配对时勾选）。
  'project.files.list': 'project:files:read',
  'project.files.read': 'project:files:read',
  // 二进制分块与文本预览同源同敏感度：不单独开 scope，避免已配对设备被要求重新授权。
  'project.files.readBytes': 'project:files:read',
  'project.files.subscribe': 'project:files:read',
  'project.files.unsubscribe': 'project:files:read',
  'agent.threads.list': 'agent:read',
  'agent.runs.status': 'agent:read',
  'agent.threads.history': 'transcript:read',
  // 会话管理属于写操作；复用 agent:send，避免为归档恢复新增 scope 导致已配对设备失效。
  'agent.threads.archive': 'agent:send',
  'agent.snapshot': 'transcript:read',
  'agent.create': 'agent:send',
  'agent.send': 'agent:send',
  'agent.steer': 'agent:send',
  'agent.cancel': 'agent:cancel',
  'approval.list': 'approval:read',
  'approval.respond': 'approval:respond',
  'device.getInfo': null,
}

/** 变更类方法需要持久化幂等记录（§7.3）。订阅/退订是连接级状态，不改变电脑侧数据，幂等性由 replace 语义保证。 */
export const MUTATING_METHODS: RemoteMethod[] = ['agent.create', 'agent.send', 'agent.steer', 'agent.cancel', 'agent.threads.archive', 'approval.respond']
