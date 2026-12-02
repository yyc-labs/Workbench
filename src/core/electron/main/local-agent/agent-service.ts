import {
  DEFAULT_LOCAL_AGENT_CONFIG,
  DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW,
  type LocalAgentChatMessage,
  type LocalAgentCompressResult,
  type LocalAgentConfig,
  type LocalAgentImportResult,
  type LocalAgentImportSource,
  type LocalAgentLocale,
  type LocalAgentMessage,
  type LocalAgentModelConfig,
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
import type { ApprovalService } from '../approval/approval-service'
import { translateMain } from '../mainI18n'
import { EXCLUDED_DIRECTORIES, EXCLUDED_FILES } from '../project-file/shared'
import { createLocalAgentSupervisor } from './agent-supervisor'
import { buildCompressionRequest, buildSummaryMessage, estimateMessagesTokens, planContextCompression, rescaleUsageAfterCompression } from './context-compression'
import { type AgentExclusions, deleteTextFile, readTextState, writeTextFile } from './file-ops'
import { requestChatCompletion } from './llm-client'
import type { LocalAgentAppToolExecutor, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest } from './protocol'
import { createLocalAgentRunRepository } from './run-repository'

export interface LocalAgentServiceDependencies {
  getUserDataPath: () => string
  loadConfig: () => AppConfig
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>
  getWslDistro: () => string
  getPreferredShell?: () => string | undefined
  emitEvent: (event: LocalAgentRunEvent) => void
  workerPath: string
  approvals: ApprovalService
  appTools: LocalAgentAppToolExecutor
  /** Shell pool execution for approved run_command calls (one-shot fallback inside). */
  runCommand: (request: LocalAgentRunCommandRequest, signal: AbortSignal) => Promise<LocalAgentRunCommandResult>
  warmShell?: (projectId: string, projectPath: string, wslDistro: string, preferredShell?: string) => void
  releaseShells?: (projectId: string) => void
  getLocale: () => LocalAgentLocale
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
    approvals: dependencies.approvals,
    appTools: dependencies.appTools,
    runCommand: dependencies.runCommand,
    warmShell: dependencies.warmShell,
    releaseShells: dependencies.releaseShells,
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

  function resolveCompressionModel(config: LocalAgentConfig, latest: LocalAgentRunSummary): LocalAgentModelConfig | null {
    for (const id of [config.compression.modelId, latest.modelId, config.activeModelId]) {
      if (!id) continue
      const model = config.models.find((item) => item.id === id && item.enabled !== false)
      if (model && model.protocol === 'openai_chat') return model
    }
    return config.models.find((item) => item.enabled !== false && item.protocol === 'openai_chat') ?? null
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

  /** 落盘的模型侧上下文：就是每次请求裁剪后真正送出的那份。 */
  async function getRunContext(projectId: string, runId: string): Promise<LocalAgentChatMessage[]> {
    return (await repository.readContext(projectId, runId)) ?? []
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
        // 只丢弃首条系统提示词（每轮会重新生成）；压缩摘要也是 system 消息，必须保留。
        priorMessages = stored ? stored.filter((message, index) => !(message.role === 'system' && index === 0)) : buildLegacyContext(await repository.readMessages(request.projectId, latestRun.id))
      }
    }

    const compressionConfig = config.compression
    const compressionModel = (compressionConfig.modelId ? config.models.find((item) => item.id === compressionConfig.modelId && item.enabled !== false) : undefined) ?? model
    const compression = compressionConfig.enabled && compressionModel.protocol === 'openai_chat' ? { thresholdPercent: compressionConfig.thresholdPercent, keepPercent: compressionConfig.keepPercent, model: compressionModel } : undefined

    const workerRequest: LocalAgentWorkerStartRequest = {
      model,
      maxFileWriteBytes: config.maxFileWriteBytes,
      commandPolicy: config.commandPolicy,
      exclusions: resolveExclusions(),
      prompt,
      threadId,
      priorMessages,
      wslDistro: dependencies.getWslDistro(),
      preferredShell: dependencies.getPreferredShell?.(),
      locale: dependencies.getLocale(),
      compression,
    }
    return await supervisor.start(request.projectId, projectPath, workerRequest)
  }

  function cancelRun(projectId: string): boolean {
    return supervisor.cancel(projectId)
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

  /** 手动压缩：把线程最近一轮的上下文早期部分摘要掉，写回 context.json 并留审计。 */
  async function compressContext(request: { projectId: string; threadId: string }): Promise<LocalAgentCompressResult> {
    if (supervisor.hasActiveRun(request.projectId)) return { ok: false, errorCode: 'active-run', error: 'The project still has an active run.' }
    const config = getConfig()
    const threadRuns = (await repository.listRuns(request.projectId)).filter((run) => (run.threadId ?? run.id) === request.threadId).sort((a, b) => b.startedAt - a.startedAt)
    const latest = threadRuns[0]
    if (!latest) return { ok: false, errorCode: 'run-not-found', error: 'Run not found.' }
    const stored = await repository.readContext(request.projectId, latest.id)
    if (!stored || stored.length === 0) return { ok: false, errorCode: 'no-context', error: 'No saved context to compress.' }
    const systemMessage = stored[0]?.role === 'system' ? stored[0] : undefined
    const conversation = systemMessage ? stored.slice(1) : stored
    const model = resolveCompressionModel(config, latest)
    if (!model) return { ok: false, errorCode: 'no-model', error: 'Configure an openai_chat model before compressing.' }
    const window = model.contextWindow && model.contextWindow > 0 ? model.contextWindow : DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW
    const plan = planContextCompression(conversation, { contextWindow: window, keepPercent: config.compression.keepPercent, allowWithinTurn: true })
    if (!plan) return { ok: false, errorCode: 'nothing-to-compress', error: 'Not enough history to compress.' }
    try {
      // 摘要按约 90ms 节流推到界面，和运行时的流式预览同频。
      let lastProgressAt = 0
      const response = await requestChatCompletion({
        model,
        messages: buildCompressionRequest(plan.head),
        tools: [],
        signal: new AbortController().signal,
        timeoutMs: 120_000,
        onStreamSnapshot: (snapshot) => {
          const now = Date.now()
          if (now - lastProgressAt < 90) return
          lastProgressAt = now
          dependencies.emitEvent({ kind: 'compress-progress', projectId: request.projectId, threadId: request.threadId, content: snapshot.content })
        },
      })
      const summary = response.content.trim()
      if (!summary) return { ok: false, errorCode: 'empty-summary', error: 'The model returned an empty summary.' }
      await repository.saveContext(request.projectId, latest.id, [...(systemMessage ? [systemMessage] : []), buildSummaryMessage(summary), ...plan.tail])
      const messages = await repository.readMessages(request.projectId, latest.id)
      messages.push({ id: `system-compress-${Date.now()}`, role: 'system', content: translateMain(dependencies.getLocale(), 'localAgent.context.compressed', { count: plan.head.length }), at: Date.now(), compressSummary: summary })
      await repository.saveMessages(request.projectId, latest.id, messages)
      await repository.appendJournal(request.projectId, latest.id, 'context.compress', {
        headMessages: plan.head.length,
        tailMessages: plan.tail.length,
        summary: summary.slice(0, 4_000),
        usage: response.usage,
        durationMs: response.durationMs,
        manual: true,
      })
      const record = await repository.readRunRecord(request.projectId, latest.id)
      if (record) {
        const patch: Partial<LocalAgentRunSummary> = { compressionCount: (record.summary.compressionCount ?? 0) + 1 }
        const { contextBreakdown, contextTokens } = record.summary
        if (contextBreakdown && typeof contextTokens === 'number') {
          Object.assign(patch, rescaleUsageAfterCompression(contextBreakdown, contextTokens, estimateMessagesTokens(conversation), estimateMessagesTokens([buildSummaryMessage(summary), ...plan.tail])))
        }
        await repository.saveRunRecord({ ...record.summary, ...patch }, record.changes)
      }
      return { ok: true, beforeMessages: conversation.length, afterMessages: plan.tail.length + 1, summary: summary.slice(0, 2_000) }
    } catch (error) {
      return { ok: false, errorCode: 'failed', error: errorMessage(error) }
    }
  }

  return {
    getConfig,
    saveConfig,
    importModels,
    listRuns,
    getThread,
    getRunContext,
    startRun,
    cancelRun,
    compressContext,
    undoRun,
    hasActiveRun: (projectId: string) => supervisor.hasActiveRun(projectId),
    dispose: () => supervisor.disposeAll(),
  }
}
