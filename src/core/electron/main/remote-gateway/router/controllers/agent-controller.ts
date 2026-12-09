import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import { listThreadSummaries, projectIdsFromConfig } from '../../agent-threads'
import { buildAgentSnapshot, buildThreadHistory } from '../../snapshot'
import { type RemoteRouterDeps, resolveModelId } from '../context'

export async function listThreads(deps: RemoteRouterDeps, params: { projectIds?: string[] }) {
  const threads = await listThreadSummaries(deps.localAgent, {
    ...(params.projectIds ? { projectIds: params.projectIds } : {}),
  })
  return { complete: true as const, threads }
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

export async function getSnapshot(deps: RemoteRouterDeps, params: { projectIds?: string[]; threadIds?: Array<{ projectId: string; threadId: string }>; maxThreads?: number }) {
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

export async function steerRun(deps: RemoteRouterDeps, params: { projectId: string; runId: string; prompt: string }) {
  const result = await deps.localAgent.steerRun(params.projectId, params.runId, { text: params.prompt })
  return { ok: result.accepted, ...(result.accepted ? {} : { error: result.reason ?? 'not-accepted' }) }
}

export async function cancelRun(deps: RemoteRouterDeps, params: { projectId: string; runId: string }) {
  const cancelled = deps.localAgent.cancelRun(params.projectId, params.runId)
  if (!cancelled) throw new RemoteProtocolError('NOT_FOUND', 'Run is not active.')
  return { ok: true }
}
