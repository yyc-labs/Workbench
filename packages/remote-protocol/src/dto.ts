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
  complete: z.literal(true),
  threads: z.array(threadSummarySchema),
})

export const projectInfoSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  color: z.string().optional(),
})

export const projectListResultSchema = z.strictObject({
  projects: z.array(projectInfoSchema),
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
