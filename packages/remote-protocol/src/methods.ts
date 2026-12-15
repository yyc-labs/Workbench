import { z } from 'zod'
import { PROTOCOL_VERSION } from './limits'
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
  'project.git.status',
  'project.tasks.status',
  'project.tasks.output',
  'agent.models.list',
  'agent.agents.list',
  'approval.list',
  'approval.respond',
  'device.getInfo',
  // 统一会话模型（Agent Runtime）：native / acp / transcript 三源同一套会话动作。
  'agent.session.create',
  'agent.sessions.list',
  'agent.session.history',
  'agent.session.load',
  'agent.session.subscribe',
  'agent.session.unsubscribe',
  'agent.session.ack',
  'agent.session.send',
  'agent.session.cancel',
  'agent.session.mode.set',
  'agent.session.model.set',
  'agent.session.config.set',
  'agent.session.archive',
  'agent.session.rename',
  'agent.session.queue.remove',
  'agent.session.delivery.resolve',
] as const

export type RemoteMethod = (typeof REMOTE_METHODS)[number]

export function isRemoteMethod(value: unknown): value is RemoteMethod {
  return typeof value === 'string' && (REMOTE_METHODS as readonly string[]).includes(value)
}

export const HANDSHAKE_METHODS: RemoteMethod[] = ['hello', 'pair.request', 'auth.request']

const emptyParams = z.strictObject({})

export const helloParamsSchema = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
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

// 三个只读视图：Git 状态、运行任务状态、单个任务日志尾部。均不写盘。
export const projectIdParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
})

export const taskOutputParamsSchema = z.strictObject({
  projectId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  /** 只取尾部字节数；默认 8K，上限 16K（单帧 64KB 内留足信封余量）。 */
  maxBytes: z
    .number()
    .int()
    .min(256)
    .max(16 * 1024)
    .optional(),
})

/** 子 Agent 轨迹：传绝对路径，服务端再按线程目录白名单校验（越界返回 NOT_FOUND）。 */
export const subagentTranscriptParamsSchema = z.strictObject({
  path: z.string().min(1).max(4096),
})

/** 统一会话引用：agent / 连接 / 项目 / 会话四段身份，与主进程 AgentSessionRef 一致。 */
export const runtimeSessionRefSchema = z.strictObject({
  agentId: z.string().min(1).max(128),
  connectionId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128).nullable().optional(),
  sessionId: z.string().min(1).max(256),
})

/** 新建会话：native 支持指定模型；ACP 忽略 modelId（模型在会话配置里切换）。 */
export const agentSessionCreateParamsSchema = z.strictObject({
  agentId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(120).optional(),
  cwd: z.string().min(1).max(4096).optional(),
  modelId: z.string().min(1).max(256).optional(),
})

/** 统一会话列表：本地三源合并；ACP Agent 侧历史需显式 includeRemote。 */
export const agentSessionsListParamsSchema = z.strictObject({
  agentId: z.string().min(1).max(128).optional(),
  projectId: z.string().min(1).max(128).nullable().optional(),
  state: z
    .array(z.enum(['active', 'archived', 'closed']))
    .max(3)
    .optional(),
  cursor: z.string().max(32).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  /** ACP Agent 侧历史可能数百条：默认不拉，开启后由服务端本地分页。 */
  includeRemote: z.boolean().optional(),
})

export const agentSessionParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
})

/** 事件续传：afterSeq 之后的事件；超过缓冲上限时响应带 truncatedTail，客户端转快照。 */
export const agentSessionHistoryParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  afterSeq: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(200).optional(),
})

export const agentSessionSubscribeParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  afterSeq: z.number().int().nonnegative().optional(),
})

export const agentSessionUnsubscribeParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema.optional(),
  all: z.boolean().optional(),
})

export const agentSessionAckParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  seq: z.number().int().nonnegative(),
})

export const agentSessionSendParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  text: z.string().min(1).max(20_000),
  /** 客户端生成并持久化：断线重发靠它做幂等。 */
  operationId: z.string().min(1).max(128),
  messageRef: z.string().max(256).optional(),
})

export const agentSessionModeParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  modeId: z.string().min(1).max(128),
})

