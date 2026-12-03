import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isActiveLocalAgentStatus, type LocalAgentRunInterruption, serializeLocalAgentRunInterruption } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentCheckpointPreview, LocalAgentCheckpointRestoreResult } from '../../../shared/localAgent/types'
import {
  DEFAULT_LOCAL_AGENT_CONFIG,
  DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW,
  type LocalAgentChangeDiffResult,
  type LocalAgentChatMessage,
  type LocalAgentCompressResult,
  type LocalAgentConfig,
  type LocalAgentFileAttachment,
  type LocalAgentImageAttachment,
  type LocalAgentImportResult,
  type LocalAgentImportSource,
  type LocalAgentInterjectionInput,
  type LocalAgentLocale,
  type LocalAgentMessage,
  type LocalAgentModelConfig,
  type LocalAgentRunContextView,
  type LocalAgentRunDetail,
  type LocalAgentRunEvent,
  type LocalAgentRunStatus,
  type LocalAgentRunSummary,
  type LocalAgentStartRunRequest,
  type LocalAgentStartRunResult,
  type LocalAgentSteerInput,
  type LocalAgentSteerResult,
  type LocalAgentStoragePaths,
  type LocalAgentUndoResult,
  localAgentModelFromGatewayProvider,
  normalizeLocalAgentConfig,
} from '../../../shared/localAgent/types'
import { projectIdFromPath } from '../../../shared/rules'
import type { AppConfig } from '../../../shared/types'
import type { ApprovalService } from '../approval/approval-service'
import { translateMain } from '../mainI18n'
import { EXCLUDED_DIRECTORIES, EXCLUDED_FILES } from '../project-file/shared'
import { isBackgroundAccessAllowed } from '../wsl-background-access'
import { createLocalAgentSupervisor } from './agent-supervisor'
import { captureRunCheckpoint, previewCheckpointRestore, pruneOrphanCheckpoints, restoreCheckpointFiles } from './checkpoint'
import { buildCompressionRequest, buildSummaryMessage, estimateMessagesTokens, planContextCompression, rescaleUsageAfterCompression } from './context-compression'
import { resolveContinuationContext, runReachedModel } from './continuation-context'
import { type AgentExclusions, deleteAbsoluteTextFile, deleteTextFile, readAbsoluteTextState, readTextState, writeAbsoluteTextFile, writeTextFile } from './file-ops'
import { decodeImageDataUrl, normalizeImageForModel } from './image-normalize'
import { requestChatCompletion } from './llm-client'
import type { LocalAgentAppToolExecutor, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest } from './protocol'
import { createLocalAgentRunRepository } from './run-repository'
import { migrateLegacyLocalAgentStorage } from './storage-migration'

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

const MAX_IMAGE_ATTACHMENTS = 4
const MAX_FILE_ATTACHMENTS = 10
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function buildRunTitle(prompt: string): string {
  const line = prompt
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find(Boolean)
  return (line ?? 'Agent run').slice(0, 80)
}

/** 文件附件归一化：startRun 与 steerRun 共用，保证两处校验一致。 */
async function resolveMessageFiles(projectPath: string, sourceFiles: LocalAgentFileAttachment[]): Promise<{ ok: true; files: LocalAgentFileAttachment[] } | { ok: false; error: string }> {
  if (sourceFiles.length > MAX_FILE_ATTACHMENTS) return { ok: false, error: `At most ${MAX_FILE_ATTACHMENTS} files per message.` }
  const files: LocalAgentFileAttachment[] = []
  const seenFilePaths = new Set<string>()
  for (const item of sourceFiles) {
    const rawPath = typeof item?.path === 'string' ? item.path.trim() : ''
    if (!rawPath || !path.isAbsolute(rawPath)) return { ok: false, error: `Invalid file path: ${rawPath || '(empty)'}` }
    if (seenFilePaths.has(rawPath)) continue
    seenFilePaths.add(rawPath)
    const kind: 'file' | 'directory' = item.kind === 'directory' ? 'directory' : 'file'
    let stat: Stats
    try {
      stat = await fs.stat(rawPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: false, error: `File not found: ${rawPath}` }
      return { ok: false, error: errorMessage(error) }
    }
    if (kind === 'directory' ? !stat.isDirectory() : !stat.isFile()) return { ok: false, error: kind === 'directory' ? `Not a folder: ${rawPath}` : `Not a file: ${rawPath}` }
    // 项目内只传相对路径（模型按项目约定读）；项目外保留绝对路径，仅本次运行只读放行。
    const relative = path.relative(projectPath, rawPath)
    const inside = Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative)
    // 目录只能浏览项目内的：list_files 不接受项目外绝对路径。
    if (kind === 'directory' && !inside) return { ok: false, error: `Folders must be inside the project: ${rawPath}` }
    files.push({
      id: item.id || `file-${randomUUID().slice(0, 8)}`,
      name: item.name || path.basename(rawPath),
      path: rawPath,
      relativePath: inside ? relative.split(path.sep).join('/') : null,
      ...(kind === 'directory' ? { kind: 'directory' as const } : {}),
      size: kind === 'directory' ? undefined : stat.size,
    })
  }
  return { ok: true, files }
}

