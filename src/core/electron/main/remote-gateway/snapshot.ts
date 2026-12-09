import { MAX_FRAME_BYTES } from '../../../../../packages/remote-protocol/src'
import type { AgentSnapshot } from '../../../../../packages/remote-protocol/src/dto'
import type { AppConfig } from '../../../shared/types'
import type { LocalAgentService } from '../local-agent/agent-service'
import { listThreadSummaries, projectIdsFromConfig } from './agent-threads'
import type { GatewayEventBridge } from './protocol/event-bridge'

/** 留出信封与字段开销；单帧硬上限仍是 64 KB。 */
const FRAME_BUDGET_BYTES = MAX_FRAME_BYTES - 8 * 1024

const SNAPSHOT_MESSAGES_PER_RUN = 40
const SNAPSHOT_JOURNAL_PER_RUN = 20
const DEFAULT_MAX_THREADS = 8
const DEFAULT_HISTORY_MESSAGES = 120

export async function buildThreadHistory(
  localAgent: LocalAgentService,
  input: { projectId: string; threadId: string; messageLimit?: number },
): Promise<{
  projectId: string
  threadId: string
  truncated: boolean
  runs: Array<{
    summary: unknown
    messages: unknown[]
    changes?: unknown[]
    journal: unknown[]
  }>
}> {
  const details = await localAgent.getThread(input.projectId, input.threadId)
  if (details.length === 0) {
    throw Object.assign(new Error('Thread not found.'), { remoteCode: 'NOT_FOUND' })
  }
  const perRunLimit = Math.min(input.messageLimit ?? DEFAULT_HISTORY_MESSAGES, 500)
  let truncated = false
  const build = (limit: number) => {
    let didTrim = false
    const runs = details.map((detail) => {
      const messages = detail.messages.length > limit ? detail.messages.slice(-limit) : detail.messages
      if (messages.length < detail.messages.length) didTrim = true
      return {
        summary: detail.summary,
        messages,
        changes: detail.changes,
        journal: detail.journal.slice(-SNAPSHOT_JOURNAL_PER_RUN),
      }
    })
    return { runs, didTrim }
  }

  let limit = perRunLimit
  let built = build(limit)
  truncated = truncated || built.didTrim
  while (JSON.stringify(built.runs).length > FRAME_BUDGET_BYTES && limit > 10) {
    limit = Math.max(10, Math.floor(limit / 2))
    built = build(limit)
    truncated = true
  }
  let runs = built.runs
  while (runs.length > 1 && JSON.stringify(runs).length > FRAME_BUDGET_BYTES) {
    runs = runs.slice(1)
    truncated = true
  }
  return { projectId: input.projectId, threadId: input.threadId, truncated, runs }
}

