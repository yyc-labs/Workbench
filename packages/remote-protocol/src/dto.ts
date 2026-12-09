import { z } from 'zod'

const looseObject = z.looseObject({})

export const threadSummarySchema = z.looseObject({
  id: z.string(),
  projectId: z.string(),
  projectPath: z.string().optional(),
  title: z.string(),
  status: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastRunId: z.string().optional(),
  runCount: z.number().optional(),
  changeCount: z.number().optional(),
  modelName: z.string().optional(),
  error: z.string().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
  pendingApprovalCount: z.number().optional(),
})

export type RemoteThreadSummary = z.infer<typeof threadSummarySchema>

export const threadsListResultSchema = z.strictObject({
  /** true 表示已取完；false 时按 nextCursor 继续取。 */
  complete: z.boolean(),
  threads: z.array(threadSummarySchema),
  nextCursor: z.strictObject({ updatedAt: z.number().int().nonnegative(), id: z.string() }).nullable().optional(),
})

export const projectInfoSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  /** 主题强调色 key（blue/green/…），不是裸 hex。 */
  color: z.string().optional(),
  lastOpened: z.number().optional(),
  pinned: z.boolean().optional(),
  folderId: z.string().nullable().optional(),
  tagIds: z.array(z.string()).optional(),
  /** 检测出的技术栈（node/vite/android/…），customType 优先展示。 */
  type: z.string().optional(),
  customType: z.string().optional(),
  packageManager: z.string().optional(),
})

export const projectFolderSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  color: z.string().optional(),
})

export const projectTagSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  color: z.string().optional(),
})

export const projectListResultSchema = z.strictObject({
  projects: z.array(projectInfoSchema),
  folders: z.array(projectFolderSchema).optional(),
  tags: z.array(projectTagSchema).optional(),
})

export const runStatusResultSchema = z.strictObject({
  run: z.looseObject({
    id: z.string(),
    projectId: z.string(),
    status: z.string(),
  }),
})

export const runDetailSchema = z.strictObject({
  summary: looseObject,
  messages: z.array(looseObject),
  changes: z.array(looseObject).optional(),
  journal: z.array(looseObject),
})

export const threadHistoryResultSchema = z.strictObject({
  projectId: z.string(),
  threadId: z.string(),
  /** 服务端为守住单帧上限做过裁剪；true 表示更早的消息不在此响应里。 */
  truncated: z.boolean(),
  runs: z.array(runDetailSchema),
})

export const agentSnapshotSchema = z.strictObject({
  streamId: z.string(),
  scope: z.strictObject({ projectIds: z.array(z.string()) }),
  complete: z.boolean(),
  /** 本次快照读取的全局事件水位：客户端据此裁剪并发事件（§8.3）。 */
  watermarkSeq: z.number().int().nonnegative(),
  /** 还有下一页时给出续拉游标；null 表示当前 scope 已遍历完。 */
  nextCursor: z.strictObject({ projectId: z.string(), threadId: z.string() }).nullable(),
  runs: z.array(
    z.strictObject({
      summary: looseObject,
      messages: z.array(looseObject),
      journal: z.array(looseObject),
      watermarkSeq: z.number().int().nonnegative(),
      messagesTruncated: z.boolean(),
      journalTruncated: z.boolean(),
    }),
  ),
  capturedAt: z.number(),
})

export type AgentSnapshot = z.infer<typeof agentSnapshotSchema>

export const approvalListResultSchema = z.strictObject({
  requests: z.array(looseObject),
})

export const startRunResultSchema = z.strictObject({
  ok: z.boolean(),
  runId: z.string().optional(),
  threadId: z.string().optional(),
  error: z.string().optional(),
})

export const steerResultSchema = z.strictObject({
  ok: z.boolean(),
  error: z.string().optional(),
})

export const systemStatusResultSchema = z.strictObject({
  hostId: z.string(),
  hostName: z.string(),
  platform: z.string(),
  appVersion: z.string().optional(),
  uptimeSec: z.number(),
  activeSessions: z.number(),
  runningRuns: z.number(),
  serverTime: z.number(),
})

export const deviceInfoResultSchema = z.strictObject({
  deviceId: z.string(),
  deviceName: z.string(),
  platform: z.string(),
  scopes: z.array(z.string()),
  serverTime: z.number(),
  streamId: z.string(),
})

export const helloResultSchema = z.strictObject({
  streamId: z.string(),
  serverTime: z.number(),
  hostId: z.string(),
  challenge: z.string(),
  sessionId: z.string(),
  expiresAt: z.number(),
  authMode: z.enum(['pairing', 'device']),
})

export const authResultSchema = z.strictObject({
  ok: z.literal(true),
  device: z.looseObject({ deviceId: z.string(), name: z.string(), platform: z.string() }),
  scopes: z.array(z.string()),
  streamId: z.string(),
  serverTime: z.number(),
})
