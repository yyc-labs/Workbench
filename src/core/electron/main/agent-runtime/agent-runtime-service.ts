/**
 * Agent Runtime 主进程门面（docs/reference/agent-runtime-architecture.md §3.3 / §13.6）。
 *
 * 把 Connection / Session / Adapter / Host 组装成唯一入口：IPC、远程与手机只调用这里，
 * 不直接接触 Adapter 或事件存储。列表按 native / acp / transcript 三源合并，
 * 快照优先内存实时态，其次各 Repository，ACP 则按能力走 session/load。
 */
import { spawn } from 'node:child_process'
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { conservativeCapabilities, intersectCapabilities, normalizeCapabilities } from '../../../shared/agentRuntime/capabilities'
import { MAX_SESSION_QUERY_LIMIT, normalizeSessionQuery, type AgentSessionRepository } from '../../../shared/agentRuntime/repository'
import { safeSegment, sessionRefKey } from '../../../shared/agentRuntime/sessionKeys'
import type { AgentNativeQueueItem, AgentNativeSignal, AgentRuntimeAgentInfo, AgentRuntimeBroadcast, AgentRuntimeDebugEntry, AgentRuntimeDebugQuery, AgentRuntimeDebugSnapshot, AgentRuntimeElicitationResponse, AgentRuntimeListQuery, AgentRuntimeSessionList } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentAuthResult, AgentCapabilityDraft, AgentConnectionKey, AgentElicitationRequest, AgentPermissionRequest, AgentPromptInput, AgentRuntimeEnv, AgentRuntimeEvent, AgentSessionMeta, AgentSessionRef, AgentSessionSummary, AgentThreadSnapshot } from '../../../shared/agentRuntime/types'
import type { LocalAgentCommandRule } from '../../../shared/localAgent/commandRules'
import type {
  LocalAgentChangeDiffResult,
  LocalAgentCheckpointPreview,
  LocalAgentCheckpointRestoreResult,
  LocalAgentCompressResult,
  LocalAgentDeleteRunResult,
  LocalAgentDeleteThreadResult,
  LocalAgentRunContextView,
  LocalAgentRunSummary,
  LocalAgentStoragePaths,
  LocalAgentSubagentTranscript,
  LocalAgentThreadPromptStatus,
  LocalAgentUndoResult,
} from '../../../shared/localAgent/types'
import { resolveProjectShellTarget } from '../host-path'
import { projectIdFromPath } from '../../../shared/rules'
import { AgentProcessManager } from './connection/process-manager'
import { AgentEventBus } from './events/event-bus'
import { SessionEventStore } from './events/event-store'
import { HostElicitationService, type ElicitationResponse } from './host/elicitation'
import { HostFilesystemService, type HostApprovalInput } from './host/filesystem'
import { HostServices } from './host/index'
import type { McpServerConfig } from './host/mcp'
import { HostPermissionService, type HostPermissionDecision } from './host/permission'
import { HostTerminalService, type TerminalSpawner } from './host/terminal'
import { resolveTerminalLaunch, type TerminalShellTarget } from './host/terminal-shell'
import { AgentSessionManager } from './sessions/session-manager'
import { SessionQueueStore } from './sessions/queue-store'
import { AgentRuntimePreferencesStore } from './preferences'
import type { AgentAdapterDescriptor } from './adapters/adapter'
import { AcpAgentAdapter } from './adapters/acp/acp-adapter'
import type { AcpTransport } from './connection/acp/acp-connection'
import { CODEBUDDY_ACP_DESCRIPTOR } from './adapters/acp-codebuddy'
import { QODERCN_ACP_DESCRIPTOR } from './adapters/acp-qodercn'
import { NativeAgentAdapter, type NativeAgentSource } from './adapters/native/native-adapter'
import { TranscriptAgentAdapter, type TranscriptSource } from './adapters/transcript/transcript-adapter'

/** 单个 Repository 一次列表最多扫描多少条会话：覆盖长历史，同时避免异常游标无限翻页。 */
const MAX_REPOSITORY_SCAN = 5000
/** Repository 目录缓存时长：覆盖手机端一轮自动翻页，避免每页都全量扫盘。 */
const REPOSITORY_SCAN_CACHE_MS = 15_000

export interface AgentRuntimeHostApprovalInput {
  operation: 'fs-read' | 'fs-write' | 'terminal'
  title: string
  cwd: string
  /** 发起请求的会话（协议带 sessionId 时可解析）：审批卡据此标注归属。 */
  sessionRef?: AgentSessionRef
}

