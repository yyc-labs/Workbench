/**
 * Agent history IPC (docs/todo/19 stage 1e). The renderer passes projectId /
 * sessionKey only — never disk paths. Scope checks happen here and inside the
 * scan service against trusted project config.
 */
import { ipcMain, shell } from 'electron'
import { AGENT_HISTORY_AGENTS, AGENT_HISTORY_LIMITS, type AgentHistoryListArgs, type AgentHistorySearchArgs } from '../../../shared/types/agentHistory'
import type { AgentHistoryHandoffCreateArgs } from '../../../shared/types/agentHistoryHandoff'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/

/** Built-in literal ids plus dynamic provider ids (plan 20 stage 8). */
function isAgentProviderId(value: unknown): boolean {
  return typeof value === 'string' && ((AGENT_HISTORY_AGENTS as readonly string[]).includes(value) || PROVIDER_ID_PATTERN.test(value))
}

function parseListArgs(payload: unknown): AgentHistoryListArgs {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid agent history list payload.')
  const request = payload as { projectId?: unknown; agent?: unknown; limit?: unknown; cursor?: unknown }
  if (typeof request.projectId !== 'string' || !request.projectId) throw new Error('Invalid agent history projectId.')
  if (request.agent !== undefined && !isAgentProviderId(request.agent)) throw new Error('Invalid agent history agent filter.')
  if (request.limit !== undefined && (typeof request.limit !== 'number' || !Number.isInteger(request.limit) || request.limit < 1 || request.limit > AGENT_HISTORY_LIMITS.maxPageSize)) {
    throw new Error('Invalid agent history limit.')
  }
  if (request.cursor !== undefined && typeof request.cursor !== 'string') {
    throw new Error('Invalid agent history cursor.')
  }
  return {
    projectId: request.projectId,
    ...(request.agent !== undefined ? { agent: request.agent as AgentHistoryListArgs['agent'] } : {}),
    ...(request.limit !== undefined ? { limit: request.limit } : {}),
    ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
  }
}

function parseResolveArgs(payload: unknown): { projectId: string; sessionKey: string } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid agent history resolve payload.')
  const request = payload as { projectId?: unknown; sessionKey?: unknown }
  if (typeof request.projectId !== 'string' || !request.projectId) throw new Error('Invalid agent history projectId.')
  if (typeof request.sessionKey !== 'string' || !request.sessionKey) throw new Error('Invalid agent history sessionKey.')
  return { projectId: request.projectId, sessionKey: request.sessionKey }
}

const watchSenders = new Map<string, Electron.WebContents>()

function parseProjectArgs(payload: unknown): { projectId: string } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid agent history watch payload.')
  const request = payload as { projectId?: unknown }
  if (typeof request.projectId !== 'string' || !request.projectId) throw new Error('Invalid agent history projectId.')
  return { projectId: request.projectId }
}

function parseSearchArgs(payload: unknown): AgentHistorySearchArgs {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid agent history search payload.')
  const request = payload as { projectId?: unknown; query?: unknown; agent?: unknown; limit?: unknown; cursor?: unknown }
  if (typeof request.query !== 'string' || !request.query.trim()) throw new Error('Invalid agent history search query.')
  if (request.projectId !== undefined && (typeof request.projectId !== 'string' || !request.projectId)) throw new Error('Invalid agent history search projectId.')
  if (request.agent !== undefined && !isAgentProviderId(request.agent)) {
    throw new Error('Invalid agent history search agent filter.')
  }
  if (request.limit !== undefined && (typeof request.limit !== 'number' || !Number.isInteger(request.limit) || request.limit < 1)) {
    throw new Error('Invalid agent history search limit.')
  }
  if (request.cursor !== undefined && (typeof request.cursor !== 'number' || request.cursor < 0)) {
    throw new Error('Invalid agent history search cursor.')
  }
  return {
    query: request.query,
    ...(request.projectId !== undefined ? { projectId: request.projectId } : {}),
    ...(request.agent !== undefined ? { agent: request.agent as AgentHistorySearchArgs['agent'] } : {}),
    ...(request.limit !== undefined ? { limit: request.limit } : {}),
    ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
  }
}

