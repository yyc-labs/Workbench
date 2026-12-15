import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { classifyAgentCommand } from '../../../shared/localAgent/commandPolicy'
import { findProjectCommandRule, isValidCommandRulePattern, type LocalAgentCommandRule, suggestCommandRulePattern } from '../../../shared/localAgent/commandRules'
import { parseCommandSegments } from '../../../shared/localAgent/commandSegments'
import { isActiveLocalAgentStatus, type LocalAgentRunInterruption, serializeLocalAgentRunInterruption } from '../../../shared/localAgent/runLifecycle'
import type { LocalAgentCheckpointPreview, LocalAgentCheckpointRestoreResult, LocalAgentLifecycleHookEvent } from '../../../shared/localAgent/types'
import {
  DEFAULT_LOCAL_AGENT_CONFIG,
  type LocalAgentArchivedThread,
  type LocalAgentChangeDiffResult,
  type LocalAgentChatMessage,
  type LocalAgentCompressResult,
  type LocalAgentConfig,
  type LocalAgentContextNote,
  type LocalAgentFileAttachment,
  type LocalAgentImageAttachment,
  type LocalAgentImportResult,
  type LocalAgentImportSource,
  type LocalAgentInterjectionInput,
  type LocalAgentLocale,
  type LocalAgentModelConfig,
  type LocalAgentQueuedRunDetail,
  type LocalAgentRunChange,
  type LocalAgentRunContextView,
  type LocalAgentRunDetail,
  type LocalAgentRunEvent,
  type LocalAgentRunStatus,
  type LocalAgentRunSummary,
  type LocalAgentRuntimeSettings,
  type LocalAgentStartRunRequest,
  type LocalAgentStartRunResult,
  type LocalAgentSteerInput,
  type LocalAgentSteerResult,
  type LocalAgentStorageCleanupResult,
  type LocalAgentStorageCompactResult,
  type LocalAgentStorageInfo,
  type LocalAgentStoragePaths,
  type LocalAgentStorageRelocationResult,
  type LocalAgentStorageUsage,
  type LocalAgentThreadPromptStatus,
  type LocalAgentUndoResult,
  localAgentModelFromGatewayProvider,
  MAX_AGENT_CONTEXT_NOTE_TEXT,
  MAX_AGENT_CONTEXT_NOTES,
  normalizeLocalAgentConfig,
} from '../../../shared/localAgent/types'
import { projectIdFromPath } from '../../../shared/rules'
import type { AppConfig } from '../../../shared/types'
import type { ApprovalService } from '../approval/approval-service'
import { translateMain } from '../mainI18n'
import { EXCLUDED_DIRECTORIES, EXCLUDED_FILES } from '../project-file/shared'
import { isBackgroundAccessAllowed } from '../wsl-background-access'
import { createLocalAgentSupervisor } from './agent-supervisor'
import { agentsMdMarker } from './agents-md-update'
import { captureRunCheckpoint, previewCheckpointRestore, pruneOrphanCheckpoints, restoreCheckpointFiles } from './checkpoint'
import { addProjectCommandRules, projectCommandRulesRelativePath, readProjectCommandRules, removeProjectCommandRule } from './command-rules-store'
import { buildCompressionRequest, buildSummaryMessage, estimateHandoffUsage, planContextHandoff } from './context-compression'
import { resolveContinuationContext, runReachedModel, selectCheckpointNoticeRuns, selectUndoNoticeRuns } from './continuation-context'
import { backupAndClearLegacyStorage, readLocalAgentCleanupState } from './data-cleanup'
import { type LocalAgentStorageLocation, readLocalAgentStorageInfo, relocateLocalAgentStorage } from './data-relocation'
import { resolveLegacyLocalAgentDataRoot } from './data-root'
import { type AgentExclusions, deleteAbsoluteTextFile, deleteTextFile, readAbsoluteTextState, readTextState, restoreAbsoluteTextFile, restoreProjectTextFile, writeAbsoluteTextFile, writeTextFile } from './file-ops'
import { decodeImageDataUrl, normalizeImageForModel } from './image-normalize'
import { requestChatCompletion } from './llm-client'
import { sha256Text } from './path-utils'
import { planPromptDispatch } from './prompt-dispatch'
import type { LocalAgentAgentsMdDelivery, LocalAgentAppToolExecutor, LocalAgentPromptPlan, LocalAgentRunCommandRequest, LocalAgentRunCommandResult, LocalAgentWorkerStartRequest } from './protocol'
import { resolveApiKey } from './providers/shared'
import { findRunnableQueueIndex, shouldRepumpAfterConfigChange } from './run-queue'
import { createLocalAgentRunRepository } from './run-repository'
import { migrateLegacyLocalAgentStorage } from './storage-migration'
import { measureLocalAgentStorage } from './storage-usage'
import { readProjectAgentsMd } from './system-prompt'

export interface LocalAgentServiceDependencies {
  getUserDataPath: () => string
  /** 会话数据根（home 下）：会话记录主存储，不随应用安装位置/版本迁移。 */
  getLocalAgentDataRoot: () => string
  loadConfig: () => AppConfig
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>
  getWslDistro: () => string
  getPreferredShell?: () => string | undefined
  emitEvent: (event: LocalAgentRunEvent) => void
  /** 生命周期钩子事件（提问/审批/终态）：透传给 supervisor，装配层转发到 Agent Hook 网关。 */
  onLifecycleEvent?: (event: LocalAgentLifecycleHookEvent) => void
  workerPath: string
  approvals: ApprovalService
  appTools: LocalAgentAppToolExecutor
  /** Shell pool execution for approved run_command calls (one-shot fallback inside). */
  runCommand: (request: LocalAgentRunCommandRequest, signal: AbortSignal) => Promise<LocalAgentRunCommandResult>
  warmShell?: (projectId: string, projectPath: string, wslDistro: string, preferredShell?: string) => void
  releaseShells?: (projectId: string) => void
  getLocale: () => LocalAgentLocale
  /** 停用内置 Agent 时回收 worker 之外的驻留资源（内置浏览器由装配层关闭）。 */
  releaseBackgroundResources?: () => void
}

export type LocalAgentService = ReturnType<typeof createLocalAgentService>

const MAX_FILE_ATTACHMENTS = 10
const SUPPORTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

/**
 * 产品策略：内置 Agent 的对话与其运行记录一律不允许删除，只允许「归档」。
 * 闸门放在服务层而不是只藏 UI：IPC/preload/store 契约、远端事件与仓储实现都保留，
 * 但任何调用方现在只会拿到 delete-disabled，会话目录不会被抹。
 * 以后要恢复删除能力，把这里改成 true 即可，其它层不用动。
 */
const LOCAL_AGENT_DELETE_ENABLED: boolean = false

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

/**
 * 危险命令批准后的「以后不再询问」候选：按段拆分，只取真正 dangerous 且可解析的单段。
 * 多段命令不在审批卡上提供记忆（记下整串等于给「危险命令 + 任意尾巴」发通行证），
 * 改成这里按段给出候选，等本轮结束由建议卡逐条勾选；critical 与解析不了的写法永不入候选。
 */
