import os from 'node:os'
import { basename } from 'node:path'
import type { AppConfig } from '../../../../shared/types'
import type { ApprovalService } from '../../approval/approval-service'
import type { LocalAgentService } from '../../local-agent/agent-service'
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
