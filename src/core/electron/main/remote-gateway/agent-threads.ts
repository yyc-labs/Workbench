import type { RemoteThreadSummary } from '../../../../../packages/remote-protocol/src/dto'
import { groupLocalAgentThreads } from '../../../shared/localAgent/threads'
import { localAgentThreadArchiveKey } from '../../../shared/localAgent/types'
import { projectIdFromPath } from '../../../shared/rules'
import type { AppConfig } from '../../../shared/types'
import type { LocalAgentService } from '../local-agent/agent-service'

/** 主进程侧线程聚合：与桌面侧栏共用 shared 折叠规则，补上待审批计数。 */
export async function listThreadSummaries(localAgent: LocalAgentService, filter?: { projectIds?: string[]; threadIds?: Array<{ projectId: string; threadId: string }> }): Promise<RemoteThreadSummary[]> {
  const [runs, archived] = await Promise.all([localAgent.listRuns(), localAgent.listArchivedThreads()])
  const archivedAtByKey = new Map(archived.map((item) => [localAgentThreadArchiveKey(item.projectId, item.threadId), item.archivedAt]))
  const pendingCountByThread = new Map<string, number>()
  for (const run of runs) {
    if (!run.pendingApproval) continue
    const threadId = run.threadId ?? run.id
    pendingCountByThread.set(threadId, (pendingCountByThread.get(threadId) ?? 0) + 1)
  }
  const wantedProjectIds = filter?.projectIds ? new Set(filter.projectIds) : null
  const wantedThreads = filter?.threadIds ? new Set(filter.threadIds.map((item) => `${item.projectId}\u0000${item.threadId}`)) : null
  return groupLocalAgentThreads(runs, archivedAtByKey)
    .filter((thread) => (wantedProjectIds ? wantedProjectIds.has(thread.projectId) : true))
    .filter((thread) => (wantedThreads ? wantedThreads.has(`${thread.projectId}\u0000${thread.id}`) : true))
    .map((thread) => ({ ...thread, pendingApprovalCount: pendingCountByThread.get(thread.id) ?? 0 }))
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