function suggestCommandRuleCandidates(command: string): Array<{ command: string; pattern: string }> {
  const split = parseCommandSegments(command)
  const segments = split.parsed && split.segments.length > 1 ? split.segments : [command]
  const items: Array<{ command: string; pattern: string }> = []
  for (const segment of segments) {
    const single = segment.trim()
    if (!single) continue
    const classification = classifyAgentCommand(single)
    if (!classification.parsed || classification.level !== 'dangerous') continue
    const pattern = suggestCommandRulePattern(single)
    if (!isValidCommandRulePattern(pattern) || items.some((item) => item.pattern === pattern)) continue
    items.push({ command: single, pattern })
  }
  return items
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

/**
 * 上下文备注归一化（浏览器标签 / 网页标注）：startRun 与 steerRun 共用。
 * 备注只进模型提示，不落盘正文；这里只做长度与条数裁剪，内容由渲染层拼好。
 */
function resolveContextNotes(source: unknown): LocalAgentContextNote[] {
  if (!Array.isArray(source)) return []
  const notes: LocalAgentContextNote[] = []
  const seen = new Set<string>()
  for (const item of source) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim().slice(0, 120) : ''
    const title = typeof record.title === 'string' ? record.title.trim().slice(0, 200) : ''
    const text = typeof record.text === 'string' ? record.text.trim().slice(0, MAX_AGENT_CONTEXT_NOTE_TEXT) : ''
    if (!id || !title || !text || seen.has(id)) continue
    seen.add(id)
    const kind = record.kind === 'browser-tab' || record.kind === 'browser-annotation' ? record.kind : 'other'
    notes.push({ id, kind, title, text })
    if (notes.length >= MAX_AGENT_CONTEXT_NOTES) break
  }
  return notes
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

async function lstatExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target)
    return true
  } catch {
    return false
  }
}

