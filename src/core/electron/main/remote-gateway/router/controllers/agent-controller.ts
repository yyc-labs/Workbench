import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import { listThreadSummaries, projectIdsFromConfig } from '../../agent-threads'
import { buildAgentSnapshot, buildThreadHistory } from '../../snapshot'
import { type RemoteRouterDeps, resolveModelId } from '../context'
import { applyQueuePromptBudget } from '../queue-prompt-budget'

const DEFAULT_THREADS_PAGE_SIZE = 100

export async function listThreads(deps: RemoteRouterDeps, params: { projectIds?: string[]; limit?: number; cursor?: { updatedAt: number; id: string } }) {
  const threads = await listThreadSummaries(
    deps.localAgent,
    {
      ...(params.projectIds ? { projectIds: params.projectIds } : {}),
    },
    deps.loadConfig().localAgent,
  )
  // 全量会话会超出单帧上限：按 (updatedAt, id) 稳定倒序分页，客户端逐页取元信息。
  const ordered = [...threads].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  const cursor = params.cursor
  const remaining = cursor ? ordered.filter((thread) => thread.updatedAt < cursor.updatedAt || (thread.updatedAt === cursor.updatedAt && thread.id < cursor.id)) : ordered
  const limit = params.limit ?? DEFAULT_THREADS_PAGE_SIZE
  const page = remaining.slice(0, limit)
  const last = page[page.length - 1]
  const hasMore = remaining.length > page.length
  return {
    complete: !hasMore,
    threads: page,
    nextCursor: hasMore && last ? { updatedAt: last.updatedAt, id: last.id } : null,
  }
}

export async function getRunStatus(deps: RemoteRouterDeps, params: { projectId: string; runId: string }) {
  const runs = await deps.localAgent.listRuns(params.projectId)
  const run = runs.find((item) => item.id === params.runId)
  if (!run) throw new RemoteProtocolError('NOT_FOUND', 'Run not found.')
  return { run }
}

export async function getThreadHistory(deps: RemoteRouterDeps, params: { projectId: string; threadId: string; messageLimit?: number }) {
  return buildThreadHistory(deps.localAgent, params)
}

export async function getSnapshot(deps: RemoteRouterDeps, params: { projectIds?: string[]; threadIds?: Array<{ projectId: string; threadId: string }>; maxThreads?: number; perThreadLimit?: number; cursor?: { projectId: string; threadId: string }; since?: number }) {
  const config = deps.loadConfig()
  const result = await buildAgentSnapshot({ localAgent: deps.localAgent, config, bridge: deps.bridge, now: deps.now }, { ...params, projectIds: params.projectIds ?? projectIdsFromConfig(config) })
  return result
}

export async function createRun(deps: RemoteRouterDeps, params: { projectId: string; modelId?: string; prompt: string }) {
  const modelId = resolveModelId(deps.loadConfig(), params.modelId)
  if (!modelId) throw new RemoteProtocolError('CONFLICT', 'No local Agent model is configured on the desktop.')
  const result = await deps.localAgent.startRun({ projectId: params.projectId, modelId, prompt: params.prompt })
  if (!result.ok) throw new RemoteProtocolError('CONFLICT', result.error)
  return { ok: true, runId: result.runId, threadId: result.threadId }
}

export async function sendToThread(deps: RemoteRouterDeps, params: { projectId: string; threadId: string; modelId?: string; prompt: string }) {
  const modelId = resolveModelId(deps.loadConfig(), params.modelId)
  if (!modelId) throw new RemoteProtocolError('CONFLICT', 'No local Agent model is configured on the desktop.')
  const result = await deps.localAgent.startRun({
    projectId: params.projectId,
    threadId: params.threadId,
    modelId,
    prompt: params.prompt,
  })
  if (!result.ok) throw new RemoteProtocolError('CONFLICT', result.error)
  return { ok: true, runId: result.runId, threadId: result.threadId }
}

export async function setThreadArchived(deps: RemoteRouterDeps, params: { projectId: string; threadId: string; archived: boolean }) {
  const result = await deps.localAgent.setThreadArchived(params.projectId, params.threadId, params.archived)
  if (!result.ok) {
    const code = result.error === 'thread-not-found' ? 'NOT_FOUND' : result.error === 'thread-running' ? 'CONFLICT' : 'INTERNAL'
    throw new RemoteProtocolError(code, result.error ?? 'Archive failed.')
  }
  return { ok: true as const, archived: params.archived }
}

export async function steerRun(deps: RemoteRouterDeps, params: { projectId: string; runId: string; prompt: string }) {
  const result = await deps.localAgent.steerRun(params.projectId, params.runId, { text: params.prompt })
  return { ok: result.accepted, ...(result.accepted ? {} : { error: result.reason ?? 'not-accepted' }) }
}

export async function cancelRun(deps: RemoteRouterDeps, params: { projectId: string; runId: string }) {
  const cancelled = deps.localAgent.cancelRun(params.projectId, params.runId)
  if (!cancelled) throw new RemoteProtocolError('NOT_FOUND', 'Run is not active.')
  return { ok: true }
}

