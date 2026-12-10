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
  /** 当前活跃 run 的开始时间；null/缺省 = 没有活跃 run。手机端据此本地累计运行耗时。 */
  activeRunStartedAt: z.number().nullable().optional(),
  runCount: z.number().optional(),
  changeCount: z.number().optional(),
  modelName: z.string().optional(),
  error: z.string().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
  pendingApprovalCount: z.number().optional(),
  /** 该会话排队中的条数：手机端的会话卡片靠它决定要不要挂「有排队消息」图标。 */
  queuedCount: z.number().optional(),
  /** 电脑窗口里「待发送」的条数（还没进主进程队列）：手机只读展示，不提供任何操作。 */
  pendingSendCount: z.number().optional(),
  /** 该会话所有轮次的估算花费（主页算好下发）：按币种分开，缺省 = 没配那个币种的价。 */
  spend: z
    .strictObject({
      CNY: z.number().nonnegative().optional(),
      USD: z.number().nonnegative().optional(),
    })
    .optional(),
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

export const remoteFileEntrySchema = z.strictObject({
  name: z.string(),
  /** posix 相对路径，与 files.read 的 path 同口径。 */
  relativePath: z.string(),
  kind: z.enum(['file', 'directory']),
  /** 命中项目排除规则：仅占位展示，不可展开。 */
  isExcluded: z.boolean().optional(),
})

export type RemoteFileEntry = z.infer<typeof remoteFileEntrySchema>

export const fileListResultSchema = z.strictObject({
  projectId: z.string(),
  /** null = 项目根。 */
  dir: z.string().nullable(),
  entries: z.array(remoteFileEntrySchema),
  /** 因网关单目录上限被裁掉的条目数（>0 时 UI 提示“仅显示前 N 项”）。 */
  skipped: z.number().int().nonnegative(),
  /** 目录指纹：客户端与服务端相同即内容等价，可直接复用本地缓存。 */
  rev: z.string(),
})

export type RemoteFileListResult = z.infer<typeof fileListResultSchema>

export const fileReadResultSchema = z.strictObject({
  projectId: z.string(),
  path: z.string(),
  /** 内容指纹（mtime+size 派生）；用于幂等替换。 */
  rev: z.string(),
  mtimeMs: z.number(),
  size: z.number().int().nonnegative(),
  language: z.string(),
  /** unsupported = 二进制/超大/不可预览，此时 content 为空且带 reason。 */
  kind: z.string(),
  encoding: z.string(),
  content: z.string(),
  /** 按 maxChars 截断时为 true；nextOffset 用于续拉。 */
  truncated: z.boolean(),
  nextOffset: z.number().int().nonnegative().nullable(),
  unsupportedReason: z.string().optional(),
})

export type RemoteFileReadResult = z.infer<typeof fileReadResultSchema>

/**
 * 二进制分块（远程图片/PDF/音视频）。
 *
 * 与文本预览分开建 DTO：文本靠字符窗口，二进制靠字节窗口，两者不能混用 offset 语义。
 * data 是 base64，客户端按 offset 拼回完整字节后才能交给图片/PDF 渲染器。
 */
export const fileBytesResultSchema = z.strictObject({
  projectId: z.string(),
  path: z.string(),
  /** 内容指纹（mtime+size 派生），与 files.read 同口径。 */
  rev: z.string(),
  mtimeMs: z.number(),
  size: z.number().int().nonnegative(),
  kind: z.string(),
  /** 浏览器/渲染器直接消费的 MIME，避免客户端再按扩展名猜一遍。 */
  mimeType: z.string(),
  encoding: z.literal('base64'),
  /** 本次实际起始偏移（字节）；客户端用它校验拼接顺序。 */
  offset: z.number().int().nonnegative(),
  data: z.string(),
  /** 下一段偏移；null = 已取到文件末尾（或本次不可传输）。 */
  nextOffset: z.number().int().nonnegative().nullable(),
  unsupportedReason: z.enum(['binary-preview', 'size-limit', 'unsupported-kind']).optional(),
})

export type RemoteFileBytesResult = z.infer<typeof fileBytesResultSchema>

export const fileSubscribeResultSchema = z.strictObject({
  projectId: z.string(),
  accepted: z.strictObject({ dirs: z.array(z.string()), files: z.array(z.string()) }),
  /** 超出每设备上限被拒的路径；客户端应自行收敛。 */
  rejected: z.array(z.string()),
  remaining: z.strictObject({ dirs: z.number().int().nonnegative(), files: z.number().int().nonnegative() }),
})