export const agentSessionModelParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  modelId: z.string().min(1).max(256),
})

export const agentSessionConfigParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  optionId: z.string().min(1).max(128),
  value: z.unknown(),
})

export const agentSessionArchiveParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  archived: z.boolean(),
})

export const agentSessionRenameParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  title: z.string().trim().min(1).max(120),
})

/** 撤回排队项 / 处理 delivery-unknown：只作用于 operationId 对应的排期记录。 */
export const agentSessionOperationParamsSchema = z.strictObject({
  session: runtimeSessionRefSchema,
  operationId: z.string().min(1).max(128),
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
  'project.git.status': projectIdParamsSchema,
  'project.tasks.status': projectIdParamsSchema,
  'project.tasks.output': taskOutputParamsSchema,
  'agent.models.list': emptyParams,
  // 可选 Agent 清单（native / ACP / transcript）：手机新建会话前选择目标。
  'agent.agents.list': emptyParams,
  'approval.list': emptyParams,
  'approval.respond': approvalRespondParamsSchema,
  'device.getInfo': emptyParams,
  'agent.session.create': agentSessionCreateParamsSchema,
  'agent.sessions.list': agentSessionsListParamsSchema,
  'agent.session.history': agentSessionHistoryParamsSchema,
  'agent.session.load': agentSessionParamsSchema,
  'agent.session.subscribe': agentSessionSubscribeParamsSchema,
  'agent.session.unsubscribe': agentSessionUnsubscribeParamsSchema,
  'agent.session.ack': agentSessionAckParamsSchema,
  'agent.session.send': agentSessionSendParamsSchema,
  'agent.session.cancel': agentSessionParamsSchema,
  'agent.session.mode.set': agentSessionModeParamsSchema,
  'agent.session.model.set': agentSessionModelParamsSchema,
  'agent.session.config.set': agentSessionConfigParamsSchema,
  'agent.session.archive': agentSessionArchiveParamsSchema,
  'agent.session.rename': agentSessionRenameParamsSchema,
  'agent.session.queue.remove': agentSessionOperationParamsSchema,
  'agent.session.delivery.resolve': agentSessionOperationParamsSchema,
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
  // Git 与运行任务都是项目元数据的只读视图：复用 project:read，不新增 scope（已配对设备不需重配）。
  'project.git.status': 'project:read',
  'project.tasks.status': 'project:read',
  'project.tasks.output': 'project:read',
  'agent.models.list': 'agent:read',
  'agent.agents.list': 'agent:read',
  'approval.list': 'approval:read',
  'approval.respond': 'approval:respond',
  'device.getInfo': null,
  // 统一会话：列表与只读装订走 agent:read；正文（历史/快照/订阅）复用 transcript:read。
  'agent.session.create': 'agent:send',
  'agent.sessions.list': 'agent:read',
  'agent.session.history': 'transcript:read',
  'agent.session.load': 'transcript:read',
  'agent.session.subscribe': 'transcript:read',
  'agent.session.unsubscribe': 'transcript:read',
  'agent.session.ack': 'transcript:read',
  // 发送/取消沿用既有权限拆分；模式、配置、归档、重命名复用 agent:send。
  'agent.session.send': 'agent:send',
  'agent.session.cancel': 'agent:cancel',
  'agent.session.mode.set': 'agent:send',
  'agent.session.model.set': 'agent:send',
  'agent.session.config.set': 'agent:send',
  'agent.session.archive': 'agent:send',
  'agent.session.rename': 'agent:send',
  'agent.session.queue.remove': 'agent:cancel',
  'agent.session.delivery.resolve': 'agent:cancel',
}

/** 变更类方法需要持久化幂等记录（§7.3）。订阅/退订/ack 是连接级状态，不改变电脑侧数据，幂等性由 replace 语义保证。 */
export const MUTATING_METHODS: RemoteMethod[] = [
  'approval.respond',
  'agent.session.create',
  'agent.session.send',
  'agent.session.cancel',
  'agent.session.mode.set',
  'agent.session.model.set',
  'agent.session.config.set',
  'agent.session.archive',
  'agent.session.rename',
  'agent.session.queue.remove',
  'agent.session.delivery.resolve',
]
