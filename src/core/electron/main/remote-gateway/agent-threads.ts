import type { RemoteThreadSummary } from '../../../../../packages/remote-protocol/src/dto'
import { computeLocalAgentRunsSpend, createLocalAgentPricingResolver } from '../../../shared/localAgent/spend'
import { groupLocalAgentThreads, localAgentThreadIdOf } from '../../../shared/localAgent/threads'
import { type LocalAgentConfig, type LocalAgentRunSummary, localAgentThreadArchiveKey } from '../../../shared/localAgent/types'
import { projectIdFromPath } from '../../../shared/rules'
import type { AppConfig } from '../../../shared/types'
import type { LocalAgentService } from '../local-agent/agent-service'
import { pendingSendCountOf } from '../local-agent/pending-send-mirror'

/** 花费只保留 4 位小数（与界面展示一致）：网关不必下发一堆浮点尾巴。 */
function roundSpend(amount: number): number {
  return Math.round(amount * 10_000) / 10_000
}

/**
 * 一个会话的估算花费：把该会话所有轮次的用量按模型单价折算，两种币种各算一份。
 * 手机的语言决定看哪一套（中文 → ¥），所以两套都发；某个币种没配价的模型不硬算 0。
 */
function threadSpend(threadRuns: LocalAgentRunSummary[], resolve: ReturnType<typeof createLocalAgentPricingResolver>): RemoteThreadSummary['spend'] {
  const spend: NonNullable<RemoteThreadSummary['spend']> = {}
  for (const currency of ['CNY', 'USD'] as const) {
    const estimate = computeLocalAgentRunsSpend(threadRuns, resolve, currency)
    if (estimate.pricedCalls > 0) spend[currency] = roundSpend(estimate.amount)
  }
  return spend.CNY === undefined && spend.USD === undefined ? undefined : spend
}

/**
 * 主进程侧线程聚合：与桌面侧栏共用 shared 折叠规则，补上待审批计数与估算花费。
 * `agentConfig` 只用来取模型单价：不传就只发目录、不下发金额（测试与旧调用点无需花费也能用）。
 */
export async function listThreadSummaries(localAgent: LocalAgentService, filter?: { projectIds?: string[]; threadIds?: Array<{ projectId: string; threadId: string }> }, agentConfig?: LocalAgentConfig): Promise<RemoteThreadSummary[]> {
  const [runs, archived] = await Promise.all([localAgent.listRuns(), localAgent.listArchivedThreads()])
  const archivedAtByKey = new Map(archived.map((item) => [localAgentThreadArchiveKey(item.projectId, item.threadId), item.archivedAt]))
  const pendingCountByThread = new Map<string, number>()
  const runsByThread = new Map<string, LocalAgentRunSummary[]>()
  for (const run of runs) {
    const threadId = localAgentThreadIdOf(run)
    const list = runsByThread.get(threadId) ?? []
    list.push(run)
    runsByThread.set(threadId, list)
    if (!run.pendingApproval) continue
    pendingCountByThread.set(threadId, (pendingCountByThread.get(threadId) ?? 0) + 1)
  }
  const resolve = createLocalAgentPricingResolver(agentConfig)
  // 排队条数按会话算：手机端会话卡片用它决定要不要挂「有排队消息」图标，
  // 只点亮真在排队的那一个会话。run 状态就是队列索引的上游，不再为这个数字多读一遍磁盘。
  const queuedCountByThread = new Map<string, number>()
  for (const run of runs) {
    if (run.status !== 'queued') continue
    const threadId = localAgentThreadIdOf(run)
    queuedCountByThread.set(threadId, (queuedCountByThread.get(threadId) ?? 0) + 1)
  }
  // 桌面窗口里还没进队列的「待发送」也从镜像里补上：手机端把它和 queuedCount 一起看成「排着几条」，
  // 但它是只读的（手机不能撤回也不能插话），所以单开一个字段下发。
  const wantedProjectIds = filter?.projectIds ? new Set(filter.projectIds) : null
  const wantedThreads = filter?.threadIds ? new Set(filter.threadIds.map((item) => `${item.projectId}\u0000${item.threadId}`)) : null
  return groupLocalAgentThreads(runs, archivedAtByKey)
    .filter((thread) => (wantedProjectIds ? wantedProjectIds.has(thread.projectId) : true))
    .filter((thread) => (wantedThreads ? wantedThreads.has(`${thread.projectId}\u0000${thread.id}`) : true))
    .map((thread) => {
      const spend = threadSpend(runsByThread.get(thread.id) ?? [], resolve)
      return { ...thread, pendingApprovalCount: pendingCountByThread.get(thread.id) ?? 0, queuedCount: queuedCountByThread.get(thread.id) ?? 0, pendingSendCount: pendingSendCountOf(thread.projectId, thread.id), ...(spend ? { spend } : {}) }
    })
}

export function projectIdsFromConfig(config: AppConfig): string[] {
  return config.projects
    .map((project) => {
      try {
        return projectIdFromPath(project.path)
      } catch {
        return null
      }
    })
    .filter((id): id is string => Boolean(id))
}
