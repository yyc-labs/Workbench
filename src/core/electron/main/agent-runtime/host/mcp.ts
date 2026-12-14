/**
 * MCP Server 转发（docs/reference/agent-runtime-architecture.md §8.1 / §13.5）。
 *
 * 只转发当前项目 / 会话允许的 Server；凭据独立存储，不进命令参数、事件日志或通信面板。
 * 这里提供作用域过滤与日志脱敏的纯函数，连接失败由上层原样回传 Agent。
 */
import { canonicalJson } from '../../../../shared/agentRuntime/sessionKeys'

export type McpScope = 'user' | 'project'

export interface McpServerConfig {
  id: string
  name: string
  scope: McpScope
  /** project scope 所属项目；user scope 为空 */
  projectId?: string
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  enabled?: boolean
}

export interface McpSelectionOptions {
  projectId: string | null
  /** 允许的作用域，默认 user + project */
  scopes?: McpScope[]
}

/** user 作用域全局生效；project 作用域只匹配当前项目。 */
export function selectMcpServers(configs: readonly McpServerConfig[], options: McpSelectionOptions): McpServerConfig[] {
  const scopes = new Set(options.scopes ?? ['user', 'project'])
  return configs.filter((config) => {
    if (config.enabled === false) return false
    if (!scopes.has(config.scope)) return false
    if (config.scope === 'project') return options.projectId !== null && config.projectId === options.projectId
    return true
  })
}

const SECRET_KEY = /authorization|api[-_]?key|token|secret|password|credential/i

function redactRecord(input: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!input) return undefined
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) result[key] = SECRET_KEY.test(key) ? '[redacted]' : value
  return result
}

/** 通信面板 / 事件日志用：去掉凭据与 URL 里的敏感查询参数。 */
export function sanitizeMcpServersForLog(servers: readonly McpServerConfig[]): Array<Record<string, unknown>> {
  return servers.map((server) => ({
    id: server.id,
    name: server.name,
    scope: server.scope,
    projectId: server.projectId,
    command: server.command,
    args: server.args,
    url: server.url ? server.url.replace(/([?&](?:key|token|secret|password)=)[^&]*/gi, '$1[redacted]') : undefined,
    env: redactRecord(server.env),
    headers: redactRecord(server.headers),
  }))
}

/** 会话级稳定性指纹：排序后取 canonical JSON，用于「配置是否变化」判断。 */
export function mcpServersFingerprint(servers: readonly McpServerConfig[]): string {
  return canonicalJson([...servers].sort((left, right) => left.id.localeCompare(right.id)).map((server) => ({ id: server.id, scope: server.scope, projectId: server.projectId, command: server.command, args: server.args, url: server.url })))
}
