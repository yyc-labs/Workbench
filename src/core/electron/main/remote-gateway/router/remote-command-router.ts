import { z } from 'zod'
import { HANDSHAKE_METHODS, isRemoteMethod, MAX_INFLIGHT_REQUESTS, METHOD_PARAMS_SCHEMAS, MUTATING_METHODS, type RemoteMethod, RemoteProtocolError, type RemoteRequest, type RemoteScope } from '../../../../../../packages/remote-protocol/src'
import type { RemoteConnection } from '../gateway/connection'
import { canCallMethod } from '../security/permission-policy'
import type { RemoteRouterDeps } from './context'
import { listModels } from './controllers/agent-controller'
import {
  ackRuntimeSession,
  archiveRuntimeSession,
  cancelRuntimeSession,
  createRuntimeSession,
  getRuntimeSessionHistory,
  listRuntimeAgents,
  listRuntimeSessions,
  loadRuntimeSession,
  removeRuntimeQueued,
  renameRuntimeSession,
  resolveRuntimeDelivery,
  sendRuntimePrompt,
  setRuntimeConfig,
  setRuntimeMode,
  setRuntimeModel,
  subscribeRuntimeSession,
  unsubscribeRuntimeSession,
} from './controllers/agent-session-controller'
import { listApprovals, respondApproval } from './controllers/approval-controller'
import { getDeviceInfo } from './controllers/device-controller'
import { listFiles, readFile, readFileBytes, subscribeFiles, unsubscribeFiles } from './controllers/files-controller'
import { listProjects } from './controllers/project-controller'
import { getGitStatus, getTaskOutput, getTasksStatus } from './controllers/project-insight-controller'
import { makeSystemController } from './controllers/system-controller'

type ParamsOf<M extends RemoteMethod> = z.infer<(typeof METHOD_PARAMS_SCHEMAS)[M]>

export class RemoteCommandRouter {
  private readonly deps: RemoteRouterDeps
  private readonly systemStatus: (deps: RemoteRouterDeps) => Promise<unknown>
  private readonly getActiveSessions: () => number

  constructor(deps: RemoteRouterDeps, getActiveSessions: () => number) {
    this.deps = deps
    this.getActiveSessions = getActiveSessions
    this.systemStatus = makeSystemController(getActiveSessions)
  }

  async handle(connection: RemoteConnection, request: RemoteRequest): Promise<void> {
    const { requestId, method } = request
    if (!connection.isAuthenticated) {
      connection.sendResponse(requestId, false, { error: { code: 'AUTH_REQUIRED', message: 'Authenticate before calling methods.' } })
      return
    }
    if (!isRemoteMethod(method) || HANDSHAKE_METHODS.includes(method as RemoteMethod)) {
      connection.sendResponse(requestId, false, { error: { code: 'UNKNOWN_METHOD', message: 'Unknown method.' } })
      return
    }
    if (!canCallMethod(connection.scopes, method)) {
      connection.sendResponse(requestId, false, { error: { code: 'PERMISSION_DENIED', message: 'The device lacks the required scope.' } })
      return
    }
    const schema = METHOD_PARAMS_SCHEMAS[method]
    const parsed = schema.safeParse(request.params ?? {})
    if (!parsed.success) {
      connection.sendResponse(requestId, false, { error: { code: 'INVALID_PARAMS', message: 'Parameters do not match the method schema.' } })
      return
    }
    if (connection.inflight >= MAX_INFLIGHT_REQUESTS) {
      connection.sendResponse(requestId, false, { error: { code: 'RATE_LIMITED', message: 'Too many concurrent requests.' } })
      return
    }

    connection.inflight += 1
    try {
      if (MUTATING_METHODS.includes(method)) {
        await this.handleMutating(connection, request, method, parsed.data)
      } else {
        const data = await this.execute(method, parsed.data, connection)
        connection.sendResponse(requestId, true, { data })
      }
    } finally {
      connection.inflight -= 1
    }
  }

  /**
   * 变更类方法：先写 accepted 再执行；跨重启的重复 requestId 由命令日志识别，
   * 命中 completed/running 直接回结果，unknown 要求客户端按快照核对（§7.3）。
   */
  private async handleMutating(connection: RemoteConnection, request: RemoteRequest, method: RemoteMethod, params: unknown): Promise<void> {
    const { journal } = this.deps
    const deviceId = connection.deviceId ?? ''
    const existing = journal.get(deviceId, request.requestId)
    if (existing) {
      switch (existing.status) {
        case 'completed':
          connection.sendResponse(request.requestId, true, { data: existing.result })
          return
        case 'running':
        case 'accepted':
          connection.sendResponse(request.requestId, true, { data: { status: 'running', runId: existing.runId } })
          return
        case 'unknown':
          connection.sendResponse(request.requestId, false, {
            error: { code: 'CONFLICT', message: 'Previous attempt outcome is unknown; reconcile with a snapshot before retrying.' },
          })
          return
        case 'failed':
          connection.sendResponse(request.requestId, false, {
            error: { code: 'INTERNAL', message: existing.error ?? 'The previous attempt failed.' },
          })
          return
      }
    }

    journal.begin(deviceId, request.requestId, method)
    journal.markRunning(deviceId, request.requestId)
    try {
      const data = await this.execute(method, params, connection)
      const runId = extractRunId(data)
      if (runId) journal.markRunning(deviceId, request.requestId, runId)
      journal.complete(deviceId, request.requestId, data)
      connection.sendResponse(request.requestId, true, { data })
    } catch (error) {
      const { code, message } = toErrorPayload(error)
      journal.fail(deviceId, request.requestId, message)
      connection.sendResponse(request.requestId, false, { error: { code, message } })
    }
  }