export function registerAgentHistoryIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.AGENT_HISTORY_LIST_SESSIONS, (_event, payload: unknown) => {
    return deps.agentHistoryService.listSessions(parseListArgs(payload))
  })

  ipcMain.handle(IPC.AGENT_HISTORY_READ_MESSAGES, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid agent history messages payload.')
    const value = payload as { projectId?: unknown; sessionKey?: unknown; agent?: unknown; before?: unknown; limit?: unknown }
    if (typeof value.projectId !== 'string' || !value.projectId || typeof value.sessionKey !== 'string' || !value.sessionKey || !isAgentProviderId(value.agent)) throw new Error('Invalid agent history messages identity.')
    if (typeof value.before !== 'number' || !Number.isInteger(value.before) || value.before < 0 || (value.limit !== undefined && (typeof value.limit !== 'number' || !Number.isInteger(value.limit) || value.limit < 1 || value.limit > 100))) throw new Error('Invalid agent history message page.')
    return deps.agentHistoryService.readMessages({ projectId: value.projectId, sessionKey: value.sessionKey, agent: value.agent as AgentHistoryListArgs['agent'] & string, before: value.before, limit: value.limit as number | undefined })
  })

  ipcMain.handle(IPC.AGENT_HISTORY_RESUME, (_event, payload: unknown) => {
    const args = parseResolveArgs(payload)
    return deps.agentHistoryResume.resume(args)
  })

  ipcMain.handle(IPC.AGENT_HISTORY_HANDOFF_CREATE, (_event, payload: unknown) => {
    const args = payload as AgentHistoryHandoffCreateArgs
    return deps.agentHistoryHandoff.create(args)
  })

  ipcMain.handle(IPC.AGENT_HISTORY_HANDOFF_LIST, () => {
    return deps.agentHistoryHandoff.list()
  })

  ipcMain.handle(IPC.AGENT_HISTORY_HANDOFF_CONFIRM, (_event, payload: unknown) => {
    const args = payload as { id: string; loaded: boolean }
    return deps.agentHistoryHandoff.confirm(args.id, args.loaded)
  })

  // 读转交上下文包：渲染层只给记录 id，路径由主进程从记录里取（会话文本里那串路径不可信）。
  ipcMain.handle(IPC.AGENT_HISTORY_HANDOFF_READ_PACKAGE, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid handoff package payload.')
    const request = payload as { id?: unknown }
    if (typeof request.id !== 'string' || !request.id) throw new Error('Invalid handoff package id.')
    return deps.agentHistoryHandoff.readPackage(request.id)
  })

  // 派发记录跳回会话：渲染层只给 projectId + 记录 id，锚点匹配在主进程做。
  ipcMain.handle(IPC.AGENT_HISTORY_MATCH_DISPATCH, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid agent history dispatch match payload.')
    const request = payload as { projectId?: unknown; dispatchId?: unknown }
    if (typeof request.projectId !== 'string' || !request.projectId) throw new Error('Invalid agent history projectId.')
    if (typeof request.dispatchId !== 'string' || !request.dispatchId) throw new Error('Invalid dispatch record id.')
    return deps.agentHistoryDispatch.match({ projectId: request.projectId, dispatchId: request.dispatchId })
  })

  ipcMain.handle(IPC.AGENT_HISTORY_SEARCH, (_event, payload: unknown) => {
    return deps.agentHistoryFulltext.search(parseSearchArgs(payload))
  })

  ipcMain.handle(IPC.AGENT_HISTORY_RESOLVE_SESSION_PATH, (_event, payload: unknown) => {
    const args = parseResolveArgs(payload)
    return deps.agentHistoryService.resolveSessionPath(args.projectId, args.sessionKey)
  })

  // Stage 4: watch lifecycle. The webContents sender is captured so the
  // change event goes back to the page that asked (multi-window safe).
  ipcMain.handle(IPC.AGENT_HISTORY_WATCH, (event, payload: unknown) => {
    const args = parseProjectArgs(payload)
    deps.agentHistoryWatch.watch(args.projectId)
    watchSenders.set(args.projectId, event.sender)
    return { ok: true }
  })

  ipcMain.handle(IPC.AGENT_HISTORY_UNWATCH, (_event, payload: unknown) => {
    const args = parseProjectArgs(payload)
    watchSenders.delete(args.projectId)
    deps.agentHistoryWatch.unwatch(args.projectId)
    return { ok: true }
  })

  // Stage 8 admin UI: provider JSON lives in userData; the renderer only ever
  // passes a provider id — file paths stay in the main process.
  ipcMain.handle(IPC.AGENT_HISTORY_PROVIDERS_LIST, () => deps.agentHistoryProviders.list())

  ipcMain.handle(IPC.AGENT_HISTORY_PROVIDERS_SET_ENABLED, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid provider toggle payload.')
    const request = payload as { id?: unknown; enabled?: unknown }
    if (typeof request.id !== 'string' || !PROVIDER_ID_PATTERN.test(request.id)) throw new Error('Invalid provider id.')
    if (typeof request.enabled !== 'boolean') throw new Error('Invalid provider enabled flag.')
    return deps.agentHistoryProviders.setEnabled(request.id, request.enabled)
  })

  ipcMain.handle(IPC.AGENT_HISTORY_PROVIDERS_REMOVE, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid provider remove payload.')
    const request = payload as { id?: unknown }
    if (typeof request.id !== 'string' || !PROVIDER_ID_PATTERN.test(request.id)) throw new Error('Invalid provider id.')
    return deps.agentHistoryProviders.remove(request.id)
  })

  ipcMain.handle(IPC.AGENT_HISTORY_PROVIDERS_OPEN_DIR, async () => {
    const failure = await shell.openPath(deps.agentHistoryProviders.getDir())
    return failure ? { ok: false } : { ok: true }
  })
}
