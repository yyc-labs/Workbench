import os from 'node:os'
import { basename } from 'node:path'
import type { CliTranscriptMessage, CliTranscriptSession } from '../../../../shared/cliTranscript'
import type { RunTaskConfigReadResult, RunTaskProgressEvent } from '../../../../shared/runTasks'
import type { AppConfig, GitRepositorySnapshot } from '../../../../shared/types'
import type { ApprovalService } from '../../approval/approval-service'
import type { LocalAgentService } from '../../local-agent/agent-service'
import type { CliSessionSubscriptionService } from '../cli/cli-session-subscription-service'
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
  /** CLI 会话正文的每连接订阅集合。 */
  cliSubscriptions: CliSessionSubscriptionService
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
  /** CLI Agent transcript 只读视图（磁盘 jsonl + Hook 归属），不注入任何写方法。 */
  cliTranscript: {
    listSessions: (projectId?: string) => CliTranscriptSession[]
    getSessionHistory: (sessionId: string, before?: number, limit?: number) => CliTranscriptMessage[]
    /** 订阅时确认会话存在并绑定文件游标。 */
    findFileBySessionId: (sessionId: string) => string | null
    /** 订阅回执里的当前消息数。 */
    getSessionMessageCount: (sessionId: string) => number
  }
  now?: () => number
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}

export function resolveModelId(config: AppConfig, requested?: string): string | null {
  const models = config.localAgent?.models ?? []
  const byRequest = requested ? models.find((model) => model.id === requested) : undefined
  if (byRequest) return byRequest.id
  const active = models.find((model) => model.id === config.localAgent?.activeModelId)
  if (active) return active.id
  return models[0]?.id ?? null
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