/** 图片附件在主进程内归一化：仅超限重编码，未超限原样分发。 */
function normalizeImageAttachment(item: LocalAgentImageAttachment): LocalAgentImageAttachment {
  const { buffer } = decodeImageDataUrl(item.dataUrl ?? '')
  const normalized = normalizeImageForModel({ buffer, mimeType: item.mimeType, width: item.width, height: item.height })
  if (!normalized.changed) return item
  return {
    ...item,
    mimeType: normalized.mimeType,
    dataUrl: `data:${normalized.mimeType};base64,${normalized.buffer.toString('base64')}`,
    width: normalized.width ?? item.width,
    height: normalized.height ?? item.height,
  }
}

export function createLocalAgentService(dependencies: LocalAgentServiceDependencies) {
  const repository = createLocalAgentRunRepository(dependencies.getUserDataPath)
  /** 队列内存索引（projectId → runId 顺序）：磁盘 queued-request.json 才是事实来源，这里只是快速索引。 */
  const queueIndex = new Map<string, string[]>()
  /** 已派发的占槽 run（projectId → runId）：覆盖「worker 尚未回报终态」的窗口，waiting-approval 同样占槽。 */
  const activeProjectRuns = new Map<string, string>()
  const pumpingProjects = new Set<string>()

  /** 中断会把仍处于 running/waiting-approval 的工具调用落成 interrupted，避免历史里一直转圈。 */
  async function markRunMessagesInterrupted(projectId: string, runId: string): Promise<void> {
    const messages = await repository.readMessages(projectId, runId)
    let changed = false
    const next = messages.map((message) => {
      if (!message.tool) return message
      if (message.tool.status !== 'running' && message.tool.status !== 'waiting-approval') return message
      changed = true
      return { ...message, tool: { ...message.tool, status: 'interrupted' as const } }
    })
    if (changed) await repository.saveMessages(projectId, runId, next)
  }

  const supervisor = createLocalAgentSupervisor({
    workerPath: dependencies.workerPath,
    getUserDataPath: dependencies.getUserDataPath,
    emitEvent: dependencies.emitEvent,
    onInterrupted: (projectId, runId, interruption) => {
      void markInterrupted(projectId, runId, interruption)
    },
    onRunTerminal: (projectId, runId) => {
      if (activeProjectRuns.get(projectId) === runId) activeProjectRuns.delete(projectId)
      schedulePumpAfterTerminal(projectId)
    },
    approvals: dependencies.approvals,
    appTools: dependencies.appTools,
    runCommand: dependencies.runCommand,
    warmShell: dependencies.warmShell,
    releaseShells: dependencies.releaseShells,
  })

  // 应用重启后内存里的运行已不存在：先迁移旧「每轮一目录」布局，再把遗留活动态标记为中断、重建队列索引。
  let readyPromise: Promise<void> | null = null
  const ensureReady = (): Promise<void> => (readyPromise ??= bootstrap())
  async function bootstrap(): Promise<void> {
    await migrateLegacyLocalAgentStorage(repository).catch(() => undefined)
    const runs = await repository.listRuns()
    const interruptedProjects = new Set<string>()
    for (const run of runs) {
      if (run.status !== 'running' && run.status !== 'waiting-approval' && run.status !== 'retrying') continue
      const record = await repository.readRunRecord(run.projectId, run.id)
      if (!record) continue
      await repository.saveRunRecord({ ...run, status: 'failed', error: serializeLocalAgentRunInterruption({ kind: 'app-restart' }), endedAt: Date.now(), pendingApproval: undefined }, record.changes)
      await markRunMessagesInterrupted(run.projectId, run.id).catch(() => undefined)
      await repository.appendJournal(run.projectId, run.id, 'run.interrupted', { kind: 'app-restart' }).catch(() => undefined)
      interruptedProjects.add(run.projectId)
    }
    const queuedRuns = runs.filter((run) => run.status === 'queued').sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0) || a.startedAt - b.startedAt)
    for (const run of queuedRuns) {
      const list = queueIndex.get(run.projectId) ?? []
      list.push(run.id)
      queueIndex.set(run.projectId, list)
    }
    for (const projectId of new Set([...interruptedProjects, ...queueIndex.keys()])) {
      void pump(projectId)
    }
    // 崩溃遗留的孤儿快照 ref 顺手清掉（每个项目一次 for-each-ref，非 git 目录静默跳过）。
    const liveRunIds = new Map<string, Set<string>>()
    for (const run of runs) {
      const set = liveRunIds.get(run.projectId) ?? new Set<string>()
      set.add(run.id)
      liveRunIds.set(run.projectId, set)
    }
    for (const project of dependencies.loadConfig().projects) {
      try {
        // 启动清理是后台行为：休眠 WSL 项目留到被显式打开后再处理，UNC 一碰就会冷启动。
        if (!isBackgroundAccessAllowed(project.path)) continue
        const id = projectIdFromPath(project.path)
        const live = liveRunIds.get(id)
        await pruneOrphanCheckpoints(project.path, (runId) => live?.has(runId) ?? false)
      } catch {
        // ignore malformed projects or missing git
      }
    }
  }
  void ensureReady().catch(() => undefined)

  async function markInterrupted(projectId: string, runId: string, interruption: LocalAgentRunInterruption): Promise<void> {
    try {
      const record = await repository.readRunRecord(projectId, runId)
      if (!record) return
      if (record.summary.status !== 'running' && record.summary.status !== 'waiting-approval' && record.summary.status !== 'retrying') return
      const error = serializeLocalAgentRunInterruption(interruption)
      const summary: LocalAgentRunSummary = { ...record.summary, status: 'failed', error, endedAt: Date.now(), pendingApproval: undefined }
      await repository.saveRunRecord(summary, record.changes)
      await markRunMessagesInterrupted(projectId, runId).catch(() => undefined)
      await repository.appendJournal(projectId, runId, 'run.interrupted', { kind: interruption.kind, ...(interruption.kind === 'worker-exit' && interruption.code !== undefined ? { code: interruption.code } : {}) }).catch(() => undefined)
      dependencies.emitEvent({ kind: 'status', projectId, runId, status: 'failed', step: summary.step, error, changeCount: summary.changeCount })
      if (activeProjectRuns.get(projectId) === runId) activeProjectRuns.delete(projectId)
      schedulePumpAfterTerminal(projectId)
    } catch {
      // worker exit cleanup is best-effort
    }
  }

  function getConfig(): LocalAgentConfig {
    return normalizeLocalAgentConfig(dependencies.loadConfig().localAgent ?? DEFAULT_LOCAL_AGENT_CONFIG)
  }

  async function saveConfig(config: LocalAgentConfig): Promise<LocalAgentConfig> {
    const saved = await dependencies.updateConfig({ localAgent: normalizeLocalAgentConfig(config) })
    const normalized = normalizeLocalAgentConfig(saved.localAgent)
    // 正在跑的 run 立即换用新策略：只影响之后发起的命令，已挂起的审批保持原决定流程。
    supervisor.applyPolicy({ commandPolicy: normalized.commandPolicy, commandAllowPatterns: [...normalized.commandAllowPatterns], commandDenyPatterns: [...normalized.commandDenyPatterns] }, normalized.retry)
    return normalized
  }

  function resolveCompressionModel(config: LocalAgentConfig, latest: LocalAgentRunSummary): LocalAgentModelConfig | null {
    for (const id of [config.compression.modelId, latest.modelId, config.activeModelId]) {
      if (!id) continue
      const model = config.models.find((item) => item.id === id && item.enabled !== false)
      if (model) return model
    }
    return config.models.find((item) => item.enabled !== false) ?? null
  }

  function resolveFallbackModel(config: LocalAgentConfig, primary: LocalAgentModelConfig): LocalAgentModelConfig | undefined {
    const model = config.fallbackModelId ? config.models.find((item) => item.id === config.fallbackModelId && item.enabled !== false) : undefined
    if (!model || model.id === primary.id) return undefined
    if (!model.baseUrl.trim() || !model.model.trim()) return undefined
    return model
  }

  function projectActive(projectId: string): boolean {
    return activeProjectRuns.has(projectId) || supervisor.hasActiveRun(projectId)
  }

  async function terminalizeQueued(summary: LocalAgentRunSummary, status: LocalAgentRunStatus, error: string): Promise<void> {
    const next: LocalAgentRunSummary = { ...summary, status, error, endedAt: Date.now() }
    await repository.saveRunRecord(next, []).catch(() => undefined)
    await repository.deleteQueuedRequest(summary.projectId, summary.id).catch(() => undefined)
    await repository.appendJournal(summary.projectId, summary.id, 'run.queued-terminal', { status, error }).catch(() => undefined)
    dependencies.emitEvent({ kind: 'status', projectId: summary.projectId, runId: summary.id, status, error, step: 0, changeCount: 0 })
  }

  /** 续聊上下文在派发时计算（入队时算会把排队期间的线程新历史漏掉）。 */
  async function resolvePriorMessages(projectId: string, threadId: string | undefined): Promise<LocalAgentChatMessage[] | undefined> {
    return await resolveContinuationContext(repository, projectId, threadId)
  }

  /**
   * 队列推进：真相在磁盘（run.json=queued + queued-request.json），这里只做调度。
   * 项目内并发恒为 1（预留 maxPerProject 扩展点）；全局受 maxGlobalConcurrentRuns 约束。
   */
  async function pump(projectId: string): Promise<void> {
    if (pumpingProjects.has(projectId)) return
    pumpingProjects.add(projectId)
    try {
      for (;;) {
        if (projectActive(projectId)) return
        const maxGlobal = getConfig().maxGlobalConcurrentRuns
        if (activeProjectRuns.size >= maxGlobal) return
        const queue = queueIndex.get(projectId)
        const runId = queue?.shift()
        if (!runId) {
          queueIndex.delete(projectId)
          return
        }
        const [snapshot, record] = await Promise.all([repository.readQueuedRequest(projectId, runId), repository.readRunRecord(projectId, runId)])
        if (!record || record.summary.status !== 'queued') {
          await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
          continue
        }
        if (!snapshot) {
          await terminalizeQueued(record.summary, 'failed', 'Queued request snapshot is missing.')
          continue
        }
        const projectPath = record.summary.projectPath || projectPathFor(projectId)
        if (!projectPath) {
          await terminalizeQueued(record.summary, 'failed', 'Project not found.')
          continue
        }
        // 派发前捕获 git 基线：只管命令侧副作用，文件工具改动仍归 undo journal。
        const capture = await captureRunCheckpoint(projectPath, runId).catch(
          (error) =>
            ({
              checkpointSkipped: 'capture-failed',
              checkpointError: error instanceof Error ? error.message : String(error),
            }) as Awaited<ReturnType<typeof captureRunCheckpoint>>,
        )
        if (Object.keys(capture).length > 0) {
          await repository.saveRunRecord({ ...record.summary, ...capture }, record.changes).catch(() => undefined)
        }
        if (capture.checkpointSkipped === 'capture-failed') {
          const message = capture.checkpointError ?? 'Git checkpoint capture failed.'
          await repository
            .appendJournal(projectId, runId, 'checkpoint.failed', {
              reason: capture.checkpointSkipped,
              error: message,
              baselineHead: capture.baselineHead ?? null,
            })
            .catch(() => undefined)
          await repository
            .appendDiagnostic(projectId, runId, {
              kind: 'checkpoint-failed',
              severity: 'error',
              message,
              code: capture.checkpointSkipped,
              projectPath,
              extra: { baselineHead: capture.baselineHead ?? null },
            })
            .catch(() => undefined)
        }
        const request: LocalAgentWorkerStartRequest = {
          ...snapshot.request,
          runId,
          // 排队期间可能改过重连设置：派发时用最新值，不必等下一轮。
          retry: getConfig().retry,
          priorMessages: await resolvePriorMessages(projectId, record.summary.threadId),
        }
        // 先占槽再派发：同一事件循环内不会有第二个 pump 通过检查。
        activeProjectRuns.set(projectId, runId)
        const result = await supervisor.start(projectId, projectPath, request)
        if (!result.ok) {
          activeProjectRuns.delete(projectId)
          await terminalizeQueued(record.summary, 'failed', result.error)
          continue
        }
        await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
        return
      }
    } finally {
      pumpingProjects.delete(projectId)
    }
  }

  /** 终态释放槽位后：先推本项目，再看全局槽位让其他项目的队列受益。 */
  function schedulePumpAfterTerminal(projectId: string): void {
    void pump(projectId).catch(() => undefined)
    for (const other of queueIndex.keys()) {
      if (other !== projectId) void pump(other).catch(() => undefined)
    }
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
        if (provider.protocol === 'openai_responses') {
          skipped.push(`${provider.name || provider.id}: openai_responses is not supported`)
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
    await ensureReady()
    return await repository.listRuns(projectId)
  }

  async function getThread(projectId: string, threadId: string): Promise<LocalAgentRunDetail[]> {
    await ensureReady()
    return await repository.getThread(projectId, threadId)
  }

  /** 会话落盘位置（排查用）：一个会话一套目录（消息/上下文/审计日志都在里面）。 */
  function getStoragePaths(projectId: string, threadId: string | null): LocalAgentStoragePaths {
    return {
      threadDir: threadId ? repository.threadDir(projectId, threadId) : null,
      runDir: null,
    }
  }

  /** 落盘的模型侧上下文：就是每次请求裁剪后真正送出的那份；未送达的轮次也展示当时组装的内容并标注。 */
  async function getRunContext(projectId: string, runId: string): Promise<LocalAgentRunContextView> {
    await ensureReady()
    const stored = (await repository.readContext(projectId, runId)) ?? []
    const messages = await repository.readMessages(projectId, runId)
    return { messages: stored, delivered: runReachedModel(messages) }
  }

  async function startRun(request: LocalAgentStartRunRequest): Promise<LocalAgentStartRunResult> {
    await ensureReady()
    const config = getConfig()
    if (!config.enabled) return { ok: false, error: 'Local Agent is disabled.' }
    const projectPath = projectPathFor(request.projectId)
    if (!projectPath) return { ok: false, error: 'Project not found.' }
    const model = config.models.find((item) => item.id === request.modelId) ?? config.models.find((item) => item.id === config.activeModelId)
    if (!model) return { ok: false, error: 'Configure a local Agent model first.' }
    if (model.enabled === false) return { ok: false, error: 'This Agent model is disabled.' }
    if (!model.baseUrl.trim() || !model.model.trim()) return { ok: false, error: 'Model base URL or model name is missing.' }
    const prompt = request.prompt.trim()
    const sourceAttachments = Array.isArray(request.attachments) ? request.attachments : []
    const sourceFiles = Array.isArray(request.files) ? request.files : []
    if (!prompt && sourceAttachments.length === 0 && sourceFiles.length === 0) return { ok: false, error: 'Prompt is required.' }
    if (prompt.length > 20_000) return { ok: false, error: 'Prompt is longer than 20000 characters.' }
    if (sourceAttachments.length > MAX_IMAGE_ATTACHMENTS) return { ok: false, error: `At most ${MAX_IMAGE_ATTACHMENTS} images per message.` }
    const unsupported = sourceAttachments.find((item) => !item.dataUrl || !SUPPORTED_IMAGE_MIME.has(item.mimeType))
    if (unsupported) return { ok: false, error: 'Unsupported image attachment. Use PNG, JPEG or WebP.' }

    const filesResult = await resolveMessageFiles(projectPath, sourceFiles)
    if (!filesResult.ok) return { ok: false, error: filesResult.error }
    const files = filesResult.files

    const runId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
    const threadId = request.threadId?.trim() || runId
    const attachments: LocalAgentImageAttachment[] = []
    for (const item of sourceAttachments) {
      try {
        const attachment = normalizeImageAttachment(item)
        // 会话级附件：历史消息/上下文只记路径，图片必须比单次 run 活得久。
        const attachmentPath = await repository.saveThreadImageAttachment(request.projectId, threadId, { id: attachment.id, mimeType: attachment.mimeType, dataUrl: attachment.dataUrl as string })
        attachments.push({ id: attachment.id, name: attachment.name || attachment.id, mimeType: attachment.mimeType, width: attachment.width, height: attachment.height, path: attachmentPath })
      } catch (error) {
        return { ok: false, error: errorMessage(error) }
      }
    }
    const compressionConfig = config.compression
    const compressionModel = (compressionConfig.modelId ? config.models.find((item) => item.id === compressionConfig.modelId && item.enabled !== false) : undefined) ?? model
    const compression = compressionConfig.enabled ? { thresholdPercent: compressionConfig.thresholdPercent, keepPercent: compressionConfig.keepPercent, model: compressionModel } : undefined

    const workerRequest: LocalAgentWorkerStartRequest = {
      model,
      fallback: resolveFallbackModel(config, model),
      maxFileWriteBytes: config.maxFileWriteBytes,
      commandPolicy: config.commandPolicy,
      commandAllowPatterns: [...config.commandAllowPatterns],
      commandDenyPatterns: [...config.commandDenyPatterns],
      exclusions: resolveExclusions(),
      browserEnabled: config.browser.enabled,
      prompt,
      attachments,
      files,
      imageTokenEstimate: config.imageTokenEstimate,
      threadId,
      runId,
      // priorMessages 在派发时计算：排队期间线程可能又完成了新一轮。
      wslDistro: dependencies.getWslDistro(),
      preferredShell: dependencies.getPreferredShell?.(),
      locale: dependencies.getLocale(),
      compression,
      retry: config.retry,
    }

    const position = (queueIndex.get(request.projectId)?.length ?? 0) + 1
    const summary: LocalAgentRunSummary = {
      id: runId,
      threadId,
      projectId: request.projectId,
      projectPath,
      title: buildRunTitle(prompt || attachments[0]?.name || files[0]?.name || 'Image'),
      status: 'queued',
      modelId: model.id,
      modelName: model.name,
      model: model.model,
      step: 0,
      startedAt: Date.now(),
      endedAt: null,
      error: null,
      changeCount: 0,
      commandCount: 0,
      queuePosition: position,
    }
    // 先落盘再进调度：崩溃重启后队列仍可从磁盘恢复。
    await repository.createRun({ summary, changes: [] })
    await repository.appendJournal(request.projectId, runId, 'run.queued', { title: summary.title, modelId: model.id, queuePosition: position })
    await repository.saveQueuedRequest(request.projectId, runId, { request: workerRequest, position, createdAt: Date.now() })
    const list = queueIndex.get(request.projectId) ?? []
    list.push(runId)
    queueIndex.set(request.projectId, list)
    // pump 同步阶段会直接取走可派发的 run：只有真留在队列里等待的才广播 queued，
    // 否则空闲发送时渲染层会先闪一帧“排队”卡片，等 running 事件到达又消失。
    void pump(request.projectId)
    if (queueIndex.get(request.projectId)?.includes(runId)) {
      dependencies.emitEvent({ kind: 'status', projectId: request.projectId, runId, status: 'queued', step: 0, changeCount: 0 })
    }
    return { ok: true, runId, threadId }
  }

  function cancelRun(projectId: string, runId?: string): boolean {
    return supervisor.cancel(projectId, runId)
  }

  /** D1 steering：把补充指示（文本 + 图片/文件附件）转发给 worker，等它的准入回执。 */
  async function steerRun(projectId: string, runId: string, input: LocalAgentSteerInput): Promise<LocalAgentSteerResult> {
    const projectPath = projectPathFor(projectId)
    if (!projectPath) return { accepted: false, reason: 'invalid' }
    const clean = input.text.trim()
    const attachments = Array.isArray(input.attachments) ? input.attachments : []
    const sourceFiles = Array.isArray(input.files) ? input.files : []
    if (!clean && attachments.length === 0 && sourceFiles.length === 0) return { accepted: false, reason: 'invalid' }
    if (clean.length > 8_000) return { accepted: false, reason: 'invalid' }
    if (attachments.length > MAX_IMAGE_ATTACHMENTS) return { accepted: false, reason: 'invalid' }
    if (attachments.some((item) => !item.dataUrl || !SUPPORTED_IMAGE_MIME.has(item.mimeType))) return { accepted: false, reason: 'invalid' }
    let normalizedAttachments: LocalAgentImageAttachment[]
    try {
      normalizedAttachments = attachments.map(normalizeImageAttachment)
    } catch {
      return { accepted: false, reason: 'invalid' }
    }
    const normalized = await resolveMessageFiles(projectPath, sourceFiles)
    if (!normalized.ok) return { accepted: false, reason: 'invalid' }
    const payload: LocalAgentInterjectionInput = {
      messageId: `user-steer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: clean,
      attachments: normalizedAttachments,
      files: normalized.files,
    }
    const result = await supervisor.steer(projectId, runId, payload)
    const knownReasons: readonly string[] = ['no-active-run', 'finalizing', 'invalid', 'timeout', 'no-worker']
    const reason = result.reason && knownReasons.includes(result.reason) ? (result.reason as LocalAgentSteerResult['reason']) : undefined
    return { accepted: result.accepted, ...(reason ? { reason } : {}), ...(result.accepted && result.messageId ? { messageId: result.messageId } : {}) }
  }

  async function undoRun(projectId: string, runId: string): Promise<LocalAgentUndoResult> {
    await ensureReady()
    if (projectActive(projectId)) {
      return { ok: false, reverted: [], skipped: [], error: 'This project still has an active run.' }
    }
    const detail = await repository.readRun(projectId, runId)
    if (!detail) return { ok: false, reverted: [], skipped: [], error: 'Run not found.' }
    if (isActiveLocalAgentStatus(detail.summary.status) || detail.summary.status === 'queued') {
      return { ok: false, reverted: [], skipped: [], error: 'The run is still active.' }
    }
    const projectPath = detail.summary.projectPath
    const reverted: string[] = []
    const skipped: LocalAgentUndoResult['skipped'] = []

    for (const change of [...detail.changes].reverse()) {
      try {
        const absolute = change.scope === 'absolute'
        const current = absolute ? await readAbsoluteTextState(change.path) : await readTextState(projectPath, change.path)
        if (!current) {
          skipped.push({ path: change.path, reason: 'file is missing' })
          continue
        }
        if (current.sha256 !== change.afterSha) {
          skipped.push({ path: change.path, reason: 'file changed after the run' })
          continue
        }
        if (change.kind === 'create') {
          if (absolute) await deleteAbsoluteTextFile(change.path)
          else await deleteTextFile(projectPath, change.path)
          reverted.push(change.path)
          continue
        }
        const backup = await repository.readBackup(projectId, runId, change.seq)
        if (!backup) {
          skipped.push({ path: change.path, reason: 'backup is missing' })
          continue
        }
        if (absolute) await writeAbsoluteTextFile(change.path, backup.content)
        else await writeTextFile(projectPath, change.path, backup.content)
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

  /** 右栏审阅：取「首次写入前备份 vs 当前磁盘内容」，供 diff 展示；projectPath 一律以 run 记录为准。 */
  async function getChangeDiff(projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number): Promise<LocalAgentChangeDiffResult> {
    await ensureReady()
    const startedAt = Date.now()
    const failed = (error: string): LocalAgentChangeDiffResult => ({ ok: false, error, path: '', kind: 'overwrite', original: '', backupMissing: false, modified: null, drifted: false })
    const lastDetail = await repository.readRun(projectId, lastRunId)
    if (!lastDetail) return failed('Run not found.')
    const lastChange = lastDetail.changes.find((change) => change.seq === lastSeq)
    if (!lastChange) return failed('Change not found in run.')
    const firstDetail = firstRunId === lastRunId ? lastDetail : await repository.readRun(projectId, firstRunId)
    if (!firstDetail) return failed('Run not found.')
    const firstChange = firstDetail.changes.find((change) => change.seq === firstSeq)
    if (!firstChange) return failed('Change not found in run.')
    if (firstChange.path !== lastChange.path) return failed('Change paths do not match.')

    let original = ''
    let backupMissing = false
    if (firstChange.kind === 'overwrite') {
      const backup = await repository.readBackup(projectId, firstRunId, firstSeq)
      if (backup) original = backup.content
      else backupMissing = true
    }

    let modified: string | null = null
    let drifted = true
    try {
      const current = lastChange.scope === 'absolute' ? await readAbsoluteTextState(lastChange.path) : await readTextState(firstDetail.summary.projectPath, lastChange.path)
      if (current) {
        modified = current.content
        drifted = current.sha256 !== lastChange.afterSha
      }
    } catch (error) {
      modified = null
      drifted = true
      console.log(`[local-agent:diag] change-diff read-current failed ${lastChange.path}: ${errorMessage(error)}`)
    }
    console.log(`[local-agent:diag] change-diff done ${lastChange.path} +${Date.now() - startedAt}ms backupMissing=${backupMissing} drifted=${drifted} modifiedNull=${modified === null}`)
    return { ok: true, path: lastChange.path, kind: firstChange.kind, original, backupMissing, modified, drifted }
  }

  /** 手动压缩：把线程最近一轮的上下文早期部分摘要掉，写回 context.json 并留审计。 */
  async function compressContext(request: { projectId: string; threadId: string }): Promise<LocalAgentCompressResult> {
    await ensureReady()
    if (projectActive(request.projectId)) return { ok: false, errorCode: 'active-run', error: 'The project still has an active run.' }
    const config = getConfig()
    const threadRuns = (await repository.listRuns(request.projectId)).filter((run) => (run.threadId ?? run.id) === request.threadId && run.status !== 'queued').sort((a, b) => b.startedAt - a.startedAt)
    if (threadRuns.length === 0) return { ok: false, errorCode: 'run-not-found', error: 'Run not found.' }
    // 与续聊同源：跳过从未拿到模型响应的轮次，压缩最近一份真正送出的上下文。
    let latest: LocalAgentRunSummary | null = null
    let stored: LocalAgentChatMessage[] | null = null
    for (const run of threadRuns) {
      const messages = await repository.readMessages(request.projectId, run.id)
      if (!messages.some((message) => message.role === 'assistant' || message.role === 'tool')) continue
      const context = await repository.readContext(request.projectId, run.id)
      if (context && context.length > 0) {
        latest = run
        stored = context
        break
      }
    }
    if (!latest || !stored) return { ok: false, errorCode: 'no-context', error: 'No saved context to compress.' }
    const systemMessage = stored[0]?.role === 'system' ? stored[0] : undefined
    const conversation = systemMessage ? stored.slice(1) : stored
    const model = resolveCompressionModel(config, latest)
    if (!model) return { ok: false, errorCode: 'no-model', error: 'Configure a model before compressing.' }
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

  const CHECKPOINT_NO_REF = 'No checkpoint reference for this run.'

  async function guardCheckpoint(projectId: string, runId: string): Promise<{ error: string } | { record: Awaited<ReturnType<typeof repository.readRunRecord>> & NonNullable<Awaited<ReturnType<typeof repository.readRunRecord>>>; projectPath: string }> {
    const record = await repository.readRunRecord(projectId, runId)
    if (!record) return { error: 'Run not found.' }
    if (!record.summary.checkpointRef) return { error: record.summary.checkpointSkipped === 'not-a-git-repo' ? 'This project is not a git repository.' : CHECKPOINT_NO_REF }
    if (projectActive(projectId)) return { error: 'This project still has an active run.' }
    if (isActiveLocalAgentStatus(record.summary.status) || record.summary.status === 'queued') return { error: 'The run is still active.' }
    const projectPath = record.summary.projectPath || projectPathFor(projectId)
    if (!projectPath) return { error: 'Project not found.' }
    return { record, projectPath }
  }

  /** checkpoint 恢复预览：只列工作区将变化的文件与运行期间新增的未跟踪文件。 */
  async function previewCheckpoint(projectId: string, runId: string): Promise<LocalAgentCheckpointPreview> {
    await ensureReady()
    const guard = await guardCheckpoint(projectId, runId)
    if ('error' in guard) return { ok: false, error: guard.error, files: [], newUntracked: [] }
    return await previewCheckpointRestore(guard.projectPath, guard.record.summary.checkpointRef as string, guard.record.summary.untrackedAtStart ?? [], guard.record.changes)
  }

  /** 恢复只动工作区（--worktree），不动暂存区与 HEAD；未跟踪文件按勾选逐个删除。 */
  async function restoreCheckpoint(projectId: string, runId: string, paths: string[], removeUntracked: string[]): Promise<LocalAgentCheckpointRestoreResult> {
    await ensureReady()
    const guard = await guardCheckpoint(projectId, runId)
    if ('error' in guard) return { ok: false, restored: [], removed: [], skipped: [], error: guard.error }
    const result = await restoreCheckpointFiles(guard.projectPath, guard.record.summary.checkpointRef as string, paths, removeUntracked)
    await repository.appendJournal(projectId, runId, 'run.checkpoint-restore', { paths, removeUntracked, restored: result.restored.length, removed: result.removed.length, skipped: result.skipped }).catch(() => undefined)
    return result
  }

  /** 撤回排队项：终态化 + 删快照，幂等（重复调用或已派发时返回 not-queued，不动运行中的 run）。 */
  async function removeQueued(projectId: string, runId: string): Promise<{ ok: boolean; reason?: string }> {
    await ensureReady()
    const record = await repository.readRunRecord(projectId, runId)
    if (!record) return { ok: false, reason: 'not-found' }
    if (record.summary.status !== 'queued') return { ok: false, reason: 'not-queued' }
    const queue = queueIndex.get(projectId)
    if (queue) {
      const next = queue.filter((item) => item !== runId)
      if (next.length === 0) queueIndex.delete(projectId)
      else queueIndex.set(projectId, next)
    }
    await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
    await terminalizeQueued(record.summary, 'cancelled', 'Removed from queue by user.')
    return { ok: true }
  }

  /** 置顶排队项：移到队首并把 position 落盘（重启恢复按持久化的顺序）。 */
  async function promoteQueued(projectId: string, runId: string): Promise<{ ok: boolean; reason?: string }> {
    await ensureReady()
    const queue = queueIndex.get(projectId)
    if (!queue?.includes(runId)) return { ok: false, reason: 'not-queued' }
    const next = [runId, ...queue.filter((item) => item !== runId)]
    queueIndex.set(projectId, next)
    for (let position = 0; position < next.length; position += 1) {
      const item = next[position]
      const snapshot = await repository.readQueuedRequest(projectId, item)
      if (!snapshot) continue
      await repository.saveQueuedRequest(projectId, item, { ...snapshot, position }).catch(() => undefined)
      if (item === runId) {
        const record = await repository.readRunRecord(projectId, item)
        if (record?.summary.status === 'queued') await repository.saveRunRecord({ ...record.summary, queuePosition: position }, record.changes).catch(() => undefined)
      }
    }
    await repository.appendJournal(projectId, runId, 'run.queued-promote', { position: 0 }).catch(() => undefined)
    return { ok: true }
  }

  return {
    getConfig,
    saveConfig,
    importModels,
    listRuns,
    getThread,
    getRunContext,
    getStoragePaths,
    startRun,
    cancelRun,
    steerRun,
    compressContext,
    undoRun,
    getChangeDiff,
    previewCheckpoint,
    restoreCheckpoint,
    hasActiveRun: projectActive,
    listQueued: (projectId: string) => [...(queueIndex.get(projectId) ?? [])],
    removeQueued,
    promoteQueued,
    dispose: () => {
      queueIndex.clear()
      activeProjectRuns.clear()
      supervisor.disposeAll()
    },
  }
}
