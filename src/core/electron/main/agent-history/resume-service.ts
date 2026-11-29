/**
 * Resume service (plan 20 stage 6, D2).
 *
 * Capability-driven: each provider's resume support comes from its verified
 * capabilities (stage 0/6 real-CLI behavior), never from parameter similarity.
 * Launch reuses the AI Runtime chain (startRuntime) so Windows Native and WSL
 * stay consistent; the resume args are injected as a structured profile
 * (P0-3 ③④: args array, no shell string, sessionId format-checked upstream).
 */

import { agentLaunchCli, buildAgentLaunchProfile, isSafeAgentLaunchSessionId } from '../../../shared/agentHistory/agentLaunch'
import { detectProjectEnvironment } from '../../../shared/projectEnvironment'
import { projectIdFromPath } from '../../../shared/rules'
import type { AiRuntimeProfile, CliTool } from '../../../shared/types'
import type { AgentHistoryExecutionEnvironment, AgentHistoryResumeResult } from '../../../shared/types/agentHistory'
import { agentHistoryAgentLabel } from '../../../shared/types/agentHistory'
import { resolveAgentLaunchTemplate } from './agent-launch'
import type { AgentHistoryCache } from './cache/db'
import type { AgentHistoryProviderRegistry } from './provider-registry'
import type { AgentHistoryLoadConfig } from './scan-service'

export interface AgentHistoryResumeDeps {
  loadConfig: AgentHistoryLoadConfig
  cache: AgentHistoryCache | null
  providers: AgentHistoryProviderRegistry
  runtimeService: {
    startRuntime: (projectId: string, projectPath: string, profile?: AiRuntimeProfile | null, cli?: CliTool, resumeSessionId?: string) => Promise<boolean>
  }
}

/** P0-3 ④: sessionId must survive this whitelist before it touches an argv（与拉起模板共用同一条正则）。 */
export const isSafeResumeSessionId = isSafeAgentLaunchSessionId

export function createAgentHistoryResumeService(deps: AgentHistoryResumeDeps) {
  const { loadConfig, cache, providers, runtimeService } = deps
  return {
    async resume(args: { projectId: string; sessionKey: string }): Promise<AgentHistoryResumeResult> {
      const project = loadConfig().projects.find((candidate) => projectIdFromPath(candidate.path) === args.projectId)
      if (!project) return { ok: false, reason: 'SESSION_NOT_FOUND' }
      const row = cache?.listByProject(args.projectId).find((item) => item.sessionKey === args.sessionKey)
      if (!row) return { ok: false, reason: 'SESSION_NOT_FOUND' }
      const view = JSON.parse(row.dataJson) as { sessionId?: string | null; agent?: string }
      const agent = view.agent ?? row.providerId
      // 续聊 = 能力已验证（provider 声明）+ 模板知道续聊参数（provider 自带 launch 或内置表）。
      const provider = providers.find(agent)
      const template = resolveAgentLaunchTemplate(agent, providers)
      if (provider?.capabilities.nativeResume !== true || !template?.resumeArgs) return { ok: false, reason: 'RESUME_UNSUPPORTED' }
      if (!view.sessionId || !isSafeResumeSessionId(view.sessionId)) return { ok: false, reason: 'NO_SESSION_ID' }

      // 续聊参数由模板组装进 args，因此不再向 startRuntime 传 resumeSessionId（否则会话参数追加两次）。
      const profile = buildAgentLaunchProfile(template, { sessionId: view.sessionId }, { id: 'agent-history-resume-' + agent, name: `${agentHistoryAgentLabel(agent)} Resume` })
      const executionEnvironment: AgentHistoryExecutionEnvironment = detectProjectEnvironment(project.path) === 'ubuntu' ? 'wsl' : 'windows'
      try {
        const ok = await runtimeService.startRuntime(args.projectId, project.path, profile, agentLaunchCli(template))
        if (!ok) return { ok: false, reason: 'LAUNCH_FAILED' }
        return { ok: true, provider: agent, executionEnvironment }
      } catch {
        return { ok: false, reason: 'LAUNCH_FAILED' }
      }
    },
  }
}