/**
 * 只下发可展示字段：凭据、baseUrl、环境变量名一律不出网。
 * `enabled === false` 的模型保留在列表里（手机会灰掉），因为电脑端也允许人工启用。
 */
export function listModels(deps: RemoteRouterDeps) {
  const config = deps.loadConfig()
  const models = (config.localAgent?.models ?? []).map((model) => ({
    id: model.id,
    name: model.name || model.model || model.id,
    ...(model.protocol ? { protocol: model.protocol } : {}),
    ...(model.model ? { model: model.model } : {}),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.supportsVision === undefined ? {} : { supportsVision: model.supportsVision }),
    ...(model.enabled === undefined ? {} : { enabled: model.enabled }),
  }))
  return { models, activeModelId: config.localAgent?.activeModelId ?? null }
}

/** 重命名会话标题：电脑侧会顺带上锁，不再由自动标题覆盖。 */
export async function renameThread(deps: RemoteRouterDeps, params: { projectId: string; threadId: string; title: string }) {
  const title = params.title.trim()
  if (!title) throw new RemoteProtocolError('INVALID_PARAMS', 'Title must not be empty.')
  const result = await deps.localAgent.renameThread(params.projectId, params.threadId, title)
  if (!result.ok) {
    const code = result.error === 'thread-not-found' ? 'NOT_FOUND' : result.error === 'invalid-title' ? 'INVALID_PARAMS' : 'CONFLICT'
    throw new RemoteProtocolError(code, result.error ?? 'Rename failed.')
  }
  return { ok: true as const, projectId: params.projectId, threadId: params.threadId, title }
}

/**
 * 发送队列（只读）：队列里的 run 可能还没落摘要，能拿到多少就给多少。
 * `title` 用电脑端已经生成的一行标题（来自 prompt），手机不用为看队列再拉整段正文。
 * `prompt` 只在需要用的时候才下发：手机「立即发送」把它交给已有的 `agent.steer`，
 * 与桌面输入卡里的「立即发送」同一条路（多余长度与单帧预算由 `applyQueuePromptBudget` 裁）。
 */
export async function listQueue(deps: RemoteRouterDeps, params: { projectId: string }) {
  const runIds = deps.localAgent.listQueued(params.projectId)
  if (runIds.length === 0) return { projectId: params.projectId, items: [] }
  let runs: Array<{ id: string; threadId?: string; createdAt?: number; startedAt?: number; title?: string; queuePosition?: number }> = []
  try {
    runs = await deps.localAgent.listRuns(params.projectId)
  } catch {
    runs = []
  }
  const byId = new Map(runs.map((run) => [run.id, run]))
  const items: Array<{ runId: string; threadId?: string; createdAt?: number; title?: string; queuePosition?: number; prompt?: string }> = []
  for (const runId of runIds) {
    const run = byId.get(runId)
    const prompt = await deps.localAgent.readQueuedPrompt(params.projectId, runId).catch(() => null)
    items.push({
      runId,
      ...(run?.threadId ? { threadId: run.threadId } : {}),
      ...(typeof run?.createdAt === 'number' ? { createdAt: run.createdAt } : {}),
      ...(run?.title ? { title: run.title } : {}),
      ...(typeof run?.queuePosition === 'number' ? { queuePosition: run.queuePosition } : {}),
      ...(prompt ? { prompt } : {}),
    })
  }
  return { projectId: params.projectId, items: applyQueuePromptBudget(items) }
}

/** 撤回排队项：只终结“还在排队”的 run，对运行中的不受影响。 */
export async function removeQueuedRun(deps: RemoteRouterDeps, params: { projectId: string; runId: string }) {
  const result = await deps.localAgent.removeQueued(params.projectId, params.runId)
  if (!result.ok) {
    const code = result.reason === 'not-found' ? 'NOT_FOUND' : 'CONFLICT'
    throw new RemoteProtocolError(code, result.reason ?? 'Remove from queue failed.')
  }
  return { ok: true as const, runId: params.runId }
}

/** 提前排队项：只在队列内改顺序，不立即启动也不删任何数据。 */
export async function promoteQueuedRun(deps: RemoteRouterDeps, params: { projectId: string; runId: string }) {
  const result = await deps.localAgent.promoteQueued(params.projectId, params.runId)
  if (!result.ok) {
    const code = result.reason === 'not-found' ? 'NOT_FOUND' : 'CONFLICT'
    throw new RemoteProtocolError(code, result.reason ?? 'Promote in queue failed.')
  }
  return { ok: true as const, runId: params.runId }
}

/** 子 Agent 轨迹只读：路径白名单（必须在线程目录内）由 repository 侧把关，越界一律拿不到。 */
export async function getSubagentTranscript(deps: RemoteRouterDeps, params: { path: string }) {
  let transcript: unknown = null
  try {
    transcript = await deps.localAgent.readSubagentTranscript(params.path)
  } catch {
    transcript = null
  }
  if (!transcript) return { path: params.path, unsupportedReason: 'not-found' as const }
  // 单帧 64KB：过大就不下发正文，手机提示去电脑上看。
  if (JSON.stringify(transcript).length > 48_000) return { path: params.path, unsupportedReason: 'size-limit' as const }
  return { path: params.path, transcript }
}