export async function buildAgentSnapshot(
  deps: { localAgent: LocalAgentService; config: AppConfig; bridge: GatewayEventBridge; now?: () => number },
  input: { projectIds?: string[]; threadIds?: Array<{ projectId: string; threadId: string }>; maxThreads?: number; perThreadLimit?: number; cursor?: { projectId: string; threadId: string }; since?: number },
): Promise<AgentSnapshot> {
  // 先取水位再读磁盘：客户端据此只应用 seq > watermark 的缓冲事件（§8.3）。
  const watermarkSeq = deps.bridge.newestSeq()
  const projectIds = input.projectIds ?? projectIdsFromConfig(deps.config)
  const allThreads = await listThreadSummaries(
    deps.localAgent,
    {
      projectIds,
      ...(input.threadIds ? { threadIds: input.threadIds } : {}),
    },
    deps.config.localAgent,
  )
  // 自动同步可按「配对之后」截断；更早的会话留给客户端点开时用 threads.history 按需拉。
  const since = input.since
  const threads = since ? allThreads.filter((thread) => thread.updatedAt >= since) : allThreads
  const maxThreads = Math.min(input.maxThreads ?? DEFAULT_MAX_THREADS, 100)
  const perThreadLimit = Math.min(input.perThreadLimit ?? SNAPSHOT_MESSAGES_PER_RUN, 500)
  const threadKey = (thread: { projectId: string; id: string }): string => `${thread.projectId}\u0000${thread.id}`
  // 游标按 threads.list 的同一排序（updatedAt 降序）；线程在翻页期间被删掉时从头开始，依赖客户端按 id 去重。
  const cursorKey = input.cursor ? `${input.cursor.projectId}\u0000${input.cursor.threadId}` : null
  const cursorIndex = cursorKey ? threads.findIndex((thread) => threadKey(thread) === cursorKey) : -1
  const start = cursorIndex >= 0 ? cursorIndex + 1 : 0
  const remaining = threads.slice(start)

  const runs: AgentSnapshot['runs'] = []
  let budget = FRAME_BUDGET_BYTES
  let complete = true
  let visited = 0
  for (const thread of remaining) {
    if (visited >= maxThreads) {
      complete = false
      break
    }
    const details = await deps.localAgent.getThread(thread.projectId, thread.id)
    let threadIncluded = details.length === 0
    let stopped = false
    for (const detail of details) {
      let messages = detail.messages
      let messagesTruncated = messages.length > perThreadLimit
      if (messagesTruncated) messages = messages.slice(-perThreadLimit)
      let journal = detail.journal
      let journalTruncated = journal.length > SNAPSHOT_JOURNAL_PER_RUN
      if (journalTruncated) journal = journal.slice(-SNAPSHOT_JOURNAL_PER_RUN)
      const buildEntry = (nextMessages: typeof messages) => ({
        summary: detail.summary as unknown as Record<string, unknown>,
        messages: nextMessages as unknown as Array<Record<string, unknown>>,
        journal: journal as unknown as Array<Record<string, unknown>>,
        watermarkSeq,
        messagesTruncated,
        journalTruncated,
      })
      let entry = buildEntry(messages)
      // 帧预算不够时继续从消息尾部对半收缩：宁可少几条，也不让整页因为一个长 run 卡死。
      while (JSON.stringify(entry).length > budget && messages.length > 0) {
        messages = messages.slice(Math.ceil(messages.length / 2))
        messagesTruncated = true
        entry = buildEntry(messages)
      }
      if (JSON.stringify(entry).length > budget) {
        stopped = true
        break
      }
      budget -= JSON.stringify(entry).length
      runs.push(entry)
      threadIncluded = true
      if (messagesTruncated || journalTruncated) complete = false
    }
    if (stopped) {
      // 在本 thread 中途撞上帧预算：把它计为已访问并推进游标，剩下几轮由 threads.history 补，
      // 否则下一页会从同一 thread 头部重来，永远到不了后面的会话。
      complete = false
      visited += 1
      break
    }
    if (!threadIncluded) {
      // 会话一个 run 都读不到：计入已访问，避免翻页在同一个 thread 上原地打转。
      threadIncluded = true
    }
    visited += 1
  }

  const exhausted = start + visited >= threads.length
  if (start + visited < threads.length) complete = false
  let nextCursor: AgentSnapshot['nextCursor'] = null
  if (!exhausted) {
    const lastVisited = threads[start + visited - 1]
    if (lastVisited) nextCursor = { projectId: lastVisited.projectId, threadId: lastVisited.id }
    else if (remaining[0]) {
      // 第一个 thread 自己就超出帧预算（几乎不可能）：跳过它并推进游标，保证客户端可前进。
      nextCursor = { projectId: remaining[0].projectId, threadId: remaining[0].id }
    }
  }

  return {
    streamId: deps.bridge.streamId,
    scope: { projectIds },
    complete,
    watermarkSeq,
    nextCursor,
    runs,
    capturedAt: (deps.now ?? Date.now)(),
  }
}