  private async execute(method: RemoteMethod, params: unknown, connection: RemoteConnection): Promise<unknown> {
    switch (method) {
      case 'events.replay': {
        const p = params as ParamsOf<'events.replay'>
        const events = this.deps.bridge.replayAfter(p.cursor)
        if (events === null) return { missed: true, streamId: this.deps.bridge.streamId, events: [] }
        // 重放与实时扇出同口径：缓冲里带 Scope 的事件按设备权限裁剪，避免只给 agent:read 的设备拿到正文。
        const visible = events.filter((entry) => entry.scope === null || connection.scopes.includes(entry.scope as RemoteScope))
        return { missed: false, streamId: this.deps.bridge.streamId, events: visible.slice(0, p.max ?? 500) }
      }
      case 'system.getStatus':
        return this.systemStatus(this.deps)
      case 'project.list':
        return listProjects(this.deps)
      case 'project.files.list':
        return listFiles(this.deps, params as ParamsOf<'project.files.list'>)
      case 'project.files.read':
        return readFile(this.deps, params as ParamsOf<'project.files.read'>)
      case 'project.files.readBytes':
        return readFileBytes(this.deps, params as ParamsOf<'project.files.readBytes'>)
      case 'project.files.subscribe':
        return subscribeFiles(this.deps, connection, params as ParamsOf<'project.files.subscribe'>)
      case 'project.files.unsubscribe':
        return unsubscribeFiles(this.deps, connection, params as ParamsOf<'project.files.unsubscribe'>)
      case 'project.git.status':
        return getGitStatus(this.deps, params as ParamsOf<'project.git.status'>)
      case 'project.tasks.status':
        return getTasksStatus(this.deps, params as ParamsOf<'project.tasks.status'>)
      case 'project.tasks.output':
        return getTaskOutput(this.deps, params as ParamsOf<'project.tasks.output'>)
      case 'agent.models.list':
        return listModels(this.deps)
      case 'agent.agents.list':
        return listRuntimeAgents(this.deps)
      case 'approval.list':
        return listApprovals(this.deps)
      case 'approval.respond':
        return respondApproval(this.deps, params as ParamsOf<'approval.respond'>)
      case 'device.getInfo':
        return getDeviceInfo(this.deps, connection)
      case 'agent.session.create':
        return createRuntimeSession(this.deps, params as ParamsOf<'agent.session.create'>)
      case 'agent.sessions.list':
        return listRuntimeSessions(this.deps, params as ParamsOf<'agent.sessions.list'>)
      case 'agent.session.history':
        return getRuntimeSessionHistory(this.deps, params as ParamsOf<'agent.session.history'>)
      case 'agent.session.load':
        return loadRuntimeSession(this.deps, params as ParamsOf<'agent.session.load'>)
      case 'agent.session.subscribe':
        return subscribeRuntimeSession(this.deps, connection, params as ParamsOf<'agent.session.subscribe'>)
      case 'agent.session.unsubscribe':
        return unsubscribeRuntimeSession(this.deps, connection, params as ParamsOf<'agent.session.unsubscribe'>)
      case 'agent.session.ack':
        return ackRuntimeSession(this.deps, connection, params as ParamsOf<'agent.session.ack'>)
      case 'agent.session.send':
        return sendRuntimePrompt(this.deps, params as ParamsOf<'agent.session.send'>)
      case 'agent.session.cancel':
        return cancelRuntimeSession(this.deps, params as ParamsOf<'agent.session.cancel'>)
      case 'agent.session.mode.set':
        return setRuntimeMode(this.deps, params as ParamsOf<'agent.session.mode.set'>)
      case 'agent.session.model.set':
        return setRuntimeModel(this.deps, params as ParamsOf<'agent.session.model.set'>)
      case 'agent.session.config.set':
        return setRuntimeConfig(this.deps, params as ParamsOf<'agent.session.config.set'>)
      case 'agent.session.archive':
        return archiveRuntimeSession(this.deps, params as ParamsOf<'agent.session.archive'>)
      case 'agent.session.rename':
        return renameRuntimeSession(this.deps, params as ParamsOf<'agent.session.rename'>)
      case 'agent.session.queue.remove':
        return removeRuntimeQueued(this.deps, params as ParamsOf<'agent.session.queue.remove'>)
      case 'agent.session.delivery.resolve':
        return resolveRuntimeDelivery(this.deps, params as ParamsOf<'agent.session.delivery.resolve'>)
      // @deprecated 旧版手机 CLI 通道；统一页面落地后删除。
      default:
        throw new RemoteProtocolError('UNKNOWN_METHOD', 'Unknown method.')
    }
  }

  getActiveSessionCount(): number {
    return this.getActiveSessions()
  }
}

function extractRunId(data: unknown): string | undefined {
  if (data && typeof data === 'object' && 'runId' in data) {
    const runId = (data as { runId?: unknown }).runId
    return typeof runId === 'string' ? runId : undefined
  }
  return undefined
}

export function toErrorPayload(error: unknown): { code: RemoteProtocolError['code']; message: string } {
  if (error instanceof RemoteProtocolError) return { code: error.code, message: error.message }
  if (error instanceof z.ZodError) return { code: 'INVALID_PARAMS', message: 'Parameters do not match the method schema.' }
  const remoteCode = (error as { remoteCode?: unknown })?.remoteCode
  if (typeof remoteCode === 'string') return { code: remoteCode as RemoteProtocolError['code'], message: errorMessage(error) }
  return { code: 'INTERNAL', message: errorMessage(error) }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