export interface AgentRuntimeServiceOptions {
  /** 会话事件日志根目录（userData 下） */
  eventsRootDir: string
  /** Host 写前备份目录；缺省不备份（写操作仍有审批兜底） */
  backupsDir?: string
  /** 运行环境按项目决定：WSL 项目走对应发行版，Windows 项目走原生，禁止默认猜测。 */
  getEnv: (projectId: string | null) => AgentRuntimeEnv
  getProjectPath: (projectId: string) => string | null
  listProjectPaths: () => string[]
  emit: (payload: AgentRuntimeBroadcast) => void
  now?: () => number
  native?: {
    source: NativeAgentSource
    resolveModelId: (projectId: string) => string
    /** 会话估算花费：按线程聚合 run 计算，目录随 nativeThread 下发。 */
    resolveThreadSpend?: (runs: LocalAgentRunSummary[]) => { CNY?: number; USD?: number } | undefined
  }
  transcript?: TranscriptSource
  /** 审批桥：permission 走统一审批通道；host 覆盖文件与终端 */
  approvals?: {
    permission?: (request: AgentPermissionRequest) => Promise<HostPermissionDecision | null>
    host?: (input: AgentRuntimeHostApprovalInput) => Promise<boolean>
  }
  openUrl?: (url: string) => Promise<void> | void
  mcpServers?: () => readonly McpServerConfig[]
  /** ACP 描述符，默认 Qoder CN + CodeBuddy */
  acpDescriptors?: AgentAdapterDescriptor[]
  capabilityPolicies?: Record<string, AgentCapabilityDraft>
  processManagerOptions?: ConstructorParameters<typeof AgentProcessManager>[0]
  /** ACP 子进程登记目录（孤儿清扫用）；缺省 `<eventsRootDir>/../processes` */
  pidDir?: string
  /** 事件落盘批间隔（测试可设 0 立即发布），默认 50ms。 */
  eventFlushIntervalMs?: number
  /** 队列落盘防抖间隔，默认 150ms。 */
  queueDebounceMs?: number
  /** Agent 偏好文件（当前记每个 Agent 上次选择的模式）；缺省 `<eventsRootDir>/../preferences.json`。 */
  preferencesPath?: string
  /** 测试注入：用脚本化传输替换真实 ACP 进程。 */
  acpTransportFactory?: (descriptor: AgentAdapterDescriptor, key: AgentConnectionKey) => AcpTransport
}

interface PendingElicitation {
  request: AgentElicitationRequest
  resolve: (value: ElicitationResponse) => void
  reject: (error: Error) => void
}

export class AgentRuntimeService {
  private readonly options: AgentRuntimeServiceOptions
  private readonly now: () => number
  private readonly bus = new AgentEventBus()
  private readonly store: SessionEventStore
  private readonly manager: AgentSessionManager
  private readonly hostServices: HostServices
  private readonly terminal: HostTerminalService
  private readonly queueStore: SessionQueueStore
  private readonly preferences: AgentRuntimePreferencesStore
  private readonly processManager: AgentProcessManager
  private readonly acpAdapters = new Map<string, AcpAgentAdapter>()
  private readonly nativeAdapter: NativeAgentAdapter | null
  private readonly transcriptAdapter: TranscriptAgentAdapter | null
  private readonly pendingElicitations = new Map<string, PendingElicitation>()
  /** ACP history.list 得到的仅元信息会话：不建记录，打开时再按能力 load。 */
  private readonly remoteMetas = new Map<string, AgentSessionMeta>()
  /** Repository 目录的短期缓存：手机连续翻页时避免每页都把磁盘全扫一遍。 */
  private readonly repositoryScanCache = new Map<string, { at: number; items: AgentSessionMeta[] }>()
  /** 启动恢复（队列 + 孤儿进程）完成前不允许发送或拉起进程。 */
  private readonly ready: Promise<void>

  constructor(options: AgentRuntimeServiceOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.store = new SessionEventStore({
      rootDir: options.eventsRootDir,
      bus: this.bus,
      now: this.now,
      flushIntervalMs: options.eventFlushIntervalMs,
      onPublished: (event) => {
        options.emit({
          kind: 'event',
          sessionRef: event.sessionRef,
          event: event.payload as AgentRuntimeEvent,
          seq: event.seq,
          eventId: event.eventId,
          receivedAt: event.receivedAt,
        })
      },
    })
    this.queueStore = new SessionQueueStore({ rootDir: options.eventsRootDir, now: this.now, debounceMs: options.queueDebounceMs })
    this.preferences = new AgentRuntimePreferencesStore(options.preferencesPath ?? join(dirname(options.eventsRootDir), 'preferences.json'))
    this.manager = new AgentSessionManager({
      store: this.store,
      bus: this.bus,
      now: this.now,
      queueStore: this.queueStore,
      onSnapshotChange: (snapshot) => options.emit({ kind: 'snapshot', snapshot }),
      onSessionMetaChange: (meta) => options.emit({ kind: 'session-meta', meta }),
    })
    this.terminal = new HostTerminalService({
      spawn: this.createTerminalSpawner(),
      roots: () => options.listProjectPaths(),
      realpath,
      approve: (input: HostApprovalInput) => {
        const terminal = input.operation === 'terminal'
        return this.approveHost({
          operation: terminal ? 'terminal' : 'fs-write',
          // 终端审批现在只来自项目外 cwd：正文给命令，位置给实际 cwd。
          title: terminal ? (input.command ?? input.path ?? '') : (input.path ?? input.command ?? ''),
          cwd: terminal ? (input.path ?? '') : input.path ? dirname(input.path) : '',
          sessionRef: this.sessionRefForId(input.sessionId),
        })
      },
      killTree: async (pid) => {
        if (process.platform === 'win32') {
          const child = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          await new Promise<void>((resolve) => child.once('exit', () => resolve()))
          return
        }
        try {
          process.kill(pid, 'SIGTERM')
        } catch {
          /* 进程可能已退出 */
        }
      },
      now: this.now,
    })
    const filesystem = new HostFilesystemService({
      roots: () => options.listProjectPaths(),
      realpath,
      readFile: (path) => readFile(path, 'utf8'),
      writeFile: (path, content) => writeFile(path, content, 'utf8'),
      backup: options.backupsDir ? (path) => this.backupBeforeWrite(path) : undefined,
      approve: (input) => this.approveHost({ operation: input.operation === 'read' ? 'fs-read' : 'fs-write', title: input.path ?? '', cwd: input.path ? dirname(input.path) : '', sessionRef: this.sessionRefForId(input.sessionId) }),
    })
    const permission = options.approvals?.permission ? new HostPermissionService({ request: options.approvals.permission, now: this.now }) : undefined
    const elicitation = options.openUrl ? new HostElicitationService({ openUrl: async (url) => Boolean(await options.openUrl?.(url)) }) : new HostElicitationService()
    this.hostServices = new HostServices({
      filesystem,
      terminal: this.terminal,
      permission,
      elicitation,
      mcpServers: options.mcpServers,
    })

    this.nativeAdapter = options.native
      ? new NativeAgentAdapter({
          source: options.native.source,
          sessionManager: this.manager,
          resolveModelId: options.native.resolveModelId,
          now: this.now,
        })
      : null
    this.transcriptAdapter = options.transcript ? new TranscriptAgentAdapter({ source: options.transcript, bindMessageSink: false, now: this.now }) : null

    const processManager = new AgentProcessManager({
      ...options.processManagerOptions,
      pidDir: options.pidDir ?? join(options.eventsRootDir, '..', 'processes'),
    })
    this.processManager = processManager
    for (const descriptor of options.acpDescriptors ?? [QODERCN_ACP_DESCRIPTOR, CODEBUDDY_ACP_DESCRIPTOR]) {
      const policy = options.capabilityPolicies?.[descriptor.agentId]
      const adapter = new AcpAgentAdapter({
        descriptor,
        processManager,
        sessionManager: this.manager,
        hostAdvertisement: this.hostServices.advertisement(),
        capabilityPolicy: policy ? normalizeCapabilities(policy, conservativeCapabilities('acp')) : undefined,
        ...(options.acpTransportFactory ? { transportFactory: (key: AgentConnectionKey) => options.acpTransportFactory!(descriptor, key) } : {}),
        host: {
          handleRequest: (method, params) => this.hostServices.handleRequest(method, params),
          requestPermission: (request) => this.hostServices.requestPermission(request),
          requestElicitation: (request) => this.requestElicitation(request),
        },
        now: this.now,
      })
      this.acpAdapters.set(descriptor.agentId, adapter)
    }
    this.ready = this.restoreRuntime()
  }

