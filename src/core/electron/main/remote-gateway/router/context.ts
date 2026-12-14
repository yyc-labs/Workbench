import os from 'node:os'
import { basename } from 'node:path'
import type { RunTaskConfigReadResult, RunTaskProgressEvent } from '../../../../shared/runTasks'
import type { AppConfig, GitRepositorySnapshot } from '../../../../shared/types'
import type { ApprovalService } from '../../approval/approval-service'
import type { LocalAgentService } from '../../local-agent/agent-service'
import type { AgentSessionSubscriptionService } from '../agent-runtime/agent-session-subscription-service'
import type { RemoteAgentRuntimePort } from '../agent-runtime/agent-runtime-port'
import type { FileSubscriptionService } from '../files/file-subscription-service'
import type { GatewayEventBridge } from '../protocol/event-bridge'
import type { CommandJournal } from './command-journal'

export type RemoteRouterDeps = {
  approvals: ApprovalService
  localAgent: LocalAgentService
  loadConfig: () => AppConfig
  hostId: string
  appVersion: string
  journal: CommandJournal
  bridge: GatewayEventBridge
  /** 文件浏览的每连接订阅集合（docs/todo/27）。 */
  files: FileSubscriptionService
  /** 统一会话事件：按连接订阅投递。 */
  runtimeSubscriptions: AgentSessionSubscriptionService
  /** Agent Runtime 会话动作（native / acp / transcript 三源统一）。 */
  agentRuntime: RemoteAgentRuntimePort
  /** Git 只读快照（只注入读方法，写操作不进远程层）。 */
  git: {
    readGitRepositorySnapshot: (repoRoot: string, traceActionId?: string, options?: { lightweight?: boolean; changedFilesLimit?: number }) => Promise<GitRepositorySnapshot>
  }
  /** 运行任务只读视图：状态与日志尾部，不注入任何启停方法。 */
  runTasks: {
    getConfig: (projectPath: string) => RunTaskConfigReadResult
    getState: (projectId: string) => RunTaskProgressEvent | null
    getTaskOutput: (projectId: string, taskId: string) => string
  }
  now?: () => number
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

export function projectDisplayName(project: AppConfig['projects'][number]): string {
  const custom = project.customName?.trim()
  if (custom) return custom
  const base = basename(project.path)
  return base || project.path
}

export function hostName(): string {
  return os.hostname()
}
