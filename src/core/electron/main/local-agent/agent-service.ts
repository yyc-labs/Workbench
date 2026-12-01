import {
  DEFAULT_LOCAL_AGENT_CONFIG,
  type LocalAgentChatMessage,
  type LocalAgentConfig,
  type LocalAgentImportResult,
  type LocalAgentImportSource,
  type LocalAgentMessage,
  type LocalAgentModelConfig,
  type LocalAgentRespondApprovalRequest,
  type LocalAgentRunDetail,
  type LocalAgentRunEvent,
  type LocalAgentRunSummary,
  type LocalAgentStartRunRequest,
  type LocalAgentStartRunResult,
  type LocalAgentUndoResult,
  localAgentModelFromGatewayProvider,
  normalizeLocalAgentConfig,
} from '../../../shared/localAgent/types'
import { projectIdFromPath } from '../../../shared/rules'
import type { AppConfig } from '../../../shared/types'
import { EXCLUDED_DIRECTORIES, EXCLUDED_FILES } from '../project-file/shared'
import { createLocalAgentSupervisor } from './agent-supervisor'
import { type AgentExclusions, deleteTextFile, readTextState, writeTextFile } from './file-ops'
import type { LocalAgentWorkerStartRequest } from './protocol'
import { createLocalAgentRunRepository } from './run-repository'

export interface LocalAgentServiceDependencies {
  getUserDataPath: () => string
  loadConfig: () => AppConfig
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>
  getWslDistro: () => string
  getPreferredShell?: () => string | undefined
  emitEvent: (event: LocalAgentRunEvent) => void
  workerPath: string
}

export type LocalAgentService = ReturnType<typeof createLocalAgentService>

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function buildLegacyContext(messages: LocalAgentMessage[]): LocalAgentChatMessage[] {
  const context: LocalAgentChatMessage[] = []
  for (const message of messages) {
    if (message.role === 'user' || message.role === 'assistant') {
      if (message.content.trim()) context.push({ role: message.role, content: message.content.slice(0, 8_000) })
      continue
    }
    if (message.role === 'tool' && message.tool) {
      context.push({ role: 'assistant', content: `[tool ${message.tool.name}] ${message.tool.summary ?? ''}`.slice(0, 4_000) })
    }
  }
  return context.slice(-40)
}