  /** 启动恢复：先清扫上次遗留的 ACP 进程树，再恢复偏好与各会话队列（queued 继续排队）。 */
  private async restoreRuntime(): Promise<void> {
    await this.processManager.cleanupOrphans().catch(() => 0)
    await this.preferences.load().catch(() => undefined)
    try {
      const entries = await this.queueStore.loadAll()
      if (entries.length) this.manager.restoreQueues(entries)
    } catch {
      /* 队列损坏不应阻塞启动：按空队列处理 */
    }
  }

  /** 等待启动恢复完成；IPC 首屏与发送路径都要先过这里。 */
  private ensureReady(): Promise<void> {
    return this.ready
  }

  // ── 探测与列表 ──────────────────────────────────────────────

  async listAgents(force = false): Promise<AgentRuntimeAgentInfo[]> {
    await this.ensureReady()
    // 探测内部会真实拉起进程做 initialize 握手：并行执行，避免多个 Agent 串行累加。
    const acpInfos = await Promise.all(
      [...this.acpAdapters.values()].map(async (adapter): Promise<AgentRuntimeAgentInfo> => {
        const probe = await adapter.probe(force)
        const policyDraft = this.options.capabilityPolicies?.[adapter.agentId]
        const policy = policyDraft ? normalizeCapabilities(policyDraft, conservativeCapabilities('acp')) : null
        const base = probe.capabilities ?? conservativeCapabilities('acp')
        return {
          agentId: adapter.agentId,
          label: adapter.descriptor.label,
          protocol: 'acp',
          available: probe.available && probe.acp,
          acp: probe.acp,
          version: probe.version,
          protocolVersions: probe.protocolVersions,
          capabilities: policy ? intersectCapabilities(base, policy) : base,
          ...(probe.authMethods?.length ? { authMethods: probe.authMethods } : {}),
          errorCode: probe.errorCode,
        }
      }),
    )
    const infos: AgentRuntimeAgentInfo[] = [...acpInfos]
    if (this.nativeAdapter) infos.push({ agentId: this.nativeAdapter.agentId, label: 'Local Agent', protocol: 'native', available: true, acp: false, protocolVersions: [], capabilities: conservativeCapabilities('native') })
    if (this.transcriptAdapter) infos.push({ agentId: this.transcriptAdapter.agentId, label: 'CLI Transcript', protocol: 'transcript', available: true, acp: false, protocolVersions: [], capabilities: conservativeCapabilities('transcript') })
    return infos
  }