export type RemoteFileSubscribeResult = z.infer<typeof fileSubscribeResultSchema>
/**
 * 可下发模型：只够手机展示与选择，**不包含任何凭据**（不带 apiKey/apiKeyEnv/baseUrl）。
 * 手机选完只回传 `id`，由电脑侧 `resolveModelId` 再校验一次。
 */
export const remoteModelSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  protocol: z.string().optional(),
  model: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  supportsVision: z.boolean().optional(),
  enabled: z.boolean().optional(),
})

export type RemoteModel = z.infer<typeof remoteModelSchema>

export const modelListResultSchema = z.strictObject({
  models: z.array(remoteModelSchema),
  /** 电脑上当前的默认模型；手机会在“默认”一项上标注。 */
  activeModelId: z.string().nullable().optional(),
})

export type RemoteModelList = z.infer<typeof modelListResultSchema>

/**
 * 发送队列项：`runId` 一定存在，其余是能顺手带上的元信息。
 * `title` 是电脑端用这条 prompt 生成的一行标题（手机据此直接显示「排的是哪句话」），
 * 还没落正式摘要时可能缺省，那时手机退回用已有会话列表匹配。
 */
export const queueItemSchema = z.strictObject({
  runId: z.string(),
  threadId: z.string().nullable().optional(),
  createdAt: z.number().nullable().optional(),
  title: z.string().nullable().optional(),
  queuePosition: z.number().nullable().optional(),
  /**
   * 这条排队项的原始 prompt：手机「立即发送」要把它交给已有的 `agent.steer` 插进当前这一轮
   * （与桌面输入卡里的「立即发送」同一个能力，不另开通道）。
   * 超过插话长度上限或撑不下单帧时不下发，手机不显示该入口。
   */
  prompt: z.string().nullable().optional(),
})

export const queueListResultSchema = z.strictObject({
  projectId: z.string(),
  items: z.array(queueItemSchema),
})

export type RemoteQueueList = z.infer<typeof queueListResultSchema>

export const queueActionResultSchema = z.strictObject({
  ok: z.boolean(),
  runId: z.string().optional(),
  /** `not-queued` / `not-found` 等结构型原因，手机直接映射文案。 */
  reason: z.string().optional(),
})

/** Git 只读视图：手机只看“当前分支 + 改了哪些文件”，不提供任何写操作。 */
export const gitChangedFileViewSchema = z.strictObject({
  path: z.string(),
  scope: z.string(),
  kind: z.string(),
})

export const gitStatusResultSchema = z.strictObject({
  projectId: z.string(),
  isRepository: z.boolean(),
  repoRoot: z.string().optional(),
  branch: z.string(),
  upstream: z.string().nullable().optional(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  detached: z.boolean(),
  hasConflicts: z.boolean(),
  changedFileCount: z.number().int().nonnegative(),
  changedFiles: z.array(gitChangedFileViewSchema),
  /** 超过服务端上限被截断：UI 只展示计数。 */
  truncated: z.boolean(),
  error: z.string().optional(),
})

export type RemoteGitStatus = z.infer<typeof gitStatusResultSchema>

/** 运行任务只读状态：在跑/就绪/失败 + 对外 URL。 */
export const runTaskViewSchema = z.strictObject({
  taskId: z.string(),
  name: z.string().optional(),
  state: z.string(),
  urls: z.array(z.string()).optional(),
  error: z.string().optional(),
  warning: z.string().optional(),
  startedAt: z.number().optional(),
})

export const tasksStatusResultSchema = z.strictObject({
  projectId: z.string(),
  tasks: z.array(runTaskViewSchema),
  /** 服务端是否已停止跟踪该项目的任务（全部 idle/stopped）。 */
  running: z.boolean(),
})

export type RemoteTasksStatus = z.infer<typeof tasksStatusResultSchema>

/** 单个任务日志尾部：只回文本片段，不流式。 */
export const taskOutputResultSchema = z.strictObject({
  projectId: z.string(),
  taskId: z.string(),
  content: z.string(),
  truncated: z.boolean(),
})

export type RemoteTaskOutput = z.infer<typeof taskOutputResultSchema>

/** 子 Agent 轨迹：过大或不存在时不给内容，只回原因。 */
export const subagentTranscriptResultSchema = z.strictObject({
  path: z.string(),
  transcript: z.unknown().optional(),
  unsupportedReason: z.enum(['not-found', 'size-limit']).optional(),
})
