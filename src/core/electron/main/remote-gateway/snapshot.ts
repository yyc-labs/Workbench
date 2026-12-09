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

export async function buildAgentSnapshot(deps: { localAgent: LocalAgentService; config: AppConfig; bridge: GatewayEventBridge; now?: () => number }, input: { projectIds?: string[]; threadIds?: Array<{ projectId: string; threadId: string }>; maxThreads?: number }): Promise<AgentSnapshot> {
  // 先取水位再读磁盘：客户端据此只应用 seq > watermark 的缓冲事件（§8.3）。
  const watermarkSeq = deps.bridge.newestSeq()
  const projectIds = input.projectIds ?? projectIdsFromConfig(deps.config)
  const threads = await listThreadSummaries(deps.localAgent, {
    projectIds,
    ...(input.threadIds ? { threadIds: input.threadIds } : {}),
  })
  const maxThreads = Math.min(input.maxThreads ?? DEFAULT_MAX_THREADS, 100)
  let complete = true
  let selected = threads
  if (selected.length > maxThreads) {
    selected = selected.slice(0, maxThreads)
    complete = false
  }

  const runs: AgentSnapshot['runs'] = []
  let budget = FRAME_BUDGET_BYTES
  for (const thread of selected) {
    const details = await deps.localAgent.getThread(thread.projectId, thread.id)
    for (const detail of details) {
      const messagesTruncated = detail.messages.length > SNAPSHOT_MESSAGES_PER_RUN
      const journalTruncated = detail.journal.length > SNAPSHOT_JOURNAL_PER_RUN
      if (messagesTruncated || journalTruncated) complete = false
      const entry = {
        summary: detail.summary as unknown as Record<string, unknown>,
        messages: (messagesTruncated ? detail.messages.slice(-SNAPSHOT_MESSAGES_PER_RUN) : detail.messages) as unknown as Array<Record<string, unknown>>,
        journal: (journalTruncated ? detail.journal.slice(-SNAPSHOT_JOURNAL_PER_RUN) : detail.journal) as unknown as Array<Record<string, unknown>>,
        watermarkSeq,
        messagesTruncated,
        journalTruncated,
      }
      const size = JSON.stringify(entry).length
      if (size > budget) {
        complete = false
        break
      }
      budget -= size
      runs.push(entry)
    }
    if (budget <= 0) break
  }

  return {
    streamId: deps.bridge.streamId,
    scope: { projectIds },
    complete,
    runs,
    capturedAt: (deps.now ?? Date.now)(),
  }
}