  /** 三源合并列表：内存实时态优先，Repository 补历史；分页按 updatedAt 倒序。 */
  async listSessions(query: AgentRuntimeListQuery): Promise<AgentRuntimeSessionList> {
    const normalized = normalizeSessionQuery(query)
    const merged = new Map<string, AgentSessionMeta>()
    for (const meta of this.manager.listSessions()) merged.set(sessionRefKey(meta.ref), meta)
    for (const [key, meta] of this.remoteMetas) if (!merged.has(key)) merged.set(key, meta)
    for (const meta of await this.scanRepositories(normalized)) {
      const key = sessionRefKey(meta.ref)
      const existing = merged.get(key)
      if (!existing || meta.updatedAt > existing.updatedAt) {
        merged.set(key, meta)
        continue
      }
      // 内存实时态没有 nativeThread（只有 Repository 聚合得出）：补上摘要，桌面侧栏才有标题/用量/模型。
      if (!existing.nativeThread && meta.nativeThread) merged.set(key, { ...existing, nativeThread: meta.nativeThread })
    }
    const filtered = [...merged.values()]
      .filter((meta) => !normalized.agentId || meta.ref.agentId === normalized.agentId)
      .filter((meta) => normalized.projectId === undefined || meta.ref.projectId === normalized.projectId)
      .filter((meta) => !normalized.state?.length || normalized.state.includes(meta.state))
      .sort((left, right) => right.updatedAt - left.updatedAt)
    const offset = parseCursor(normalized.cursor)
    const items = filtered.slice(offset, offset + normalized.limit)
    const next = offset + items.length
    return { items, nextCursor: next < filtered.length ? String(next) : undefined }
  }

  /** 翻完各 Repository 的所有页（带短期缓存），保证超过单页上限的历史会话也能进入目录。 */
  private async scanRepositories(query: { agentId?: string; projectId?: string | null }): Promise<AgentSessionMeta[]> {
    const cacheKey = `${query.agentId ?? ''}\u0000${query.projectId ?? ''}`
    const cached = this.repositoryScanCache.get(cacheKey)
    if (cached && this.now() - cached.at < REPOSITORY_SCAN_CACHE_MS) return cached.items
    const repositories: AgentSessionRepository[] = []
    if (this.nativeAdapter) repositories.push(this.nativeAdapter.repository)
    if (this.transcriptAdapter) repositories.push(this.transcriptAdapter.repository)
    const items: AgentSessionMeta[] = []
    for (const repository of repositories) {
      let cursor: string | undefined
      let scanned = 0
      while (scanned < MAX_REPOSITORY_SCAN) {
        const page = await repository.list({ agentId: query.agentId, projectId: query.projectId, limit: MAX_SESSION_QUERY_LIMIT, cursor })
        items.push(...page.items)
        scanned += page.items.length
        if (!page.nextCursor || page.items.length === 0 || page.nextCursor === cursor) break
        cursor = page.nextCursor
      }
    }
    if (this.repositoryScanCache.size > 16) this.repositoryScanCache.clear()
    this.repositoryScanCache.set(cacheKey, { at: this.now(), items })
    return items
  }

  /** ACP Agent 侧会话列表（history.list）：需要项目上下文才能建立连接。 */
  async listRemoteSessions(agentId: string, projectId: string | null): Promise<AgentSessionMeta[]> {
    const backend = await this.acpBackendForProject(agentId, projectId)
    const summaries: AgentSessionSummary[] = backend.listSessionSummaries ? await backend.listSessionSummaries() : backend.listSessions ? (await backend.listSessions()).map((ref) => ({ ref })) : []
    const metas = summaries.map(({ ref, title, updatedAt, cwd }) => {
      const meta = this.manager.describeSession(ref, backend, title)
      return { ...meta, ...(updatedAt ? { updatedAt } : {}), ...(cwd ? { cwd } : {}) }
    })
    for (const meta of metas) this.remoteMetas.set(sessionRefKey(meta.ref), meta)
    return metas
  }

  // ── 快照 / 历史 ────────────────────────────────────────────