export function createLocalAgentService(dependencies: LocalAgentServiceDependencies) {
  const repository = createLocalAgentRunRepository(dependencies.getLocalAgentDataRoot)
  /** 正在执行的搬迁：并发调用复用它，避免两路同时复制同一批文件。 */
  let relocationInFlight: Promise<LocalAgentStorageRelocationResult> | null = null
  /** 正在执行的清除（备份 + 删除）：同样做并发合并，避免重复备份/重复删除。 */
  let cleanupInFlight: Promise<LocalAgentStorageCleanupResult> | null = null
  /** 队列内存索引（projectId → runId 顺序）：磁盘 queued-request.json 才是事实来源，这里只是快速索引。 */
  const queueIndex = new Map<string, string[]>()
  /** 派发失败、留在队列里的排队项：runId → 失败原因。pump 跳过它们，直到用户点重试。 */
  const blockedQueuedRuns = new Map<string, string>()
  /** 排队 run 的会话归属：pump 同步判断线程是否已有活动 run，保证同会话串行。 */
  const queuedThreads = new Map<string, string>()
  /** 已派发（含派发中占槽）的 run：runId → { projectId, threadId }，覆盖「worker 尚未回报终态」的窗口。 */
  const activeRuns = new Map<string, { projectId: string; threadId: string }>()
  /** pump 正在派发（已占槽、还没交给 worker）时到达的取消：派发前转成 cancelled。 */
  const pendingCancelRuns = new Set<string>()
  const pumpingProjects = new Set<string>()

  function hasActiveThreadRun(projectId: string, threadId: string): boolean {
    for (const run of activeRuns.values()) {
      if (run.projectId === projectId && run.threadId === threadId) return true
    }
    return false
  }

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
    getLocalAgentDataRoot: dependencies.getLocalAgentDataRoot,
    emitEvent: dependencies.emitEvent,
    onInterrupted: (projectId, runId, interruption) => {
      void markInterrupted(projectId, runId, interruption)
    },
    onRunTerminal: (projectId, runId) => {
      activeRuns.delete(runId)
      pendingCancelRuns.delete(runId)
      schedulePumpAfterTerminal(projectId)
    },
    // auto 模式的降级结果要落盘：否则每次重启、每个新 run 都要先吃一次 400。
    onReasoningReplayDowngrade: ({ modelId }) => {
      void persistReasoningReplayDowngrade(modelId).catch(() => undefined)
    },
    // 危险命令被批准后收集「以后不再询问」候选：先攒在界面，等这轮跑完再提示保存到项目规则。
    // 多段命令按段拆成多条候选（审批卡上不给记忆），每段各自钉住自己的目标参数。
    onCommandApprovalResolved: ({ projectId, projectPath, approval, decision }) => {
      if (!decision.approved || approval.kind !== 'command' || approval.danger !== true) return
      const runId = approval.context?.runId
      const command = approval.command.trim()
      if (!runId || !command) return
      const existing = readProjectCommandRules(projectPath)
      for (const candidate of suggestCommandRuleCandidates(command)) {
        // 已有项目规则覆盖就不必再提示（正常情况下也不会走到审批这步）。
        if (findProjectCommandRule(candidate.command, existing, 'dangerous')) continue
        dependencies.emitEvent({
          kind: 'command-rules-suggested',
          projectId,
          runId,
          ...(approval.context?.threadId ? { threadId: approval.context.threadId } : {}),
          item: { command: candidate.command, cwd: approval.cwd, pattern: candidate.pattern },
        })
      }
    },
    onLifecycleEvent: dependencies.onLifecycleEvent,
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
      queuedThreads.set(run.id, run.threadId ?? run.id)
      // 上次退出前派发失败又没被重试的条目：恢复成「等待用户处理」而不是继续撞同一个错误。
      if (run.queueError) blockedQueuedRuns.set(run.id, run.queueError)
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
      dependencies.emitEvent({ kind: 'status', projectId, runId, threadId: summary.threadId ?? runId, status: 'failed', startedAt: summary.startedAt, step: summary.step, error, changeCount: summary.changeCount })
      dependencies.onLifecycleEvent?.({ kind: 'run-finished', projectId, projectPath: summary.projectPath, runId, ...(summary.threadId ? { threadId: summary.threadId } : {}), status: 'failed', error })
      activeRuns.delete(runId)
      schedulePumpAfterTerminal(projectId)
    } catch {
      // worker exit cleanup is best-effort
    }
  }

  function getConfig(): LocalAgentConfig {
    const config = normalizeLocalAgentConfig(dependencies.loadConfig().localAgent ?? DEFAULT_LOCAL_AGENT_CONFIG)
    // 存储回收份数跟着配置走：主进程自己也会写上下文（手动压缩/迁移），不能只靠 worker 下发。
    repository.setContextRetention(config.maxContextsPerThread)
    return config
  }

  /** 停用即回收：worker 连同其项目预热 shell 一起释放，装配层再关掉内置浏览器。 */
  function releaseBackground(): void {
    supervisor.stopAll({ kind: 'agent-disabled' })
    dependencies.releaseBackgroundResources?.()
  }

  async function saveConfig(config: LocalAgentConfig): Promise<LocalAgentConfig> {
    const previous = getConfig()
    const saved = await dependencies.updateConfig({ localAgent: normalizeLocalAgentConfig(config) })
    const normalized = normalizeLocalAgentConfig(saved.localAgent)
    // 正在跑的 run 立即换用新策略：只影响之后发起的命令，已挂起的审批保持原决定流程。
    supervisor.applyPolicy({ commandPolicy: normalized.commandPolicy, commandAllowPatterns: [...normalized.commandAllowPatterns], commandDenyPatterns: [...normalized.commandDenyPatterns] }, normalized.retry, resolveRuntimeSettings(normalized), { maxPerRun: normalized.maxImagesPerRun })
    repository.setContextRetention(normalized.maxContextsPerThread)
    // 总开关从开到关：worker、预热 shell 与内置浏览器当场释放，不等各自的空闲超时。
    if (previous.enabled && !normalized.enabled) releaseBackground()
    // 从关到开、或全局并发上调：可用槽位变多，立刻补派发，别等某个 run 结束才唤醒排队项。
    if (shouldRepumpAfterConfigChange(previous, normalized)) {
      for (const projectId of [...queueIndex.keys()]) void pump(projectId).catch(() => undefined)
    }
    return normalized
  }

  /**
   * auto 模式的模型被端点拒收 reasoning_content：改写成 merge 并落盘，一次定死。
   * 只改仍处于 auto 的模型——用户手动选了 field/drop 就说明他要的就是那个行为，不能被后台改回去。
   */
  async function persistReasoningReplayDowngrade(modelId: string): Promise<void> {
    const config = getConfig()
    const model = config.models.find((item) => item.id === modelId)
    if (!model || model.reasoningReplay !== 'auto') return
    const models = config.models.map((item) => (item.id === modelId ? { ...item, reasoningReplay: 'merge' as const } : item))
    await saveConfig({ ...config, models })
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
    for (const run of activeRuns.values()) {
      if (run.projectId === projectId) return true
    }
    return supervisor.hasActiveRun(projectId)
  }

  async function terminalizeQueued(summary: LocalAgentRunSummary, status: LocalAgentRunStatus, error: string): Promise<void> {
    queuedThreads.delete(summary.id)
    pendingCancelRuns.delete(summary.id)
    blockedQueuedRuns.delete(summary.id)
    const next: LocalAgentRunSummary = { ...summary, status, error, endedAt: Date.now() }
    await repository.saveRunRecord(next, []).catch(() => undefined)
    await repository.deleteQueuedRequest(summary.projectId, summary.id).catch(() => undefined)
    await repository.appendJournal(summary.projectId, summary.id, 'run.queued-terminal', { status, error }).catch(() => undefined)
    dependencies.emitEvent({ kind: 'status', projectId: summary.projectId, runId: summary.id, threadId: summary.threadId ?? summary.id, status, startedAt: summary.startedAt, error, step: 0, changeCount: 0 })
  }

  /**
   * 派发失败但消息是用户写的：把条目停回队列原位置并记下原因，等队列卡提示「重试 / 撤回」。
   * 走 terminalizeQueued 的话会话里会凭空多一个失败轮次，正文还只留在磁盘快照里看不见。
   */
  async function parkQueued(record: { summary: LocalAgentRunSummary; changes: LocalAgentRunChange[] }, position: number, error: string): Promise<void> {
    const summary = record.summary
    const projectId = summary.projectId
    const runId = summary.id
    blockedQueuedRuns.set(runId, error)
    const queue = queueIndex.get(projectId) ?? []
    if (!queue.includes(runId)) {
      queue.splice(Math.max(0, Math.min(position, queue.length)), 0, runId)
      queueIndex.set(projectId, queue)
      queuedThreads.set(runId, summary.threadId ?? runId)
    }
    const at = queue.indexOf(runId)
    await repository.saveRunRecord({ ...summary, queueError: error, queuePosition: at }, record.changes).catch(() => undefined)
    const snapshot = await repository.readQueuedRequest(projectId, runId).catch(() => null)
    if (snapshot) await repository.saveQueuedRequest(projectId, runId, { ...snapshot, position: at }).catch(() => undefined)
    await repository.appendJournal(projectId, runId, 'run.queued-parked', { position: at, error }).catch(() => undefined)
    dependencies.emitEvent({ kind: 'status', projectId, runId, threadId: summary.threadId ?? runId, status: 'queued', startedAt: summary.startedAt, step: 0, changeCount: 0 })
  }

  /** 用户点重试：清掉失败原因，重新参与调度。 */
  async function retryQueued(projectId: string, runId: string): Promise<{ ok: boolean; reason?: string }> {
    await ensureReady()
    if (!blockedQueuedRuns.has(runId)) return { ok: false, reason: 'not-parked' }
    const record = await repository.readRunRecord(projectId, runId)
    if (!record || record.summary.status !== 'queued') return { ok: false, reason: 'not-queued' }
    blockedQueuedRuns.delete(runId)
    await repository.saveRunRecord({ ...record.summary, queueError: null }, record.changes).catch(() => undefined)
    await repository.appendJournal(projectId, runId, 'run.queued-retry', {}).catch(() => undefined)
    void pump(projectId).catch(() => undefined)
    return { ok: true }
  }

  /** 排队项的正文与附件：队列卡要显示原文与图片，而不是截断标题。 */
  async function listQueuedDetails(projectId: string): Promise<LocalAgentQueuedRunDetail[]> {
    await ensureReady()
    const ids = queueIndex.get(projectId) ?? []
    const details: LocalAgentQueuedRunDetail[] = []
    for (const runId of ids) {
      const snapshot = await repository.readQueuedRequest(projectId, runId).catch(() => null)
      const request = snapshot?.request
      if (!request) continue
      details.push({
        runId,
        prompt: request.prompt ?? '',
        attachments: request.attachments ?? [],
        files: request.files ?? [],
        contextNotes: request.contextNotes ?? [],
      })
    }
    return details
  }

  function formatRestorePaths(locale: LocalAgentLocale, paths: readonly string[]): string {
    const shown = paths.slice(0, 5)
    const remaining = paths.length - shown.length
    const list = shown.join(', ')
    return remaining > 0 ? translateMain(locale, 'localAgent.revert.morePaths', { paths: list, count: String(remaining) }) : list
  }

  /** 回退提醒（撤销 / checkpoint 恢复）：只提及最近一次送达模型的 run 之后发生的动作，避免每轮重复。 */
  async function buildRevertNotice(projectId: string, threadId: string, locale: LocalAgentLocale): Promise<string | null> {
    const runs = (await repository.listRuns(projectId)).filter((run) => (run.threadId ?? run.id) === threadId && run.status !== 'queued').sort((a, b) => b.startedAt - a.startedAt)
    let latestDeliveredAt: number | null = null
    for (const run of runs) {
      if (runReachedModel(await repository.readMessages(projectId, run.id))) {
        latestDeliveredAt = run.startedAt
        break
      }
    }
    if (latestDeliveredAt === null) return null
    const undone = selectUndoNoticeRuns(runs, latestDeliveredAt)
    const restored = selectCheckpointNoticeRuns(runs, latestDeliveredAt)
    if (undone.length === 0 && restored.length === 0) return null
    const lines = [
      ...undone.map((run) =>
        translateMain(locale, 'localAgent.revert.undoLine', {
          title: run.title.slice(0, 80),
          restored: run.undoReverted?.length ? formatRestorePaths(locale, run.undoReverted) : translateMain(locale, 'localAgent.revert.none'),
          skipped: String(run.undoSkipped?.length ?? 0),
        }),
      ),
      ...restored.map((run) =>
        translateMain(locale, 'localAgent.revert.checkpointLine', {
          title: run.title.slice(0, 80),
          restored: run.checkpointRestoredPaths?.length ? formatRestorePaths(locale, run.checkpointRestoredPaths) : translateMain(locale, 'localAgent.revert.none'),
          removed: String(run.checkpointRemovedUntracked?.length ?? 0),
          skipped: String(run.checkpointRestoreSkipped?.length ?? 0),
        }),
      ),
    ]
    return translateMain(locale, 'localAgent.revert.notice', { lines: lines.join('\n') })
  }

  async function contextHasAgentsMdMarker(projectId: string, runId: string | undefined, hash: string): Promise<boolean> {
    if (!runId) return false
    const context = await repository.readContext(projectId, runId)
    if (!context) return false
    const marker = agentsMdMarker(hash)
    // 只看 user 消息：更新块本身是 user 消息，压缩摘要里的转述不算。
    return context.some((message) => message.role === 'user' && typeof message.content === 'string' && message.content.includes(marker))
  }

  /**
   * 派发上下文：续聊快照在派发时计算（入队时算会漏掉排队期间的线程新历史）。
   * 会话创建时冻结 system + tools，之后设置变化只影响新对话；AGENTS 增量拼在本轮 user 消息之前。
   */
  async function resolveDispatchContext(projectId: string, projectPath: string, threadId: string | undefined, locale: LocalAgentLocale, runId: string): Promise<{ priorMessages?: LocalAgentChatMessage[]; revertNotice?: string; systemPromptPlan?: LocalAgentPromptPlan; agentsMdDelivered?: LocalAgentAgentsMdDelivery }> {
    if (!threadId) return {}
    const [priorMessages, revertNotice, snapshot, currentAgentsMd] = await Promise.all([resolveContinuationContext(repository, projectId, threadId), buildRevertNotice(projectId, threadId, locale), repository.readPromptSnapshot(projectId, threadId), readProjectAgentsMd(projectPath)])
    const currentContent = currentAgentsMd ?? ''
    const currentHash = sha256Text(currentContent)
    const initialHash = snapshot?.agentsMdInitialHash ?? currentHash

    const runs = (await repository.listRuns(projectId)).filter((run) => (run.threadId ?? run.id) === threadId && run.status !== 'queued').sort((a, b) => b.startedAt - a.startedAt)
    const deliveredRuns = runs.filter((run) => typeof run.agentsMdDeliveredHash === 'string')
    const latestDelivered = deliveredRuns[0]
    const baselineHash = latestDelivered?.agentsMdDeliveredHash ?? initialHash
    const baselineContent = deliveredRuns.find((run) => typeof run.agentsMdDeliveredContent === 'string')?.agentsMdDeliveredContent ?? snapshot?.agentsMdInitialContent ?? currentContent
    // 当前内容已交付过、但历史被压缩掉更新块时，需要补一份全文。
    const markerPresent = currentHash === baselineHash && currentHash !== initialHash ? await contextHasAgentsMdMarker(projectId, latestDelivered?.id, currentHash) : false

    const decision = planPromptDispatch({
      snapshot,
      currentContent,
      currentHash,
      baselineHash,
      baselineContent,
      markerPresent,
    })

    // 会话创建后 system 与 tools 永久复用；升级旧快照时用线程初始 AGENTS 重新冻结一次。
    const systemPromptPlan: LocalAgentPromptPlan =
      decision.mode === 'reuse' && decision.systemPrompt && decision.toolsJson ? { mode: 'reuse', systemPrompt: decision.systemPrompt, toolsJson: decision.toolsJson, projectContext: decision.projectContext ?? '' } : { mode: 'rebuild', agentsMdContent: decision.agentsMdInitialContent }

    await repository
      .appendJournal(projectId, runId, 'prompt.plan', {
        mode: decision.mode,
        reason: decision.reason,
        updateBlock: decision.updateBlock ? 'yes' : 'no',
      })
      .catch(() => undefined)

    const prior = decision.updateBlock ? [...(priorMessages ?? []), { role: 'user' as const, content: decision.updateBlock }] : priorMessages
    return {
      ...(prior ? { priorMessages: prior } : {}),
      ...(revertNotice ? { revertNotice } : {}),
      systemPromptPlan,
      agentsMdDelivered: decision.delivered,
    }
  }

  /** 子 Agent 每次启动读取当前设置；主对话冻结前缀不受影响。 */
  function resolveRuntimeSettings(config: LocalAgentConfig): LocalAgentRuntimeSettings {
    const subagentModel = config.subagentModelId ? config.models.find((model) => model.id === config.subagentModelId) : undefined
    return {
      browserEnabled: config.browser.enabled,
      pageScript: config.browser.pageScript,
      maxSubagentDepth: config.maxSubagentDepth,
      subagentTimeoutMs: config.subagentTimeoutMs,
      subagentMaxSteps: config.subagentMaxSteps,
      runTaskToolMode: config.runTaskTools,
      ...(subagentModel ? { subagentModel } : {}),
    }
  }

  /** 会话冻结的工具/技能设置与当前设置是否已分叉（界面据此提示“新对话生效”）。 */
  async function getThreadPromptStatus(projectId: string, threadId: string): Promise<LocalAgentThreadPromptStatus> {
    const config = getConfig()
    const snapshot = await repository.readPromptSnapshot(projectId, threadId)
    const locked = snapshot?.locked ?? null
    const currentBrowserEnabled = config.browser.enabled
    const currentPageScript = config.browser.pageScript
    const currentSubagentEnabled = config.maxSubagentDepth > 0
    return {
      projectId,
      threadId,
      frozen: Boolean(locked),
      ...(locked ? { frozenBrowserEnabled: locked.browserEnabled, frozenSubagentEnabled: locked.allowSubagent, frozenPageScript: locked.pageScript } : {}),
      currentBrowserEnabled,
      currentSubagentEnabled,
      currentPageScript,
      changed: Boolean(locked && (locked.browserEnabled !== currentBrowserEnabled || locked.allowSubagent !== currentSubagentEnabled || locked.pageScript !== currentPageScript)),
    }
  }

  /**
   * 队列推进：真相在磁盘（run.json=queued + queued-request.json），这里只做调度。
   * 同一会话严格串行，不同会话可并行；全局并发按 run 计数，受 maxGlobalConcurrentRuns 约束。
   */
  async function pump(projectId: string): Promise<void> {
    // 停用期间不派发排队项：保留队列，重新开启后自然继续。
    if (!getConfig().enabled) return
    if (pumpingProjects.has(projectId)) return
    pumpingProjects.add(projectId)
    try {
      for (;;) {
        const maxGlobal = getConfig().maxGlobalConcurrentRuns
        if (activeRuns.size >= maxGlobal) return
        const queue = queueIndex.get(projectId)
        if (!queue?.length) {
          queueIndex.delete(projectId)
          return
        }
        const activeThreadIds = new Set<string>()
        for (const run of activeRuns.values()) {
          if (run.projectId === projectId && run.threadId) activeThreadIds.add(run.threadId)
        }
        const pickedIndex = findRunnableQueueIndex(queue, activeThreadIds, (runId) => queuedThreads.get(runId), (runId) => blockedQueuedRuns.has(runId))
        if (pickedIndex < 0) return
        const runId = queue[pickedIndex]
        const remaining = [...queue.slice(0, pickedIndex), ...queue.slice(pickedIndex + 1)]
        if (remaining.length > 0) queueIndex.set(projectId, remaining)
        else queueIndex.delete(projectId)
        // 同步占槽：并发项目同时 pump 也不会超过全局上限，同会话后续排队项随即被阻塞。
        const reservedThreadId = queuedThreads.get(runId)
        queuedThreads.delete(runId)
        activeRuns.set(runId, { projectId, threadId: reservedThreadId ?? '' })

        const [snapshot, record] = await Promise.all([repository.readQueuedRequest(projectId, runId), repository.readRunRecord(projectId, runId)])
        if (!record || record.summary.status !== 'queued') {
          activeRuns.delete(runId)
          pendingCancelRuns.delete(runId)
          await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
          continue
        }
        if (pendingCancelRuns.delete(runId)) {
          activeRuns.delete(runId)
          await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
          await terminalizeQueued(record.summary, 'cancelled', 'Cancelled by user.')
          continue
        }
        if (!snapshot) {
          activeRuns.delete(runId)
          await terminalizeQueued(record.summary, 'failed', 'Queued request snapshot is missing.')
          continue
        }
        const projectPath = record.summary.projectPath || projectPathFor(projectId)
        if (!projectPath) {
          activeRuns.delete(runId)
          await terminalizeQueued(record.summary, 'failed', 'Project not found.')
          continue
        }
        activeRuns.set(runId, { projectId, threadId: record.summary.threadId ?? record.summary.id })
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
          // 排队期间可能改过重连/子 Agent 设置：派发时用最新值，不必等下一轮。
          retry: getConfig().retry,
          browserEnabled: getConfig().browser.enabled,
          browserPageScript: getConfig().browser.pageScript,
          runtimeSettings: resolveRuntimeSettings(getConfig()),
          ...(await resolveDispatchContext(projectId, projectPath, record.summary.threadId, dependencies.getLocale(), runId)),
        }
        if (pendingCancelRuns.delete(runId)) {
          activeRuns.delete(runId)
          await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
          await terminalizeQueued(record.summary, 'cancelled', 'Cancelled by user.')
          continue
        }
        const result = await supervisor.start(projectId, projectPath, request)
        if (pendingCancelRuns.delete(runId)) {
          // 取消与启动并发：worker 已接单，立刻补发取消（终态事件驱动 activeRuns 释放）。
          supervisor.cancel(projectId, runId)
          continue
        }
        if (!result.ok) {
          activeRuns.delete(runId)
          pendingCancelRuns.delete(runId)
          // 派发没成功（模型被删、worker 起不来）：这条消息是用户写的，不能静默终态化成失败轮次，
          // 放回原队列位并记下原因，由队列卡提示「重试 / 撤回」。
          await parkQueued(record, pickedIndex, result.error)
          continue
        }
        await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
        // 继续循环：同一项目还有可运行的排队项就继续填满配额。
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

  /**
   * 写入会话标题（线程首条 run）。locked=true 表示用户命名：上锁后自动逻辑不得再覆盖；
   * locked=false 表示 AI 工具命名：遇到用户已锁定的标题直接拒绝（reason='user-locked'）。
   */
  async function applyThreadTitle(projectId: string, threadId: string, title: string, options: { locked: boolean }): Promise<{ ok: boolean; reason?: 'empty-title' | 'thread-not-found' | 'user-locked' }> {
    await ensureReady()
    const trimmed = title.trim()
    if (!trimmed) return { ok: false, reason: 'empty-title' }
    const first = (await repository.listThreadRuns(projectId, threadId))[0]
    if (!first) return { ok: false, reason: 'thread-not-found' }
    const record = await repository.readRunRecord(projectId, first.id)
    if (!record) return { ok: false, reason: 'thread-not-found' }
    if (!options.locked && record.summary.titleLocked) return { ok: false, reason: 'user-locked' }
    const summary: LocalAgentRunSummary = { ...record.summary, title: trimmed.slice(0, 80), ...(options.locked ? { titleLocked: true } : {}) }
    await repository.saveRunRecord(summary, record.changes)
    supervisor.rename(projectId, first.id, summary.title, options.locked)
    await repository.appendJournal(projectId, first.id, 'thread.renamed', { title: summary.title, by: options.locked ? 'user' : 'agent' }).catch(() => undefined)
    dependencies.emitEvent({ kind: 'thread-renamed', projectId, runId: first.id, threadId, title: summary.title, locked: options.locked })
    return { ok: true }
  }

  /** 用户重命名会话：写标题并上锁，自动标题逻辑此后不得覆盖。 */
  async function renameThread(projectId: string, threadId: string, title: string): Promise<{ ok: boolean; error?: string }> {
    const result = await applyThreadTitle(projectId, threadId, title, { locked: true })
    return result.ok ? { ok: true } : { ok: false, error: result.reason }
  }

  /** 已归档会话列表：侧栏用它过滤，设置页用它展示可恢复的会话。 */
  async function listArchivedThreads(projectId?: string): Promise<LocalAgentArchivedThread[]> {
    await ensureReady()
    return await repository.listArchivedThreads(projectId)
  }

  /**
   * 归档/恢复会话：只写项目级归档索引，会话正文完全不动，恢复后原样回到侧栏。
   * 还在跑的会话拒绝归档：从列表里藏掉一个正在产出的对话只会让人找不到它。
   */
  async function setThreadArchived(projectId: string, threadId: string, archived: boolean): Promise<{ ok: boolean; error?: string }> {
    await ensureReady()
    try {
      let snapshot: { title?: string; projectPath?: string } = {}
      if (archived) {
        const runs = await repository.listThreadRuns(projectId, threadId)
        const first = runs[0]
        if (!first) return { ok: false, error: 'thread-not-found' }
        if (runs.some((run) => isActiveLocalAgentStatus(run.status))) return { ok: false, error: 'thread-running' }
        snapshot = { title: first.title, projectPath: first.projectPath }
      }
      await repository.setThreadArchived(projectId, threadId, archived, snapshot)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  function hasQueuedThreadRun(projectId: string, threadId: string): boolean {
    for (const runId of queueIndex.get(projectId) ?? []) {
      if (queuedThreads.get(runId) === threadId) return true
    }
    return false
  }

  /**
   * 删除会话（当前策略下禁用）。原本的语义是不可逆删除，调用方必须先二次确认，且
   * 运行中/排队中的会话拒绝删除——把正在产出的对话从磁盘抹掉只会留下半套日志和不存在的执行者。
   * 现在统一被 LOCAL_AGENT_DELETE_ENABLED 拦住：入口已从 UI 移除，这里再拦一层，防止绕过。
   */
  async function deleteThread(projectId: string, threadId: string): Promise<{ ok: boolean; error?: string }> {
    if (!LOCAL_AGENT_DELETE_ENABLED) return { ok: false, error: 'delete-disabled' }
    await ensureReady()
    const runs = await repository.listThreadRuns(projectId, threadId)
    if (runs.length === 0) return { ok: false, error: 'thread-not-found' }
    if (hasActiveThreadRun(projectId, threadId) || hasQueuedThreadRun(projectId, threadId) || runs.some((run) => isActiveLocalAgentStatus(run.status) || run.status === 'queued')) {
      return { ok: false, error: 'thread-running' }
    }
    try {
      const deleted = await repository.deleteThread(projectId, threadId)
      if (!deleted) return { ok: false, error: 'thread-not-found' }
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  /**
   * 删除单轮运行（当前策略下禁用）：原本会话里还有其它轮次时保留会话，删到最后一轮时连会话目录一起清。
   * 与 deleteThread 同受 LOCAL_AGENT_DELETE_ENABLED 约束。
   */
  async function deleteRun(projectId: string, runId: string): Promise<{ ok: boolean; error?: string; threadId?: string; threadDeleted?: boolean }> {
    if (!LOCAL_AGENT_DELETE_ENABLED) return { ok: false, error: 'delete-disabled' }
    await ensureReady()
    const record = await repository.readRunRecord(projectId, runId)
    if (!record) return { ok: false, error: 'run-not-found' }
    if (activeRuns.has(runId) || (queueIndex.get(projectId) ?? []).includes(runId) || isActiveLocalAgentStatus(record.summary.status) || record.summary.status === 'queued') {
      return { ok: false, error: 'run-running' }
    }
    try {
      const deleted = await repository.deleteRun(projectId, runId)
      if (!deleted) return { ok: false, error: 'run-not-found' }
      if (deleted.remainingRuns === 0) {
        await repository.deleteThread(projectId, deleted.threadId)
        return { ok: true, threadId: deleted.threadId, threadDeleted: true }
      }
      return { ok: true, threadId: deleted.threadId, threadDeleted: false }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  /** 会话落盘位置（排查用）：一个会话一套目录（消息/上下文/审计日志都在里面）。 */
  function getStoragePaths(projectId: string, threadId: string | null): LocalAgentStoragePaths {
    return {
      threadDir: threadId ? repository.threadDir(projectId, threadId) : null,
      runDir: null,
    }
  }

  /** 会话数据的两个落点：新位置（home）与旧位置（userData）。 */
  function storageLocation(): LocalAgentStorageLocation {
    return {
      dataRoot: dependencies.getLocalAgentDataRoot(),
      legacyRoot: resolveLegacyLocalAgentDataRoot(dependencies.getUserDataPath()),
    }
  }

  /** 落点总览：路径与会话数来自目录扫描，上次清除的备份位置来自 cleanup.json。 */
  async function getStorageInfo(): Promise<LocalAgentStorageInfo> {
    const location = storageLocation()
    const [info, cleanup] = await Promise.all([readLocalAgentStorageInfo(location), readLocalAgentCleanupState(location.dataRoot)])
    return cleanup ? { ...info, lastBackupPath: cleanup.backupPath, lastClearedAt: cleanup.at } : info
  }

  /** 占用明细：只读扫描会话目录，旧位置的一性备份单独统计。 */
  async function getStorageUsage(): Promise<LocalAgentStorageUsage> {
    return await measureLocalAgentStorage(dependencies.getLocalAgentDataRoot())
  }

  /**
   * 压实存储：旧上下文转 gzip、上下文只留最近几份、追加日志去重重写。
   * 压实前后的读取契约完全一致，因此不需要刷新任何上层缓存。
   */
  async function compactStorage(): Promise<LocalAgentStorageCompactResult> {
    await ensureReady()
    return await repository.compactThreadStorage()
  }

  /**
   * 把旧 userData 下的会话记录搬到 home：只复制不删除，可重复执行。
   * 并发调用（连点、多窗口）复用同一次复制，避免两路同时判定“目标不存在”而重复写。
   */
  async function relocateStorage(): Promise<LocalAgentStorageRelocationResult> {
    if (!relocationInFlight) {
      relocationInFlight = relocateLocalAgentStorage(storageLocation()).finally(() => {
        relocationInFlight = null
      })
    }
    return await relocationInFlight
  }

  /**
   * 清除旧目录：先把整份数据备份到 home，备份完整才删除。
   * 备份或校验失败时旧目录会保留（ok=false 且 cleared=false），不会出现“删了没备份”的情况。
   */
  async function clearLegacyStorage(): Promise<LocalAgentStorageCleanupResult> {
    if (!cleanupInFlight) {
      cleanupInFlight = backupAndClearLegacyStorage(storageLocation()).finally(() => {
        cleanupInFlight = null
      })
    }
    return await cleanupInFlight
  }

  /**
   * 落盘的模型侧上下文：就是每次请求裁剪后真正送出的那份；未送达的轮次也展示当时组装的内容并标注。
   * 快照在本轮首个请求前就预写一份、收尾时覆盖为最终版；预写仍可能不存在（排队中、worker 还没启动、
   * 首个请求前就失败）：这时退回同一会话最近一份可用快照，
   * 用 sourceRunId 标出来源，界面据此显示「上一次」的标识，而不是只留一句「运行结束后才写入」。
   */
  async function getRunContext(projectId: string, runId: string): Promise<LocalAgentRunContextView> {
    await ensureReady()
    const stored = await repository.readContext(projectId, runId)
    const messages = await repository.readMessages(projectId, runId)
    if (stored && stored.length > 0) {
      return { messages: stored, delivered: runReachedModel(messages), sourceRunId: runId, sourceAt: null }
    }
    const previous = await readPreviousRunContext(projectId, runId)
    if (previous) return previous
    return { messages: stored ?? [], delivered: runReachedModel(messages), sourceRunId: null, sourceAt: null }
  }

  /** 同会话里最近一份可读快照：从新到旧找，跳过本轮自己，找不到就返回 null（首轮运行中即如此）。 */
  async function readPreviousRunContext(projectId: string, runId: string): Promise<LocalAgentRunContextView | null> {
    const record = await repository.readRunRecord(projectId, runId)
    const threadId = record ? (record.summary.threadId ?? record.summary.id) : runId
    const threadRuns = await repository.listThreadRuns(projectId, threadId).catch(() => [])
    for (const candidate of [...threadRuns].reverse()) {
      if (candidate.id === runId) continue
      const stored = await repository.readContext(projectId, candidate.id)
      if (!stored || stored.length === 0) continue
      const candidateMessages = await repository.readMessages(projectId, candidate.id)
      return { messages: stored, delivered: runReachedModel(candidateMessages), sourceRunId: candidate.id, sourceAt: candidate.endedAt ?? candidate.startedAt }
    }
    return null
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
    // 没有密钥就不要发请求：否则会发出不带 Authorization 头的裸请求，服务端只回一个含糊的 401.，
    // 用户看到的是“报错”而不是“去设置里填密钥”。
    if (!resolveApiKey(model)) return { ok: false, error: `API Key is missing for Agent model “${model.name}”. Add it in Settings → Local Agent.` }
    const prompt = request.prompt.trim()
    const sourceAttachments = Array.isArray(request.attachments) ? request.attachments : []
    const sourceFiles = Array.isArray(request.files) ? request.files : []
    const contextNotes = resolveContextNotes(request.contextNotes)
    // 上下文备注（浏览器标签 / 网页标注）本身就是一种输入：只带备注、没有文字也算合法消息。
    // 这条校验必须与 worker 侧 project-runtime 的同名校验一致，否则渲染层允许发送、主进程却直接回 Prompt is required.
    if (!prompt && sourceAttachments.length === 0 && sourceFiles.length === 0 && contextNotes.length === 0) return { ok: false, error: 'Prompt is required.' }
    if (prompt.length > 20_000) return { ok: false, error: 'Prompt is longer than 20000 characters.' }
    if (sourceAttachments.length > config.maxImagesPerMessage) return { ok: false, error: `At most ${config.maxImagesPerMessage} images per message.` }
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
    const compression = compressionConfig.enabled ? { thresholdPercent: compressionConfig.thresholdPercent, model: compressionModel } : undefined

    const workerRequest: LocalAgentWorkerStartRequest = {
      model,
      fallback: resolveFallbackModel(config, model),
      maxFileWriteBytes: config.maxFileWriteBytes,
      commandPolicy: config.commandPolicy,
      commandAllowPatterns: [...config.commandAllowPatterns],
      commandDenyPatterns: [...config.commandDenyPatterns],
      // 项目级免问规则在 run 启动时读一次：全局设置热更新不会触及它。
      commandProjectRules: readProjectCommandRules(projectPath),
      exclusions: resolveExclusions(),
      browserEnabled: config.browser.enabled,
      browserPageScript: config.browser.pageScript,
      runtimeSettings: resolveRuntimeSettings(config),
      prompt,
      attachments,
      files,
      contextNotes,
      imageTokenEstimate: config.imageTokenEstimate,
      maxImagesPerRun: config.maxImagesPerRun,
      maxContextsPerThread: config.maxContextsPerThread,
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
    queuedThreads.set(runId, threadId)
    const list = queueIndex.get(request.projectId) ?? []
    list.push(runId)
    queueIndex.set(request.projectId, list)
    // 先广播「这一轮已存在」再进调度：远程设备（手机）或另一个窗口发起的 run 拿不到 startRun 的返回值，
    // 只靠 status 事件时它们无法把这一轮接进列表与会话（状态环不转、停止按钮点不动）。
    dependencies.emitEvent({ kind: 'run-started', projectId: request.projectId, runId, threadId, summary })
    // pump 同步阶段会直接取走可派发的 run：只有真留在队列里等待的才广播 queued，
    // 否则空闲发送时渲染层会先闪一帧“排队”卡片，等 running 事件到达又消失。
    void pump(request.projectId)
    if (queueIndex.get(request.projectId)?.includes(runId)) {
      dependencies.emitEvent({ kind: 'status', projectId: request.projectId, runId, threadId, status: 'queued', startedAt: summary.startedAt, step: 0, changeCount: 0 })
    }
    return { ok: true, runId, threadId }
  }

  function cancelRun(projectId: string, runId: string): boolean {
    if (supervisor.cancel(projectId, runId)) return true
    // 还在项目队列里没交给 worker：同步摘出队列并落 cancelled 终态。
    const queue = queueIndex.get(projectId)
    if (queue?.includes(runId)) {
      const next = queue.filter((item) => item !== runId)
      if (next.length > 0) queueIndex.set(projectId, next)
      else queueIndex.delete(projectId)
      queuedThreads.delete(runId)
      void removeQueued(projectId, runId).catch(() => undefined)
      return true
    }
    // pump 已占槽、还没 supervisor.start：记下取消，派发前转成 cancelled。
    if (activeRuns.has(runId)) {
      pendingCancelRuns.add(runId)
      return true
    }
    return false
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
    if (attachments.length > getConfig().maxImagesPerMessage) return { accepted: false, reason: 'invalid' }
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
      contextNotes: resolveContextNotes(input.contextNotes),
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
        // 删除的撤销：目录重建、文件按备份写回；链接无法恢复；路径上又出现东西就交给用户自己判断。
        if (change.kind === 'delete') {
          const targetPath = absolute ? change.path : path.resolve(projectPath, change.path)
          if (await lstatExists(targetPath)) {
            skipped.push({ path: change.path, reason: 'something exists at this path again' })
            continue
          }
          if (change.entryKind === 'directory') {
            await fs.mkdir(targetPath, { recursive: true })
            reverted.push(change.path)
            continue
          }
          if (change.entryKind === 'link') {
            skipped.push({ path: change.path, reason: 'a deleted link cannot be restored' })
            continue
          }
          const backup = await repository.readBackup(projectId, runId, change.seq)
          if (!backup) {
            skipped.push({ path: change.path, reason: 'backup is missing' })
            continue
          }
          if (absolute) await restoreAbsoluteTextFile(change.path, backup.content)
          else await restoreProjectTextFile(projectPath, change.path, backup.content)
          reverted.push(change.path)
          continue
        }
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
    detail.summary.undoReverted = reverted
    detail.summary.undoSkipped = skipped.map((item) => ({ path: item.path, reason: item.reason }))
    detail.summary.pendingApproval = undefined
    await repository.appendJournal(projectId, runId, 'run.undo', { reverted, skipped })
    await repository.saveRunRecord(detail.summary, detail.changes)
    dependencies.emitEvent({ kind: 'status', projectId, runId, threadId: detail.summary.threadId ?? runId, status: 'undone', startedAt: detail.summary.startedAt, step: detail.summary.step, error: detail.summary.error })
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
    if (firstChange.kind !== 'create') {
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
      } else if (lastChange.kind === 'delete') {
        // 删除后的空缺是预期状态，不用报「被外部修改」。
        drifted = false
        if (backupMissing && lastChange.entryKind === 'file') {
          // 二进制/超大文件没有基线，保持「不可预览」。
          modified = null
        } else {
          // 文本用空串渲染「整份删除」；目录/链接没有 diff 基线，但也不该提示备份缺失。
          backupMissing = false
          modified = ''
        }
      }
    } catch (error) {
      modified = null
      drifted = true
      console.log(`[local-agent:diag] change-diff read-current failed ${lastChange.path}: ${errorMessage(error)}`)
    }
    console.log(`[local-agent:diag] change-diff done ${lastChange.path} +${Date.now() - startedAt}ms backupMissing=${backupMissing} drifted=${drifted} modifiedNull=${modified === null}`)
    return { ok: true, path: lastChange.path, kind: firstChange.kind, original, backupMissing, modified, drifted }
  }

  /** 手动压缩：把线程整段历史换成一份交接摘要（历史全部清空），写回 context.json 并留审计。 */
  async function compressContext(request: { projectId: string; threadId: string }): Promise<LocalAgentCompressResult> {
    await ensureReady()
    if (hasActiveThreadRun(request.projectId, request.threadId)) return { ok: false, errorCode: 'active-run', error: 'The conversation still has an active run.' }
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
    // 固定前缀口径与循环一致：system 提示词 + 冻结的项目上下文（user 消息）。
    // 压缩只能动历史：前缀丢在快照里会让「查看上下文」少一条「我在哪个项目」，
    // 而续聊时它又会被重新注入，看起来就像消息顺序跳了。
    const systemMessage = stored[0]?.role === 'system' ? stored[0] : undefined
    const frozenContext = (await repository.readPromptSnapshot(request.projectId, request.threadId).catch(() => null))?.locked?.projectContext?.trim() ?? ''
    const candidateIndex = systemMessage ? 1 : 0
    const keepProjectContext = Boolean(frozenContext) && stored[candidateIndex]?.role === 'user' && stored[candidateIndex].content.trim() === frozenContext
    const prefixLength = candidateIndex + (keepProjectContext ? 1 : 0)
    const prefix = stored.slice(0, prefixLength)
    const conversation = stored.slice(prefixLength)
    const model = resolveCompressionModel(config, latest)
    if (!model) return { ok: false, errorCode: 'no-model', error: 'Configure a model before compressing.' }
    const plan = planContextHandoff(conversation)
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
      // 交接式压缩：摘要是新上下文里唯一的历史，原始诉求与全部原文一起丢弃；固定前缀原样留在原位。
      await repository.saveContext(request.projectId, latest.id, [...prefix, buildSummaryMessage(summary)])
      const messages = await repository.readMessages(request.projectId, latest.id)
      messages.push({ id: `system-compress-${Date.now()}`, role: 'system', content: translateMain(dependencies.getLocale(), 'localAgent.context.compressed', { count: plan.head.length }), at: Date.now(), compressSummary: summary })
      await repository.saveMessages(request.projectId, latest.id, messages)
      await repository.appendJournal(request.projectId, latest.id, 'context.compress', {
        handoff: true,
        droppedMessages: plan.head.length,
        summary: summary.slice(0, 4_000),
        usage: response.usage,
        durationMs: response.durationMs,
        manual: true,
      })
      const record = await repository.readRunRecord(request.projectId, latest.id)
      if (record) {
        const patch: Partial<LocalAgentRunSummary> = { compressionCount: (record.summary.compressionCount ?? 0) + 1 }
        const { contextBreakdown } = record.summary
        if (contextBreakdown) Object.assign(patch, estimateHandoffUsage(contextBreakdown, summary))
        await repository.saveRunRecord({ ...record.summary, ...patch }, record.changes)
      }
      return { ok: true, beforeMessages: conversation.length, afterMessages: prefix.length + 1, summary: summary.slice(0, 2_000) }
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
    if (result.restored.length > 0 || result.removed.length > 0) {
      // 记录结果供下一轮提醒模型；状态不变（checkpoint 恢复不是撤销）。
      const summary: LocalAgentRunSummary = {
        ...guard.record.summary,
        checkpointRestoredAt: Date.now(),
        checkpointRestoredPaths: result.restored,
        checkpointRemovedUntracked: result.removed,
        checkpointRestoreSkipped: result.skipped,
      }
      await repository.saveRunRecord(summary, guard.record.changes).catch(() => undefined)
    }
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
    blockedQueuedRuns.delete(runId)
    await repository.deleteQueuedRequest(projectId, runId).catch(() => undefined)
    await terminalizeQueued(record.summary, 'cancelled', 'Removed from queue by user.')
    return { ok: true }
  }

  /** 置顶排队项：移到队首并把 position 落盘（重启恢复按持久化的顺序）。 */
  async function promoteQueued(projectId: string, runId: string): Promise<{ ok: boolean; reason?: string }> {
    return await moveQueued(projectId, runId, null)
  }

  /**
   * 拖拽排序：把 runId 挪到 targetRunId 所在的位置。目标不在队列里时按置顶处理，
   * 让「拖到最前」和「点置顶」是同一件事，不需要两条会互相打架的路径。
   */
  async function reorderQueued(projectId: string, runId: string, targetRunId: string | null): Promise<{ ok: boolean; reason?: string }> {
    return await moveQueued(projectId, runId, targetRunId)
  }

  async function moveQueued(projectId: string, runId: string, targetRunId: string | null): Promise<{ ok: boolean; reason?: string }> {
    await ensureReady()
    const queue = queueIndex.get(projectId)
    if (!queue?.includes(runId)) return { ok: false, reason: 'not-queued' }
    const rest = queue.filter((item) => item !== runId)
    const targetIndex = targetRunId ? rest.indexOf(targetRunId) : -1
    const next = targetIndex >= 0 ? [...rest.slice(0, targetIndex), runId, ...rest.slice(targetIndex)] : [runId, ...rest]
    queueIndex.set(projectId, next)
    const positions: Array<{ runId: string; threadId: string; startedAt: number }> = []
    for (let position = 0; position < next.length; position += 1) {
      const item = next[position]
      const snapshot = await repository.readQueuedRequest(projectId, item)
      if (snapshot) await repository.saveQueuedRequest(projectId, item, { ...snapshot, position }).catch(() => undefined)
      const record = await repository.readRunRecord(projectId, item).catch(() => null)
      if (!record || record.summary.status !== 'queued') continue
      positions.push({ runId: item, threadId: record.summary.threadId ?? item, startedAt: record.summary.startedAt })
      // 只有被拖的那条需要改摘要序号；其余条目的 queuePosition 以快照为准，少一次写盘。
      if (item === runId) await repository.saveRunRecord({ ...record.summary, queuePosition: position }, record.changes).catch(() => undefined)
    }
    await repository.appendJournal(projectId, runId, targetRunId ? 'run.queued-reorder' : 'run.queued-promote', { position: next.indexOf(runId) }).catch(() => undefined)
    // 顺序变了但队列长度没变，会话元信息不会重播：主动推一次排队状态，界面才不会停在旧序号上。
    for (const item of positions) {
      dependencies.emitEvent({ kind: 'status', projectId, runId: item.runId, threadId: item.threadId, status: 'queued', startedAt: item.startedAt, step: 0, changeCount: 0 })
    }
    return { ok: true }
  }

  /** 子 Agent 轨迹只读回看：路径必须落在 local-agent 线程目录内。 */
  async function readSubagentTranscript(filePath: string) {
    return await repository.readSubagentTranscript(filePath)
  }

  /**
   * 排队项的原始 prompt（只读透出）：手机「立即发送」把它交给既有的 steer 通道插进当前这一轮，
   * 与桌面输入卡里的「立即发送」是同一条路。没拿到快照（已派发/已撤回）就返回 null。
   * 带图片/文件/上下文备注的排队项也返回 null：插话只送文本会丢掉这些内容，而那条排队项随后会被撤回，
   * 所以按桌面的规矩——带附件只能排队。
   */
  async function readQueuedPrompt(projectId: string, runId: string): Promise<string | null> {
    await ensureReady()
    const snapshot = await repository.readQueuedRequest(projectId, runId).catch(() => null)
    const request = snapshot?.request
    if (!request) return null
    if ((request.attachments?.length ?? 0) > 0 || (request.files?.length ?? 0) > 0 || (request.contextNotes?.length ?? 0) > 0) return null
    return request.prompt || null
  }

  /** 项目命令规则（`.yworkbench/local-agent/command-rules.json`）：列表/追加/删除，均按 projectId 定位项目。 */
  function listCommandRules(projectId: string): { rules: LocalAgentCommandRule[]; file: string } {
    const projectPath = projectPathFor(projectId)
    return { rules: projectPath ? readProjectCommandRules(projectPath) : [], file: projectCommandRulesRelativePath() }
  }

  function addCommandRules(projectId: string, rules: unknown): LocalAgentCommandRule[] {
    const projectPath = projectPathFor(projectId)
    if (!projectPath) return []
    return addProjectCommandRules(projectPath, rules)
  }

  function removeCommandRule(projectId: string, pattern: string): LocalAgentCommandRule[] {
    const projectPath = projectPathFor(projectId)
    if (!projectPath) return []
    return removeProjectCommandRule(projectPath, pattern)
  }

  return {
    getConfig,
    saveConfig,
    getThreadPromptStatus,
    readSubagentTranscript,
    importModels,
    listRuns,
    getThread,
    renameThread,
    applyThreadTitle,
    listArchivedThreads,
    setThreadArchived,
    deleteThread,
    deleteRun,
    getRunContext,
    getStoragePaths,
    getStorageInfo,
    getStorageUsage,
    compactStorage,
    relocateStorage,
    clearLegacyStorage,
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
    listQueuedDetails,
    removeQueued,
    promoteQueued,
    reorderQueued,
    retryQueued,
    readQueuedPrompt,
    listCommandRules,
    addCommandRules,
    removeCommandRule,
    dispose: () => {
      queueIndex.clear()
      blockedQueuedRuns.clear()
      queuedThreads.clear()
      activeRuns.clear()
      pendingCancelRuns.clear()
      supervisor.disposeAll()
    },
  }
}
