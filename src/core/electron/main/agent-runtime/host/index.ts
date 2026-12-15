/**
 * Host Services 统一门面（docs/reference/agent-runtime-architecture.md §8.1）。
 *
 * 把 ACP 的 fs / terminal / permission / elicitation / mcp 请求分派到各 Host 服务；
 * 广告能力与真实实现一一对应，缺哪块就把对应广告置 false。
 */
import type { AgentElicitationRequest, AgentPermissionRequest, AgentSessionRef, HostCapabilityAdvertisement } from '../../../../shared/agentRuntime/types'
import { JSONRPC_INVALID_PARAMS, JSONRPC_METHOD_NOT_FOUND, JsonRpcError } from '../connection/jsonrpc'
import { type ElicitationResponse, HostElicitationService } from './elicitation'
import { HostFilesystemService } from './filesystem'
import { type McpServerConfig, sanitizeMcpServersForLog, selectMcpServers } from './mcp'
import { HOST_METHODS, normalizeHostMethod } from './methods'
import { type HostPermissionDecision, HostPermissionService } from './permission'
import type { HostRequestScope } from './scope'
import { HostTerminalService } from './terminal'

export interface HostServicesOptions {
  filesystem?: HostFilesystemService
  terminal?: HostTerminalService
  permission?: HostPermissionService
  elicitation?: HostElicitationService
  /** 当前项目作用域的 MCP Server 列表 */
  mcpServers?: () => readonly McpServerConfig[]
  /** 当前项目 id，用于 MCP 作用域过滤 */
  projectId?: () => string | null
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Params must be an object')
  return value as Record<string, unknown>
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== 'string' || !value) throw new JsonRpcError(JSONRPC_INVALID_PARAMS, `Missing ${key}`)
  return value
}

export class HostServices {
  private readonly options: HostServicesOptions

  constructor(options: HostServicesOptions) {
    this.options = options
  }

  advertisement(): HostCapabilityAdvertisement {
    const elicitation = this.options.elicitation
    return {
      // fs / terminal 实现保留在本门面，但不对 agent 声明：ACP agent 一律用自身内置工具。
      // 广告字段仍保留（类型契约不变），恒为 false，合成的 clientCapabilities 里不会出现 fs / terminal。
      filesystem: { readTextFile: false, writeTextFile: false },
      terminal: {
        create: false,
        output: false,
        waitForExit: false,
        kill: false,
        release: false,
      },
      permissions: { request: !!this.options.permission },
      elicitation: { form: !!elicitation, url: !!elicitation },
      mcp: { forward: typeof this.options.mcpServers === 'function' },
    }
  }

  async handleRequest(method: string, params: unknown, scope?: HostRequestScope): Promise<unknown> {
    const record = asRecord(params ?? {})
    const sessionId = typeof record.sessionId === 'string' ? record.sessionId : undefined
    const scopeFields = {
      ...(sessionId ? { sessionId } : {}),
      ...(scope ? { scope } : {}),
    }
    switch (normalizeHostMethod(method)) {
      case HOST_METHODS.fsReadTextFile: {
        if (!this.options.filesystem) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Filesystem is not available')
        return this.options.filesystem.readTextFile({
          path: requiredString(record, 'path'),
          line: typeof record.line === 'number' ? record.line : undefined,
          limit: typeof record.limit === 'number' ? record.limit : undefined,
          ...scopeFields,
        })
      }
      case HOST_METHODS.fsWriteTextFile: {
        if (!this.options.filesystem) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Filesystem is not available')
        const content = record.content
        if (typeof content !== 'string') throw new JsonRpcError(JSONRPC_INVALID_PARAMS, 'Missing content')
        await this.options.filesystem.writeTextFile({ path: requiredString(record, 'path'), content, ...scopeFields })
        return null
      }
      case HOST_METHODS.terminalCreate: {
        if (!this.options.terminal) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Terminal is not available')
        return this.options.terminal.create({
          command: requiredString(record, 'command'),
          args: Array.isArray(record.args) ? record.args.filter((item): item is string => typeof item === 'string') : undefined,
          cwd: typeof record.cwd === 'string' ? record.cwd : undefined,
          env: typeof record.env === 'object' && record.env !== null ? (record.env as Record<string, string>) : undefined,
          ...scopeFields,
        })
      }
      case HOST_METHODS.terminalOutput: {
        if (!this.options.terminal) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Terminal is not available')
        return this.options.terminal.output(requiredString(record, 'terminalId'))
      }
      case HOST_METHODS.terminalWaitForExit: {
        if (!this.options.terminal) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Terminal is not available')
        return this.options.terminal.waitForExit(requiredString(record, 'terminalId'), typeof record.timeoutMs === 'number' ? record.timeoutMs : undefined)
      }
      case HOST_METHODS.terminalKill: {
        if (!this.options.terminal) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Terminal is not available')
        await this.options.terminal.kill(requiredString(record, 'terminalId'))
        return null
      }
      case HOST_METHODS.terminalRelease: {
        if (!this.options.terminal) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'Terminal is not available')
        await this.options.terminal.release(requiredString(record, 'terminalId'))
        return null
      }
      case HOST_METHODS.mcpServers: {
        if (!this.options.mcpServers) throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, 'MCP forwarding is not available')
        const selected = selectMcpServers(this.options.mcpServers(), { projectId: this.options.projectId?.() ?? null })
        return { servers: sanitizeMcpServersForLog(selected) }
      }
      default:
        throw new JsonRpcError(JSONRPC_METHOD_NOT_FOUND, `Host method not found: ${method}`)
    }
  }

  requestPermission(request: AgentPermissionRequest): Promise<HostPermissionDecision | null> {
    if (!this.options.permission) return Promise.resolve(null)
    return this.options.permission.handle(request)
  }

  /** 审批卡展示用的选项：危险动作不暴露 allow-always（D2）；无权限服务时原样返回。 */
  visibleOptions(request: AgentPermissionRequest): AgentPermissionRequest['options'] {
    return this.options.permission?.visibleOptions(request) ?? request.options
  }

  respondElicitation(request: AgentElicitationRequest, action: 'accept' | 'decline' | 'cancel', answers?: Record<string, unknown>): Promise<ElicitationResponse> {
    if (!this.options.elicitation) return Promise.resolve({ action: 'cancel' })
    return this.options.elicitation.respond(request, action, answers)
  }

  /** 会话取消 / 断线时作废审批与「始终允许」。 */
  invalidateSession(ref: AgentSessionRef): void {
    this.options.permission?.invalidateSession(ref)
  }
}