  async getSnapshot(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null> {
    const live = this.manager.getSnapshot(ref)
    if (live) return live
    const repository = this.repositoryFor(ref)
    if (repository) return repository.get(ref)
    if (this.acpAdapters.has(ref.agentId)) return this.loadSession(ref)
    return null
  }

  async getHistory(ref: AgentSessionRef, afterSeq = 0) {
    const read = await this.store.read(ref)
    return {
      events: read.events.filter((event) => event.seq > afterSeq),
      snapshotSeq: read.snapshotSeq,
      truncatedTail: read.truncatedTail,
    }
  }

  async loadSession(ref: AgentSessionRef, options: { title?: string } = {}): Promise<AgentThreadSnapshot> {
    await this.ensureReady()
    if (this.acpAdapters.has(ref.agentId)) {
      const backend = await this.acpBackendFor(ref)
      return this.manager.loadSession(backend, ref.sessionId, options)
    }
    if (this.nativeAdapter && ref.agentId === this.nativeAdapter.agentId) {
      const backend = this.nativeBackendFor(ref)
      return this.manager.loadSession(backend, ref.sessionId, options)
    }
    const repository = this.repositoryFor(ref)
    const snapshot = repository ? await repository.get(ref) : null
    if (!snapshot) throw new Error(`Unknown agent session: ${ref.sessionId}`)
    return snapshot
  }

  // ── 会话动作 ──────────────────────────────────────────────

  async createSession(input: { agentId: string; projectId: string | null; title?: string; cwd?: string; modelId?: string }): Promise<AgentThreadSnapshot> {
    if (this.nativeAdapter && input.agentId === this.nativeAdapter.agentId) {
      const path = input.cwd ?? this.requireProjectPath(input.projectId)
      const backend = this.nativeAdapter.backendFor(input.projectId ?? '', path)
      return this.manager.createSession(backend, { title: input.title, cwd: path, ...(input.modelId ? { modelId: input.modelId } : {}) }, input.title)
    }
    const backend = await this.acpBackendForProject(input.agentId, input.projectId)
    const snapshot = await this.manager.createSession(backend, { title: input.title, cwd: this.requireProjectPath(input.projectId), ...(input.modelId ? { modelId: input.modelId } : {}) }, input.title)
    // 新会话沿用该 Agent 上次选择的模式；模式不在当前清单里就保持 Agent 默认。
    await this.applyPreferredMode(snapshot.session.ref, snapshot.session)
    return this.manager.getSnapshot(snapshot.session.ref) ?? snapshot
  }

  /** 新建 ACP 会话后套用偏好模式：失败只回落到 Agent 默认，不阻塞会话创建。 */
  private async applyPreferredMode(ref: AgentSessionRef, session: AgentSessionMeta): Promise<void> {
    const preferred = this.preferences.modeFor(ref.agentId)
    if (!preferred || preferred === session.mode) return
    if (!session.availableModes?.some((mode) => mode.id === preferred)) return
    if (!this.manager.getBackend(ref)?.setMode) return
    await this.manager.setMode(ref, preferred).catch(() => undefined)
  }

  async sendPrompt(ref: AgentSessionRef, input: AgentPromptInput) {
    await this.ensureReady()
    await this.ensureRecord(ref)
    await this.ensureLiveBackend(ref)
    return this.manager.sendPrompt(ref, input)
  }

  /** 预热连接：打开/选中 ACP Agent 时先建立进程与 initialize，首发不用再等冷启动。 */
  async warmConnection(agentId: string, projectId: string | null): Promise<boolean> {
    await this.ensureReady()
    if (!this.acpAdapters.has(agentId)) return false
    try {
      await this.acpBackendForProject(agentId, projectId)
      return true
    } catch {
      // 预热是尽力而为：真正的失败留给创建会话/发送时报错，别在这里弹错。
      return false
    }
  }

  /**
   * ACP 连接可能已被空闲 TTL 回收：发送前重新取一次 backend（命中会 touch，缺失会重连），
   * backend 变了就重新 load 会话，避免向已关闭的连接发 prompt。
   */
  private async ensureLiveBackend(ref: AgentSessionRef): Promise<void> {
    if (!this.acpAdapters.has(ref.agentId)) return
    const backend = await this.acpBackendFor(ref)
    if (this.manager.getBackend(ref) !== backend) await this.manager.loadSession(backend, ref.sessionId)
  }

  async cancel(ref: AgentSessionRef): Promise<void> {
    await this.ensureReady()
    await this.ensureRecord(ref)
    await this.manager.cancel(ref)
  }

  /**
   * native 的排队实体是 LocalAgentService 的 run（不在统一调度器里）：这里只做项目级门面，
   * 让旧工作台与远程都能用统一命名空间读写它。
   */
  async listNativeQueue(projectId: string): Promise<AgentNativeQueueItem[]> {
    const adapter = this.nativeAdapter
    const source = adapter?.source
    if (!adapter || !source?.listQueued) return []
    const ids = await source.listQueued(projectId)
    if (ids.length === 0) return []
    const runs = await source.listRuns(projectId)
    const byId = new Map(runs.map((run) => [run.id, run]))
    const items: AgentNativeQueueItem[] = []
    ids.forEach((runId, position) => {
      const run = byId.get(runId)
      if (!run) return
      const threadId = run.threadId ?? runId
      items.push({
        runId,
        threadId,
        ref: adapter.refFor(projectId, threadId, run.projectPath),
        position,
        title: run.title,
        modelId: run.modelId,
        modelName: run.modelName,
        model: run.model,
        startedAt: run.startedAt,
      })
    })
    return items
  }

  async removeQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    await this.ensureReady()
    await this.ensureRecord(ref)
    if (await this.manager.removeQueued(ref, operationId)) return true
    const source = this.nativeSourceFor(ref)
    if (source?.removeQueued && ref.projectId) return (await source.removeQueued(ref.projectId, operationId)).ok
    return false
  }

