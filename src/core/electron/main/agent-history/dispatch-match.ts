/**
 * Dispatch → session matcher (plan 20 follow-up).
 *
 * Both dispatch chains (requirement dispatch, handoff target launch) start a CLI without
 * ever learning its session id, so the link is recovered after the fact: the launch prompt
 * carries `[#<记录 id>]` (see shared/agentHistory/dispatchMarker) and the scanned session row
 * exposes that prompt as its title / first preview message.
 *
 * Nothing is persisted — the answer is computed on demand, so a deleted session simply stops
 * matching instead of leaving a stale link. When the cache has no hit we scan once (a session
 * launched seconds ago may not be indexed yet).
 */

import { AGENT_DISPATCH_ID_PATTERN, findSessionByDispatchMarker } from '../../../shared/agentHistory/dispatchMarker'
import { projectIdFromPath } from '../../../shared/rules'
import type { AgentHistoryDispatchMatchResult, AgentHistorySessionView } from '../../../shared/types/agentHistory'
import type { AgentHistoryCache } from './cache/db'
import type { AgentHistoryLoadConfig } from './scan-service'

export interface AgentHistoryDispatchMatchDeps {
  loadConfig: AgentHistoryLoadConfig
  cache: AgentHistoryCache | null
  /** Force one scan for the project (the dispatched session may not be indexed yet). */
  refresh: (projectId: string) => Promise<number>
}

function toViews(cache: AgentHistoryCache | null, projectId: string): AgentHistorySessionView[] {
  const views: AgentHistorySessionView[] = []
  for (const row of cache?.listByProject(projectId) ?? []) {
    try {
      views.push(JSON.parse(row.dataJson) as AgentHistorySessionView)
    } catch {
      // A corrupt row must not hide the readable ones.
    }
  }
  return views
}

export function createAgentHistoryDispatchMatchService(deps: AgentHistoryDispatchMatchDeps) {
  const pick = (projectId: string, dispatchId: string) => findSessionByDispatchMarker(toViews(deps.cache, projectId), dispatchId)
  return {
    async match(args: { projectId: string; dispatchId: string }): Promise<AgentHistoryDispatchMatchResult> {
      // 记录 id 的合法形状在 shared 里唯一定义：锚点写入与匹配必须同一套。
      if (!AGENT_DISPATCH_ID_PATTERN.test(args.dispatchId)) return { ok: false, reason: 'INVALID_DISPATCH_ID' }
      const known = deps.loadConfig().projects.some((project) => {
        try {
          return projectIdFromPath(project.path) === args.projectId
        } catch {
          return false
        }
      })
      if (!known) return { ok: false, reason: 'PROJECT_NOT_FOUND' }

      const cached = pick(args.projectId, args.dispatchId)
      if (cached) return { ok: true, sessionKey: cached.sessionKey, agent: cached.agent }

      try {
        await deps.refresh(args.projectId)
      } catch {
        return { ok: false, reason: 'NO_MATCH' }
      }
      const scanned = pick(args.projectId, args.dispatchId)
      if (!scanned) return { ok: false, reason: 'NO_MATCH' }
      return { ok: true, sessionKey: scanned.sessionKey, agent: scanned.agent }
    },
  }
}