export function createLocalAgentService(dependencies: LocalAgentServiceDependencies) {
  const repository = createLocalAgentRunRepository(dependencies.getUserDataPath)
  const supervisor = createLocalAgentSupervisor({
    workerPath: dependencies.workerPath,
    getUserDataPath: dependencies.getUserDataPath,
    emitEvent: dependencies.emitEvent,
    onInterrupted: (projectId, runId, reason) => {
      void markInterrupted(projectId, runId, reason)
    },
  })

  // 应用重启后内存里的运行已不存在：把遗留的 running/waiting-approval 标记为中断。
  void (async () => {
    const runs = await repository.listRuns()
    for (const run of runs) {
      if (run.status !== 'running' && run.status !== 'waiting-approval') continue
      const record = await repository.readRunRecord(run.projectId, run.id)
      if (!record) continue
      await repository.saveRunRecord({ ...run, status: 'failed', error: 'Interrupted by app restart.', endedAt: Date.now(), pendingApproval: undefined }, record.changes)
    }
  })().catch(() => undefined)

  async function markInterrupted(projectId: string, runId: string, reason: string): Promise<void> {
    try {
      const record = await repository.readRunRecord(projectId, runId)
      if (!record) return
      if (record.summary.status !== 'running' && record.summary.status !== 'waiting-approval') return
      const summary: LocalAgentRunSummary = { ...record.summary, status: 'failed', error: reason, endedAt: Date.now(), pendingApproval: undefined }
      await repository.saveRunRecord(summary, record.changes)
      await repository.appendJournal(projectId, runId, 'run.worker-exit', { error: reason })
      dependencies.emitEvent({ kind: 'status', projectId, runId, status: 'failed', step: summary.step, error: reason, changeCount: summary.changeCount })
    } catch {
      // worker exit cleanup is best-effort
    }
  }

  function getConfig(): LocalAgentConfig {
    return normalizeLocalAgentConfig(dependencies.loadConfig().localAgent ?? DEFAULT_LOCAL_AGENT_CONFIG)
  }

  async function saveConfig(config: LocalAgentConfig): Promise<LocalAgentConfig> {
    const saved = await dependencies.updateConfig({ localAgent: normalizeLocalAgentConfig(config) })
    return normalizeLocalAgentConfig(saved.localAgent)
  }

  function projectPathFor(projectId: string): string | null {
    for (const project of dependencies.loadConfig().projects) {
      try {
        if (projectIdFromPath(project.path) === projectId) return project.path
      } catch {
        // ignore malformed project paths
      }
    }
    return null
  }

  function resolveExclusions(): AgentExclusions {
    const configured = dependencies.loadConfig().codeFileExclusions
    return {
      directories: configured?.directories ?? Array.from(EXCLUDED_DIRECTORIES),
      files: configured?.files ?? Array.from(EXCLUDED_FILES),
    }
  }

  async function importModels(source: LocalAgentImportSource): Promise<LocalAgentImportResult> {
    const config = getConfig()
    const imported: string[] = []
    const skipped: string[] = []
    const byId = new Map(config.models.map((model) => [model.id, model] as const))

    if (source === 'gateway') {
      const gateway = dependencies.loadConfig().aiGateway
      const routes = gateway?.modelRoutes ?? []
      for (const provider of gateway?.providers ?? []) {
        if (!provider.enabled) {
          skipped.push(`${provider.name || provider.id}: provider disabled`)
          continue
        }
        if (provider.protocol !== 'openai_chat') {
          skipped.push(`${provider.name || provider.id}: only openai_chat is supported`)
          continue
        }
        const model = localAgentModelFromGatewayProvider(provider)
        if (!model) {
          skipped.push(`${provider.id}: missing base URL`)
          continue
        }
        if (!model.model) {
          model.model = routes.find((route) => route.providerId === provider.id && route.enabled)?.model ?? ''
        }
        if (!model.model) {
          skipped.push(`${provider.name || provider.id}: no model name configured`)
          continue
        }
        model.enabled = true
        byId.set(model.id, model)
        imported.push(model.name)
      }
    } else {
      const aiCommit = dependencies.loadConfig().aiCommit
      const baseUrl = aiCommit?.apiBaseUrl?.trim()
      const modelName = aiCommit?.model?.trim()
      if (!baseUrl || !modelName) {
        skipped.push('ai-commit: base URL or model is not configured')
      } else {
        const model: LocalAgentModelConfig = {
          id: 'ai-commit-default',
          name: 'AI Commit Model',
          protocol: 'openai_chat',
          baseUrl,
          apiKey: aiCommit?.apiKey,
          model: modelName,
          source: 'import-ai-commit',
          importedFrom: 'ai-commit',
          enabled: true,
        }
        byId.set(model.id, model)
        imported.push(model.name)
      }
    }

    const next = normalizeLocalAgentConfig({ ...config, models: Array.from(byId.values()), activeModelId: config.activeModelId ?? Array.from(byId.keys())[0] })
    const saved = await saveConfig(next)
    return { config: saved, imported, skipped }
  }

  async function listRuns(projectId?: string): Promise<LocalAgentRunSummary[]> {
    return await repository.listRuns(projectId)
  }

  async function getThread(projectId: string, threadId: string): Promise<LocalAgentRunDetail[]> {
    return await repository.getThread(projectId, threadId)
  }

  async function startRun(request: LocalAgentStartRunRequest): Promise<LocalAgentStartRunResult> {
    const config = getConfig()
    if (!config.enabled) return { ok: false, error: 'Local Agent is disabled.' }
    const projectPath = projectPathFor(request.projectId)
    if (!projectPath) return { ok: false, error: 'Project not found.' }
    if (supervisor.hasActiveRun(request.projectId)) return { ok: false, error: 'This project already has a running Agent.' }
    const model = config.models.find((item) => item.id === request.modelId) ?? config.models.find((item) => item.id === config.activeModelId)
    if (!model) return { ok: false, error: 'Configure a local Agent model first.' }
    if (model.enabled === false) return { ok: false, error: 'This Agent model is disabled.' }
    if (model.protocol !== 'openai_chat') return { ok: false, error: 'Only openai_chat models are supported right now.' }
    if (!model.baseUrl.trim() || !model.model.trim()) return { ok: false, error: 'Model base URL or model name is missing.' }
    const prompt = request.prompt.trim()
    if (!prompt) return { ok: false, error: 'Prompt is required.' }
    if (prompt.length > 20_000) return { ok: false, error: 'Prompt is longer than 20000 characters.' }

    const threadId = request.threadId?.trim() || undefined
    let priorMessages: LocalAgentChatMessage[] | undefined
    if (threadId) {
      const threadRuns = (await repository.listRuns(request.projectId)).filter((run) => (run.threadId ?? run.id) === threadId).sort((a, b) => b.startedAt - a.startedAt)
      const latestRun = threadRuns[0]
      if (latestRun) {
        const stored = await repository.readContext(request.projectId, latestRun.id)
        priorMessages = stored ? stored.filter((message) => message.role !== 'system') : buildLegacyContext(await repository.readMessages(request.projectId, latestRun.id))
      }
    }

    const workerRequest: LocalAgentWorkerStartRequest = {
      model,
      maxSteps: config.maxSteps,
      maxFileWriteBytes: config.maxFileWriteBytes,
      commandPolicy: config.commandPolicy,
      exclusions: resolveExclusions(),
      prompt,
      threadId,
      priorMessages,
      wslDistro: dependencies.getWslDistro(),
      preferredShell: dependencies.getPreferredShell?.(),
    }
    return await supervisor.start(request.projectId, projectPath, workerRequest)
  }

  function cancelRun(projectId: string): boolean {
    return supervisor.cancel(projectId)
  }

  function respondApproval(request: LocalAgentRespondApprovalRequest): boolean {
    return supervisor.respondApproval(request.projectId, request.approvalId, request.approved)
  }

  async function undoRun(projectId: string, runId: string): Promise<LocalAgentUndoResult> {
    if (supervisor.hasActiveRun(projectId)) {
      return { ok: false, reverted: [], skipped: [], error: 'This project still has an active run.' }
    }
    const detail = await repository.readRun(projectId, runId)
    if (!detail) return { ok: false, reverted: [], skipped: [], error: 'Run not found.' }
    if (detail.summary.status === 'running' || detail.summary.status === 'waiting-approval') {
      return { ok: false, reverted: [], skipped: [], error: 'The run is still active.' }
    }
    const projectPath = detail.summary.projectPath
    const reverted: string[] = []
    const skipped: LocalAgentUndoResult['skipped'] = []

    for (const change of [...detail.changes].reverse()) {
      try {
        const current = await readTextState(projectPath, change.path)
        if (!current) {
          skipped.push({ path: change.path, reason: 'file is missing' })
          continue
        }
        if (current.sha256 !== change.afterSha) {
          skipped.push({ path: change.path, reason: 'file changed after the run' })
          continue
        }
        if (change.kind === 'create') {
          await deleteTextFile(projectPath, change.path)
          reverted.push(change.path)
          continue
        }
        const backup = await repository.readBackup(projectId, runId, change.seq)
        if (!backup) {
          skipped.push({ path: change.path, reason: 'backup is missing' })
          continue
        }
        await writeTextFile(projectPath, change.path, backup.content)
        reverted.push(change.path)
      } catch (error) {
        skipped.push({ path: change.path, reason: errorMessage(error) })
      }
    }

    detail.summary.status = 'undone'
    detail.summary.undoneAt = Date.now()
    detail.summary.pendingApproval = undefined
    await repository.appendJournal(projectId, runId, 'run.undo', { reverted, skipped })
    await repository.saveRunRecord(detail.summary, detail.changes)
    dependencies.emitEvent({ kind: 'status', projectId, runId, status: 'undone', step: detail.summary.step, error: detail.summary.error })
    return { ok: true, reverted, skipped }
  }

  return {
    getConfig,
    saveConfig,
    importModels,
    listRuns,
    getThread,
    startRun,
    cancelRun,
    respondApproval,
    undoRun,
    hasActiveRun: (projectId: string) => supervisor.hasActiveRun(projectId),
    dispose: () => supervisor.disposeAll(),
  }
}