  async promoteQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    await this.ensureReady()
    await this.ensureRecord(ref)
    if (await this.manager.promoteQueued(ref, operationId)) return true
    const source = this.nativeSourceFor(ref)
    if (source?.promoteQueued && ref.projectId) return (await source.promoteQueued(ref.projectId, operationId)).ok
    return false
  }

  // ── native 专属能力（统一命名空间门面） ──────────────────────
  // 存储与语义仍由 LocalAgentService 决定；这里只负责从统一入口转发，
  // 并在会改变会话内容的操作后重新读盘，让统一快照与旧工作台看到同一份结果。

  async nativeUndoRun(projectId: string, threadId: string, runId: string): Promise<LocalAgentUndoResult> {
    await this.ensureReady()
    const result = await this.nativeOp(this.nativeSource(), 'undoRun')(projectId, runId)
    if (result.ok) await this.reloadNativeThread(projectId, threadId)
    return result
  }

  async nativeCompressContext(projectId: string, threadId: string): Promise<LocalAgentCompressResult> {
    await this.ensureReady()
    const result = await this.nativeOp(this.nativeSource(), 'compressContext')(projectId, threadId)
    if (result.ok) await this.reloadNativeThread(projectId, threadId)
    return result
  }

  /** 旧工作台的花费/统计弹窗只读扫描全部轮次摘要；不参与会话模型。 */
  async nativeListRuns(projectId?: string): Promise<LocalAgentRunSummary[]> {
    await this.ensureReady()
    return await this.nativeOp(this.nativeSource(), 'listRuns')(projectId)
  }

  nativeThreadPromptStatus(projectId: string, threadId: string): Promise<LocalAgentThreadPromptStatus> {
    return this.nativeOp(this.nativeSource(), 'getThreadPromptStatus')(projectId, threadId)
  }

  nativeRunContext(projectId: string, runId: string): Promise<LocalAgentRunContextView> {
    return this.nativeOp(this.nativeSource(), 'getRunContext')(projectId, runId)
  }

  nativeChangeDiff(projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number): Promise<LocalAgentChangeDiffResult> {
    return this.nativeOp(this.nativeSource(), 'getChangeDiff')(projectId, firstRunId, firstSeq, lastRunId, lastSeq)
  }

  nativePreviewCheckpoint(projectId: string, runId: string): Promise<LocalAgentCheckpointPreview> {
    return this.nativeOp(this.nativeSource(), 'previewCheckpoint')(projectId, runId)
  }

  nativeRestoreCheckpoint(projectId: string, runId: string, paths: string[], removeUntracked: string[]): Promise<LocalAgentCheckpointRestoreResult> {
    return this.nativeOp(this.nativeSource(), 'restoreCheckpoint')(projectId, runId, paths, removeUntracked)
  }

  nativeStoragePaths(projectId: string, threadId: string | null): LocalAgentStoragePaths {
    return this.nativeOp(this.nativeSource(), 'getStoragePaths')(projectId, threadId)
  }

  nativeListCommandRules(projectId: string): { rules: LocalAgentCommandRule[]; file: string } {
    return this.nativeOp(this.nativeSource(), 'listCommandRules')(projectId)
  }

  nativeAddCommandRules(projectId: string, rules: LocalAgentCommandRule[]): LocalAgentCommandRule[] {
    return this.nativeOp(this.nativeSource(), 'addCommandRules')(projectId, rules)
  }

  nativeRemoveCommandRule(projectId: string, pattern: string): LocalAgentCommandRule[] {
    return this.nativeOp(this.nativeSource(), 'removeCommandRule')(projectId, pattern)
  }

  async nativeDeleteThread(projectId: string, threadId: string): Promise<LocalAgentDeleteThreadResult> {
    await this.ensureReady()
    const result = await this.nativeOp(this.nativeSource(), 'deleteThread')(projectId, threadId)
    if (result.ok) this.forgetNativeSession(projectId, threadId)
    return result
  }

  async nativeDeleteRun(projectId: string, runId: string): Promise<LocalAgentDeleteRunResult> {
    await this.ensureReady()
    const result = await this.nativeOp(this.nativeSource(), 'deleteRun')(projectId, runId)
    if (!result.ok || !result.threadId) return result
    if (result.threadDeleted) this.forgetNativeSession(projectId, result.threadId)
    else await this.reloadNativeThread(projectId, result.threadId)
    return result
  }

  nativeSubagentTranscript(filePath: string): Promise<LocalAgentSubagentTranscript | null> {
    return this.nativeOp(this.nativeSource(), 'readSubagentTranscript')(filePath)
  }

  /** native 瞬时信号（压缩进度/重连/命令规则候选）走统一广播，不落事件日志。 */
  publishNativeSignal(signal: AgentNativeSignal): void {
    this.options.emit({ kind: 'native-signal', signal })
  }

  async resolveDeliveryUnknown(ref: AgentSessionRef, operationId: string): Promise<void> {
    await this.ensureReady()
    await this.ensureRecord(ref)
    await this.manager.resolveDeliveryUnknown(ref, operationId)
  }

  async archive(ref: AgentSessionRef, archived: boolean): Promise<void> {
    await this.ensureRecord(ref)
    // native 的归档索引在 LocalAgentService：只在统一层改状态会在重启后丢失。
    const source = this.nativeSourceFor(ref)
    if (source?.setThreadArchived && ref.projectId) {
      const result = await source.setThreadArchived(ref.projectId, ref.sessionId, archived)
      if (!result.ok) throw new Error(result.error ?? 'archive-failed')
    }
    await this.manager.archive(ref, archived)
  }

  async rename(ref: AgentSessionRef, title: string): Promise<void> {
    await this.ensureRecord(ref)
    const source = this.nativeSourceFor(ref)
    if (source?.renameThread && ref.projectId) {
      const result = await source.renameThread(ref.projectId, ref.sessionId, title)
      if (!result.ok) throw new Error(result.error ?? 'rename-failed')
    }
    await this.manager.rename(ref, title)
  }

  async setMode(ref: AgentSessionRef, modeId: string): Promise<void> {
    await this.ensureReady()
    await this.ensureRecord(ref)
    await this.manager.setMode(ref, modeId)
    // 记住这次选择：下个新会话（桌面或手机）建出来直接套用。
    await this.preferences.setMode(ref.agentId, modeId)
  }

  async setModel(ref: AgentSessionRef, modelId: string): Promise<void> {
    await this.ensureRecord(ref)
    await this.manager.setModel(ref, modelId)
  }

  async setConfigOption(ref: AgentSessionRef, optionId: string, value: unknown): Promise<void> {
    await this.ensureRecord(ref)
    await this.manager.setConfigOption(ref, optionId, value)
  }

  async authenticate(agentId: string, projectId: string | null, methodId: string): Promise<AgentAuthResult> {
    const adapter = this.acpAdapters.get(agentId)
    if (!adapter) throw new Error(`Agent ${agentId} does not support authentication`)
    const cwd = this.requireProjectPath(projectId)
    const result = await adapter.authenticate({ projectId, env: this.options.getEnv(projectId), cwd }, methodId)
    this.options.emit({ kind: 'auth', agentId, result })
    for (const meta of this.manager.listSessions().filter((item) => item.ref.agentId === agentId)) {
      await this.manager.applyEvent(meta.ref, { type: 'connection-updated', connection: result.ok ? 'ready' : 'authenticating', auth: result.auth })
    }
    return result
  }

  async respondElicitation(input: AgentRuntimeElicitationResponse): Promise<ElicitationResponse> {
    const pending = this.pendingElicitations.get(input.requestId)
    if (!pending) throw new Error(`Unknown elicitation request: ${input.requestId}`)
    const response = await this.hostServices.respondElicitation(pending.request, input.action, input.answers)
    this.pendingElicitations.delete(input.requestId)
    pending.resolve(response)
    return response
  }

  // ── 调试 / 诊断 ───────────────────────────────────────────

  debugSnapshot(query: AgentRuntimeDebugQuery): AgentRuntimeDebugSnapshot {
    const entries: AgentRuntimeDebugEntry[] = []
    const connections: AgentRuntimeDebugSnapshot['connections'] = []
    for (const adapter of this.acpAdapters.values()) {
      connections.push(...adapter.debugConnections())
      entries.push(
        ...adapter.debugEntries(query.connectionId, {
          direction: query.direction,
          kind: query.kind,
          method: query.method,
          contains: query.contains,
        }),
      )
    }
    entries.sort((left, right) => left.at - right.at || left.seq - right.seq)
    const bytes = entries.reduce((sum, entry) => sum + entry.payloadBytes, 0)
    return { entries, connections, usage: { entries: entries.length, bytes, maxEntries: 2000, maxBytes: 8 * 1024 * 1024 } }
  }

  // ── 外部事件入口 ──────────────────────────────────────────

  async ingestNativeEvent(event: Parameters<NativeAgentAdapter['ingestNativeEvent']>[0]): Promise<void> {
    await this.nativeAdapter?.ingestNativeEvent(event)
  }

  ingestTranscriptMessages(sessionId: string, messages: Parameters<TranscriptAgentAdapter['repository']['ingest']>[1]): void {
    this.transcriptAdapter?.repository.ingest(sessionId, messages)
  }

  async dispose(reason = 'agent runtime shutdown'): Promise<void> {
    await this.ready.catch(() => undefined)
    for (const pending of this.pendingElicitations.values()) pending.reject(new Error('Agent runtime disposed'))
    this.pendingElicitations.clear()
    await Promise.allSettled([...this.acpAdapters.values()].map((adapter) => adapter.close(reason)))
    await this.processManager.stopAll(reason).catch(() => undefined)
    await this.manager.closeAll(reason)
    await this.queueStore.close().catch(() => undefined)
    await this.terminal.dispose()
    await this.store.close()
    this.bus.clear()
  }

  // ── 内部装配 ──────────────────────────────────────────────

  private nativeSourceFor(ref: AgentSessionRef): NativeAgentSource | null {
    return this.nativeAdapter && ref.agentId === this.nativeAdapter.agentId ? this.nativeAdapter.source : null
  }

  private nativeSource(): NativeAgentSource {
    const source = this.nativeAdapter?.source
    if (!source) throw new Error('Native agent adapter is not configured')
    return source
  }

  private nativeOp<K extends keyof NativeAgentSource>(source: NativeAgentSource, name: K): NonNullable<NativeAgentSource[K]> {
    const operation = source[name]
    if (!operation) throw new Error(`Native capability ${String(name)} is not available`)
    return operation as NonNullable<NativeAgentSource[K]>
  }

  /** 会改写会话内容的 native 操作完成后重读磁盘：统一快照随广播一起更新，旧工作台也立即看到结果。 */
  private async reloadNativeThread(projectId: string, threadId: string): Promise<void> {
    const adapter = this.nativeAdapter
    const projectPath = adapter ? this.options.getProjectPath(projectId) : null
    if (!adapter || !projectPath) return
    try {
      await this.manager.loadSession(adapter.backendFor(projectId, projectPath), threadId)
    } catch {
      /* 读盘失败不改变已成功的命令；下次打开会话仍会重新读取 */
    }
  }

  private forgetNativeSession(projectId: string, threadId: string): void {
    const ref = this.manager.listSessions().find((meta) => meta.ref.projectId === projectId && meta.ref.sessionId === threadId)?.ref
    if (ref) this.manager.forgetSession(ref)
  }

  private repositoryFor(ref: AgentSessionRef): AgentSessionRepository | null {
    if (this.nativeAdapter && ref.agentId === this.nativeAdapter.agentId) return this.nativeAdapter.repository
    if (this.transcriptAdapter && !this.acpAdapters.has(ref.agentId) && ref.agentId !== this.nativeAdapter?.agentId) return this.transcriptAdapter.repository
    return null
  }

  private requireProjectPath(projectId: string | null): string {
    const path = projectId ? this.options.getProjectPath(projectId) : null
    if (!path) throw new Error(`Project path is unavailable for ${projectId ?? '(null)'}`)
    return path
  }

  private async acpBackendForProject(agentId: string, projectId: string | null) {
    await this.ensureReady()
    const adapter = this.acpAdapters.get(agentId)
    if (!adapter) throw new Error(`Agent ${agentId} is not registered`)
    return adapter.backendFor({ projectId, env: this.options.getEnv(projectId), cwd: this.requireProjectPath(projectId) })
  }

  private async acpBackendFor(ref: AgentSessionRef) {
    return this.acpBackendForProject(ref.agentId, ref.projectId)
  }

  private nativeBackendFor(ref: AgentSessionRef) {
    if (!this.nativeAdapter) throw new Error('Native agent adapter is not configured')
    return this.nativeAdapter.backendFor(ref.projectId ?? '', this.requireProjectPath(ref.projectId))
  }

  private async ensureRecord(ref: AgentSessionRef): Promise<void> {
    if (this.manager.getSessionMeta(ref)) return
    await this.loadSession(ref)
  }

  private async requestElicitation(request: AgentElicitationRequest): Promise<ElicitationResponse> {
    return new Promise<ElicitationResponse>((resolve, reject) => {
      this.pendingElicitations.set(request.requestId, { request, resolve, reject })
    })
  }

  /** Host Terminal 启动：按会话/项目环境走 WSL bash 或 Windows Git Bash，命令统一按 shell 命令行执行。 */
  private createTerminalSpawner(): TerminalSpawner {
    return (input) => {
      const launch = resolveTerminalLaunch({
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        target: this.resolveTerminalTarget(input.cwd, input.sessionId),
      })
      const child = spawn(launch.command, launch.args, {
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        env: { ...process.env, ...input.env, ...launch.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      return {
        pid: child.pid,
        onData: (listener) => {
          child.stdout?.on('data', (chunk: Buffer | string) => listener(String(chunk)))
          child.stderr?.on('data', (chunk: Buffer | string) => listener(String(chunk)))
        },
        onExit: (listener) => {
          child.on('exit', (code, signal) => listener(code, signal))
        },
        onSpawn: (listener) => {
          child.once('spawn', listener)
        },
        onError: (listener) => {
          child.once('error', listener)
        },
        kill: (signal) => {
          child.kill((signal as NodeJS.Signals | undefined) ?? 'SIGTERM')
        },
      }
    }
  }

  private resolveTerminalTarget(cwd: string, sessionId: string | undefined): TerminalShellTarget {
    const projectId = sessionId ? (this.sessionRefForId(sessionId)?.projectId ?? null) : null
    if (projectId) return this.terminalTargetFor(projectId, cwd)
    const root = longestContainingPath(cwd, this.options.listProjectPaths())
    return this.terminalTargetFor(root ? projectIdFromPath(root) : null, cwd)
  }

  private terminalTargetFor(projectId: string | null, cwd: string): TerminalShellTarget {
    const env = projectId ? this.options.getEnv(projectId) : null
    const target = resolveProjectShellTarget(cwd, env?.kind === 'wsl' ? env.distro : '')
    if (!target.useWsl) return { kind: 'windows' }
    if (!target.distro) throw new Error(`WSL distro is unknown for terminal cwd: ${cwd}`)
    return { kind: 'wsl', distro: target.distro }
  }

  private async approveHost(input: AgentRuntimeHostApprovalInput): Promise<boolean> {
    if (!this.options.approvals?.host) return false
    return this.options.approvals.host(input)
  }

  /** Host 服务只拿到协议里的 sessionId：在本进程已收录的会话里反查完整引用。 */
  private sessionRefForId(sessionId: string | undefined): AgentSessionRef | undefined {
    if (!sessionId) return undefined
    return this.manager.listSessions().find((meta) => meta.ref.sessionId === sessionId)?.ref
  }

  private async backupBeforeWrite(path: string): Promise<void> {
    const dir = this.options.backupsDir
    if (!dir) return
    await mkdir(dir, { recursive: true })
    const target = join(dir, `${this.now()}-${safeSegment(basename(path))}`)
    await copyFile(path, target).catch((error: unknown) => {
      // 新文件没有旧内容可备份；其它错误必须阻止写入。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
  }

  /** 供测试与后续远程层使用：当前活动会话（含能力快照）。 */
  listLiveSessions(): AgentSessionMeta[] {
    return this.manager.listSessions()
  }

  hasSession(ref: AgentSessionRef): boolean {
    return this.manager.getSessionMeta(ref) !== null
  }
}

function normalizePathForMatch(pathValue: string): string {
  return pathValue.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 终端 cwd 可能落在项目子目录里：取最长的包含根来确定项目环境。 */
function longestContainingPath(cwd: string, roots: readonly string[]): string | null {
  const normalizedCwd = normalizePathForMatch(cwd)
  if (!normalizedCwd) return null
  let best: { root: string; length: number } | null = null
  for (const root of roots) {
    const normalizedRoot = normalizePathForMatch(root)
    if (!normalizedRoot) continue
    if (normalizedCwd !== normalizedRoot && !normalizedCwd.startsWith(`${normalizedRoot}/`)) continue
    if (!best || normalizedRoot.length > best.length) best = { root, length: normalizedRoot.length }
  }
  return best?.root ?? null
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) return 0
  const offset = Number.parseInt(cursor, 10)
  return Number.isFinite(offset) && offset >= 0 ? offset : 0
}
