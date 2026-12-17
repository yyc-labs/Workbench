/**
 * Agent Runtime 主进程门面（docs/reference/agent-runtime-architecture.md §3.3 / §13.6）。
 *
 * 把 Connection / Session / Adapter / Host 组装成唯一入口：IPC、远程与手机只调用这里，
 * 不直接接触 Adapter 或事件存储。列表按 native / acp / transcript 三源合并，
 * 快照优先内存实时态，其次各 Repository，ACP 则按能力走 session/load。
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { conservativeCapabilities, intersectCapabilities, normalizeCapabilities } from '../../../shared/agentRuntime/capabilities'
import { type AgentSessionRepository, MAX_SESSION_QUERY_LIMIT, normalizeSessionQuery } from '../../../shared/agentRuntime/repository'
import type {
  AgentHostBackupListQuery,
  AgentHostBackupRecord,
  AgentHostBackupRestoreResult,
  AgentNativeQueueItem,
  AgentNativeSignal,
  AgentRuntimeAgentInfo,
  AgentRuntimeBroadcast,
  AgentRuntimeCachedSessionSchema,
  AgentRuntimeConnectionInfo,
  AgentRuntimeDebugEntry,
  AgentRuntimeDebugQuery,
  AgentRuntimeDebugSnapshot,
  AgentRuntimeElicitationResponse,
  AgentRuntimeListQuery,
  AgentRuntimeSessionList,
} from '../../../shared/agentRuntime/runtimeApi'
import { sessionRefKey, sessionRefsEqual, sha256Hex } from '../../../shared/agentRuntime/sessionKeys'
import type { AgentAuthResult, AgentCapabilityDraft, AgentCapabilitySnapshot, AgentConnectionKey, AgentElicitationRequest, AgentPermissionRequest, AgentPromptInput, AgentRuntimeEnv, AgentRuntimeEvent, AgentSessionMeta, AgentSessionRef, AgentSessionSummary, AgentThreadSnapshot } from '../../../shared/agentRuntime/types'
import type { ApprovalDecision, ApprovalQuestion } from '../../../shared/approval/types'
import { classifyAgentCommand } from '../../../shared/localAgent/commandPolicy'
import type { LocalAgentCommandRule } from '../../../shared/localAgent/commandRules'
import type {
  LocalAgentChangeDiffResult,
  LocalAgentCheckpointPreview,
  LocalAgentCheckpointRestoreResult,
  LocalAgentCompressResult,
  LocalAgentDeleteRunResult,
  LocalAgentDeleteThreadResult,
  LocalAgentRunChange,
  LocalAgentRunContextView,
  LocalAgentRunSummary,
  LocalAgentStoragePaths,
  LocalAgentSubagentTranscript,
  LocalAgentThreadPromptStatus,
  LocalAgentUndoResult,
} from '../../../shared/localAgent/types'
import { projectIdFromPath } from '../../../shared/rules'
import { resolveProjectShellTarget } from '../host-path'
import { AcpAgentAdapter } from './adapters/acp/acp-adapter'
import { CODEBUDDY_ACP_DESCRIPTOR } from './adapters/acp-codebuddy'
import { QODERCN_ACP_DESCRIPTOR } from './adapters/acp-qodercn'
import { type AgentAdapterDescriptor, buildConfigFingerprint } from './adapters/adapter'
import { NativeAgentAdapter, type NativeAgentSource } from './adapters/native/native-adapter'
import { TranscriptAgentAdapter, type TranscriptSource } from './adapters/transcript/transcript-adapter'
import { HostBackupStore } from './backup/host-backup-store'
import { restoreHostBackup } from './backup/restore-host-backup'
import { formatAskUserDecision, parseAskUserQuestions } from './browser-mcp/ask-user'
import type { BrowserMcpHttpServerEntry, BrowserMcpServer } from './browser-mcp/server'
import type { AcpTransport } from './connection/acp/acp-connection'
import { AgentProcessManager } from './connection/process-manager'
import { AcpLogFileWriter } from './debug/acp-log-file'
import { AgentEventBus } from './events/event-bus'
import { SessionEventStore } from './events/event-store'
import { collectExternalSessionChanges, computeExternalChangeDiff } from './external-changes'
import { type ElicitationResponse, HostElicitationService } from './host/elicitation'
import { type HostApprovalInput, type HostBackupOutcome, type HostFileHandle, type HostFileStat, HostFilesystemService } from './host/filesystem'
import { HostServices } from './host/index'
import type { McpServerConfig } from './host/mcp'
import { type HostPermissionDecision, HostPermissionService } from './host/permission'
import type { HostRequestScope } from './host/scope'
import { HostTerminalService, type TerminalSpawner } from './host/terminal'
import { buildWslProcessGroupKillArgs, resolveTerminalLaunch, type TerminalShellTarget } from './host/terminal-shell'
import { AgentRuntimePreferencesStore } from './preferences'
import { stripReplayedHistory } from './sessions/history-replay'
import { SessionQueueStore } from './sessions/queue-store'
import { AgentSessionManager } from './sessions/session-manager'
import { SessionMetaStore } from './sessions/session-meta-store'
import { createEmptyThread, replayThread } from './sessions/thread-projection'

/** 内置 ACP Agent：固定存在，用户自定义配置只能追加，不能覆盖或移除。 */
export const DEFAULT_ACP_DESCRIPTORS: readonly AgentAdapterDescriptor[] = [QODERCN_ACP_DESCRIPTOR, CODEBUDDY_ACP_DESCRIPTOR]

/** 单个 Repository 一次列表最多扫描多少条会话：覆盖长历史，同时避免异常游标无限翻页。 */
const MAX_REPOSITORY_SCAN = 5000

/** 浏览器 MCP 会话条目缓存上限：超出后淘汰最早签发的 token。 */
const MAX_BROWSER_MCP_ENTRIES = 500
/** Repository 目录缓存时长：覆盖手机端一轮自动翻页，避免每页都全量扫盘。 */
const REPOSITORY_SCAN_CACHE_MS = 15_000
/** 快照/元信息广播合并窗口：保持流式跟手，同时把整份快照的克隆频率压到个位数/秒。 */
const DEFAULT_BROADCAST_COALESCE_MS = 120
/** 空闲会话内存回收：轮次结束且无交互超过该时长后压缩事件并卸载快照，默认 10 分钟。 */
const DEFAULT_SESSION_IDLE_TTL_MS = 10 * 60_000
/** 空闲回收巡检间隔，默认 60 秒。 */
const DEFAULT_SESSION_IDLE_SWEEP_MS = 60_000

export interface AgentRuntimeHostApprovalInput {
  operation: 'fs-read' | 'fs-write' | 'terminal'
  title: string
  cwd: string
  /** 发起请求的会话（协议带 sessionId 时可解析）：审批卡据此标注归属。 */
  sessionRef?: AgentSessionRef
  /** 目标无法备份（链接 / 超大）：审批卡提示不可撤销（G11）。 */
  permanent?: boolean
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
  /** 项目内写排除规则（D9：只作用于写）；命中直接 denied，不提供审批绕过。 */
  isPathWriteExcluded?: (absolutePath: string) => boolean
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
    /** ask_user：经统一审批通道弹出一题一题的提问卡（与 native agent 同款 UI）。 */
    question?: (input: { sessionRef: AgentSessionRef; questions: ApprovalQuestion[] }) => Promise<ApprovalDecision | null>
    /** 取消 / 关闭 / 断线：作废该会话的挂起审批（由统一审批通道实现）。 */
    discardSession?: (sessionRef: AgentSessionRef) => void
  }
  openUrl?: (url: string) => Promise<void> | void
  mcpServers?: () => readonly McpServerConfig[]
  /** 内置浏览器 MCP：ACP Agent 声明 http MCP 时，为会话注入 browser_* 工具。 */
  browserMcp?: BrowserMcpServer
  /** ACP 描述符，默认 Qoder CN + CodeBuddy；传函数时每次操作实时读取（自定义配置改动无需重启） */
  acpDescriptors?: AgentAdapterDescriptor[] | (() => AgentAdapterDescriptor[])
  capabilityPolicies?: Record<string, AgentCapabilityDraft>
  processManagerOptions?: ConstructorParameters<typeof AgentProcessManager>[0]
  /** ACP 子进程登记目录（孤儿清扫用）；缺省 `<eventsRootDir>/../processes` */
  pidDir?: string
  /** 事件落盘批间隔（测试可设 0 立即发布），默认 50ms。 */
  eventFlushIntervalMs?: number
  /** 快照 / 元信息广播的合并窗口，默认 120ms；0 表示逐事件立即广播（测试用）。 */
  broadcastCoalesceMs?: number
  /** 空闲会话内存回收阈值（毫秒），默认 10 分钟；设 0 关闭。 */
  sessionIdleTtlMs?: number
  /** 空闲会话回收巡检间隔（毫秒），默认 60 秒；设 0 关闭巡检。 */
  sessionIdleSweepMs?: number
  /** 队列落盘防抖间隔，默认 150ms。 */
  queueDebounceMs?: number
  /** Agent 偏好文件（当前记每个 Agent 上次选择的模式）；缺省 `<eventsRootDir>/../preferences.json`。 */
  preferencesPath?: string
  /** 用户切换模式后同步到 `agent_servers.json` 的默认模式（内置与自定义共用）。 */
  onAcpModeChanged?: (agentId: string, modeId: string) => void
  /** 测试注入：用脚本化传输替换真实 ACP 进程。 */
  acpTransportFactory?: (descriptor: AgentAdapterDescriptor, key: AgentConnectionKey) => AcpTransport
  /** ACP 每连接并发会话数；缺省 1，接线后由设置实时读取。 */
  acpSessionConcurrency?: () => number
  /** 是否启用外部 ACP；返回 false 时不建 adapter、不启动进程并释放现有连接。缺省视为开启。 */
  acpEnabled?: () => boolean
  /** ACP 通信日志落盘路径；不传即关闭（默认），整条日志链路零开销。 */
  acpLogFilePath?: string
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
  /** ACP 会话元数据（meta.json）：重启后仍能出现在列表，正文由事件日志回放。 */
  private readonly sessionMetaStore: SessionMetaStore
  /** 启动时恢复的 ACP 会话元信息（只用于列表；正文在打开时按需回放）。 */
  private readonly persistedMetas = new Map<string, AgentSessionMeta>()
  /** Host 写入备份（G7）：内容 + 元数据；缺省目录时不记录。 */
  private readonly backups: HostBackupStore | null
  /** terminal pid → 启动目标：WSL / POSIX 进程组回收时按 pid 找回 distro 与 token（G8）。 */
  private readonly terminalLaunches = new Map<number, { target: TerminalShellTarget; token?: string }>()
  private readonly acpAdapters = new Map<string, AcpAgentAdapter>()
  /** 可选 ACP 通信日志落盘器；未开启为 null，adapter 侧日志链路整体禁用。 */
  private readonly acpLogWriter: AcpLogFileWriter | null
  private readonly nativeAdapter: NativeAgentAdapter | null
  private readonly transcriptAdapter: TranscriptAgentAdapter | null
  private readonly pendingElicitations = new Map<string, PendingElicitation>()
  /** ACP history.list 得到的仅元信息会话：不建记录，打开时再按能力 load。 */
  private readonly remoteMetas = new Map<string, AgentSessionMeta>()
  /** Repository 目录的短期缓存：手机连续翻页时避免每页都把磁盘全扫一遍。 */
  private readonly repositoryScanCache = new Map<string, { at: number; items: AgentSessionMeta[] }>()
  /** 启动恢复（队列 + 孤儿进程）完成前不允许发送或拉起进程。 */
  private readonly ready: Promise<void>
  /** 快照/元信息广播的合并窗口：流式期间每个 chunk 推整份快照会拖住主进程与渲染层。 */
  private readonly broadcastCoalesceMs: number
  /** 每个会话最多保留一份待发快照 + 一份待发元信息，窗口到期统一发。 */
  private readonly pendingBroadcasts = new Map<string, { timer: ReturnType<typeof setTimeout> | null; meta?: AgentSessionMeta; snapshot?: AgentThreadSnapshot }>()
  /** 浏览器 MCP 注入配置：按会话缓存，session/load 与断线重连复用同一个 token。 */
  private readonly browserMcpEntries = new Map<string, BrowserMcpHttpServerEntry>()
  /** ask_user：每个 MCP token 对应的会话 ref holder；建会话前 ref 为 null，rebind 时填充。 */
  private readonly askUserSessions = new Map<string, { ref: AgentSessionRef | null }>()
  private readonly sessionIdleTtlMs: number
  private readonly sessionIdleSweepMs: number
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null
  private idleSweeping = false
  private disposed = false

  constructor(options: AgentRuntimeServiceOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.broadcastCoalesceMs = Math.max(0, Math.floor(options.broadcastCoalesceMs ?? DEFAULT_BROADCAST_COALESCE_MS))
    this.sessionIdleTtlMs = Math.max(0, Math.floor(options.sessionIdleTtlMs ?? DEFAULT_SESSION_IDLE_TTL_MS))
    this.sessionIdleSweepMs = Math.max(0, Math.floor(options.sessionIdleSweepMs ?? DEFAULT_SESSION_IDLE_SWEEP_MS))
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
    this.sessionMetaStore = new SessionMetaStore({ rootDir: options.eventsRootDir })
    this.manager = new AgentSessionManager({
      store: this.store,
      bus: this.bus,
      now: this.now,
      queueStore: this.queueStore,
      onSnapshotChange: (snapshot) => this.queueSessionBroadcast(snapshot.session.ref, { snapshot }),
      onSessionMetaChange: (meta) => {
        // 流式期间防抖；轮次结束 / 归档等稳定态立即落盘，重启后列表不缺会话。
        const settled = meta.turn.status !== 'running' && meta.turn.status !== 'waiting-approval'
        this.persistSessionMeta(meta, { immediate: settled })
        this.queueSessionBroadcast(meta.ref, { meta })
      },
    })
    this.terminal = new HostTerminalService({
      spawn: this.createTerminalSpawner(),
      roots: (sessionId, scope) => this.sessionRoots(sessionId, scope),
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
      killTree: async (pid, child) => {
        const launch = this.terminalLaunches.get(pid)
        this.terminalLaunches.delete(pid)
        if (process.platform === 'win32') {
          // WSL：先按发行版内记录的 pgid 回收整组，再收掉 wsl.exe（D5）。
          if (launch?.target.kind === 'wsl' && launch.target.distro && launch.token) {
            await runProcessQuiet('wsl.exe', buildWslProcessGroupKillArgs(launch.target.distro, launch.token))
          }
          await runProcessQuiet('taskkill', ['/pid', String(pid), '/T', '/F'])
          return
        }
        // POSIX：spawn 时已 detached，pid 即进程组号，按负 pid 回收整组（D5）。
        try {
          process.kill(-pid, 'SIGTERM')
        } catch {
          try {
            child.kill('SIGTERM')
          } catch {
            /* 进程可能已退出 */
          }
        }
      },
      now: this.now,
    })
    this.backups = options.backupsDir
      ? new HostBackupStore({
          rootDir: options.backupsDir,
          now: this.now,
          resolveSessionRef: (sessionId) => this.sessionRefForId(sessionId),
        })
      : null
    const filesystem = new HostFilesystemService({
      roots: (sessionId, scope) => this.sessionRoots(sessionId, scope),
      realpath,
      readFile: (path) => readFile(path, 'utf8'),
      writeFile: (path, content) => writeFile(path, content, 'utf8'),
      lstat: async (path) => toHostFileStat(await lstat(path)),
      open: (path, flags) => this.openFileHandle(path, flags),
      ...(this.backups ? { backup: async (input): Promise<HostBackupOutcome> => this.backupBeforeWrite(input.path, input.sessionId) } : {}),
      ...(options.isPathWriteExcluded ? { isWriteExcluded: options.isPathWriteExcluded } : {}),
      approve: (input) =>
        this.approveHost({
          operation: input.operation === 'read' ? 'fs-read' : 'fs-write',
          title: input.path ?? '',
          cwd: input.path ? dirname(input.path) : '',
          sessionRef: this.sessionRefForId(input.sessionId),
          ...(input.permanent ? { permanent: true } : {}),
        }),
    })
    const permission = options.approvals?.permission ? new HostPermissionService({ request: options.approvals.permission, isDangerous: isDangerousPermission, now: this.now }) : undefined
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
          ...(options.native.resolveThreadSpend ? { resolveThreadSpend: options.native.resolveThreadSpend } : {}),
          now: this.now,
        })
      : null
    this.transcriptAdapter = options.transcript ? new TranscriptAgentAdapter({ source: options.transcript, bindMessageSink: false, now: this.now }) : null

    const processManager = new AgentProcessManager({
      ...options.processManagerOptions,
      pidDir: options.pidDir ?? join(options.eventsRootDir, '..', 'processes'),
    })
    this.processManager = processManager
    this.acpLogWriter = options.acpLogFilePath ? new AcpLogFileWriter(options.acpLogFilePath) : null
    if (this.acpLogWriter) {
      // 开启即落一条启动记录：文件立刻可见，用户能确认开关真的生效，不必等首次通信。
      this.acpLogWriter.append({ seq: 0, at: this.now(), direction: 'incoming', kind: 'notification', method: 'trace:started', payload: 'ACP trace logging enabled', payloadText: 'ACP trace logging enabled', payloadBytes: 0, redacted: false }, 'system')
    }
    this.syncAcpAdapters()
    this.ready = this.restoreRuntime()
  }

  /** 实时读取 ACP 总开关：缺省视为开启，配置未水合/旧版本也保持原行为。 */
  private acpIsEnabled(): boolean {
    return this.options.acpEnabled?.() !== false
  }

  /** 当前描述符：数组（测试）或实时读取函数（自定义 Agent 配置改动即时生效）。 */
  private resolveAcpDescriptors(): readonly AgentAdapterDescriptor[] {
    const source = this.options.acpDescriptors
    if (typeof source === 'function') return source()
    return source ?? DEFAULT_ACP_DESCRIPTORS
  }

  private createAcpAdapter(descriptor: AgentAdapterDescriptor): AcpAgentAdapter {
    const options = this.options
    const policy = options.capabilityPolicies?.[descriptor.agentId]
    return new AcpAgentAdapter({
      descriptor,
      processManager: this.processManager,
      sessionManager: this.manager,
      hostAdvertisement: this.hostServices.advertisement(),
      capabilityPolicy: policy ? normalizeCapabilities(policy, conservativeCapabilities('acp')) : undefined,
      ...(options.acpSessionConcurrency ? { sessionConcurrency: options.acpSessionConcurrency } : {}),
      ...(options.acpTransportFactory ? { transportFactory: (key: AgentConnectionKey) => options.acpTransportFactory!(descriptor, key) } : {}),
      ...(this.acpLogWriter ? { acpLogWriter: this.acpLogWriter } : {}),
      host: {
        handleRequest: (method, params, scope) => this.hostServices.handleRequest(method, params, scope),
        requestPermission: (request) => this.hostServices.requestPermission(request),
        // 危险动作的 allow-always 在进审批卡之前就过滤掉（D2）。
        filterPermissionOptions: (request) => this.hostServices.visibleOptions(request),
        requestElicitation: (request) => this.requestElicitation(request),
      },
      // 断线 / 失败：该连接下的会话「始终允许」与挂起审批全部作废，重连后旧审批不可用。
      onConnectionLost: (info) => {
        for (const meta of this.manager.listSessions()) {
          if (meta.ref.connectionId === info.connectionId) this.releaseSessionApprovals(meta.ref)
        }
      },
      now: this.now,
    })
  }

  /**
   * 对齐描述符与运行中的 Adapter：
   * - 新增：建 Adapter；
   * - command / args / env / v2 变化：关掉旧连接后重建（连接指纹变了，旧会话下次发送会自动重连）；
   * - 只改 label / 默认模式：原地更新描述符，不动进程；
   * - 配置里删掉或被禁用：关闭连接，历史会话仍按本地记录展示。
   */
  private syncAcpAdapters(): void {
    const nextIds = new Set<string>()
    // 禁用时按「无描述符」处理：下方清理循环会 close 所有 adapter，释放 ACP 子进程。
    const descriptors = this.acpIsEnabled() ? this.resolveAcpDescriptors() : []
    for (const descriptor of descriptors) {
      nextIds.add(descriptor.agentId)
      const existing = this.acpAdapters.get(descriptor.agentId)
      if (existing) {
        if (buildConfigFingerprint(existing.descriptor) === buildConfigFingerprint(descriptor)) {
          existing.descriptor = descriptor
          continue
        }
        this.acpAdapters.delete(descriptor.agentId)
        void existing.close('agent descriptor changed').catch(() => undefined)
        this.releaseAgentApprovals(descriptor.agentId)
      }
      this.acpAdapters.set(descriptor.agentId, this.createAcpAdapter(descriptor))
    }
    for (const [agentId, adapter] of this.acpAdapters) {
      if (nextIds.has(agentId)) continue
      this.acpAdapters.delete(agentId)
      void adapter.close('agent removed from config').catch(() => undefined)
      this.releaseAgentApprovals(agentId)
    }
  }

  /** Agent 被移除或配置变更：该 Agent 下所有会话的「始终允许」与挂起审批失效。 */
  private releaseAgentApprovals(agentId: string): void {
    for (const meta of this.manager.listSessions()) {
      if (meta.ref.agentId === agentId) this.releaseSessionApprovals(meta.ref)
    }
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
    try {
      for (const meta of await this.sessionMetaStore.list()) {
        // 重启后不可能还有承载中的轮次：落盘的 running / waiting-approval 一律按中断收尾，
        // 否则列表（含手机）会一直显示「运行中」，用户还得点进去才被纠正。
        const interrupted = meta.turn.status === 'running' || meta.turn.status === 'waiting-approval'
        const settled: AgentSessionMeta = interrupted ? { ...meta, turn: { status: 'failed', finishedAt: this.now(), errorCode: 'interrupted', delivery: 'unknown' } } : meta
        this.persistedMetas.set(sessionRefKey(settled.ref), settled)
        if (interrupted) this.persistSessionMeta(settled, { immediate: true })
      }
    } catch {
      /* 元数据损坏不应阻塞启动：列表退回内存与 Repository */
    }
    if (!this.disposed) this.startIdleSweep()
  }

  private startIdleSweep(): void {
    if (this.sessionIdleTtlMs <= 0 || this.sessionIdleSweepMs <= 0 || this.idleSweepTimer) return
    this.idleSweepTimer = setInterval(() => {
      void this.sweepIdleSessions()
    }, this.sessionIdleSweepMs)
    // 后台巡检不应阻止进程退出。
    this.idleSweepTimer.unref?.()
  }

  /**
   * 空闲会话内存回收：超过阈值无交互的会话先把内存事件压缩落盘，再卸载主进程里的完整快照，
   * 只留轻量休眠元信息；再次打开/收到迟到通知时按需从事件存储恢复。
   */
  private async sweepIdleSessions(): Promise<void> {
    if (this.disposed || this.idleSweeping || this.sessionIdleTtlMs <= 0) return
    this.idleSweeping = true
    try {
      for (const ref of this.manager.listIdleSessions(this.sessionIdleTtlMs, this.now())) {
        if (this.disposed) return
        try {
          const released = await this.store.releaseIdle(ref, this.sessionIdleTtlMs)
          if (!released) continue
          this.manager.unloadIdleSession(ref, this.sessionIdleTtlMs, this.now())
        } catch {
          /* 单会话回收失败不影响其他会话，下个周期再试 */
        }
      }
    } finally {
      this.idleSweeping = false
    }
  }

  /** 等待启动恢复完成；IPC 首屏与发送路径都要先过这里。 */
  private ensureReady(): Promise<void> {
    return this.ready
  }

  /**
   * 会话级广播合并：快照 / 元信息在窗口内只保留最新一份，窗口到期统一发出。
   * 事件帧本身已实时广播，渲染层靠事件保持流式；这里只压掉「每个 chunk 一整份快照」
   * 的重复结构化克隆，避免长会话下主进程与渲染层被整份快照拖慢。
   */
  private queueSessionBroadcast(ref: AgentSessionRef, update: { meta?: AgentSessionMeta; snapshot?: AgentThreadSnapshot }): void {
    // 轮次运行/等待审批期间，正文与队列都靠实时事件帧同步；此时每 120ms 再整份克隆一遍长会话
    // 只会拖慢主进程与渲染层，故只发轻量元信息，完整快照留到轮次收尾（状态落定）再补发一次。
    const turnStatus = update.snapshot?.session.turn.status ?? update.meta?.turn.status
    const live = turnStatus === 'running' || turnStatus === 'waiting-approval'
    const snapshot = live ? undefined : update.snapshot
    if (this.broadcastCoalesceMs === 0) {
      if (update.meta) this.options.emit({ kind: 'session-meta', meta: update.meta })
      if (snapshot) this.options.emit({ kind: 'snapshot', snapshot })
      return
    }
    const key = sessionRefKey(ref)
    const entry = this.pendingBroadcasts.get(key) ?? { timer: null }
    if (update.meta) entry.meta = update.meta
    // 运行/等待期不缓存整份快照：既省克隆，也避免一份旧的待发快照把实时事件归约结果盖回旧状态。
    if (live) entry.snapshot = undefined
    else if (update.snapshot) entry.snapshot = update.snapshot
    if (!entry.meta && !entry.snapshot) {
      this.pendingBroadcasts.delete(key)
      return
    }
    this.pendingBroadcasts.set(key, entry)
    if (entry.timer) return
    entry.timer = setTimeout(() => {
      entry.timer = null
      this.pendingBroadcasts.delete(key)
      if (entry.meta) this.options.emit({ kind: 'session-meta', meta: entry.meta })
      if (entry.snapshot) this.options.emit({ kind: 'snapshot', snapshot: entry.snapshot })
    }, this.broadcastCoalesceMs)
    entry.timer.unref?.()
  }

  private flushPendingBroadcasts(): void {
    for (const [key, entry] of this.pendingBroadcasts) {
      if (entry.timer) clearTimeout(entry.timer)
      this.pendingBroadcasts.delete(key)
      if (entry.meta) this.options.emit({ kind: 'session-meta', meta: entry.meta })
      if (entry.snapshot) this.options.emit({ kind: 'snapshot', snapshot: entry.snapshot })
    }
  }

  // ── 探测与列表 ──────────────────────────────────────────────

  /** 自定义 Agent 文件被手改：立即按新描述符增删/重建 Adapter，列表探测由调用方强制刷新。 */
  refreshAcpAdapters(): void {
    this.syncAcpAdapters()
  }

  async listAgents(force = false): Promise<AgentRuntimeAgentInfo[]> {
    await this.ensureReady()
    this.syncAcpAdapters()
    // 禁用时不探测（probe 会真实拉起 CLI）：从描述符合成灰显条目，保留标签且不产生进程。
    const acpInfos: AgentRuntimeAgentInfo[] = []
    if (!this.acpIsEnabled()) {
      for (const descriptor of this.resolveAcpDescriptors()) {
        acpInfos.push({
          agentId: descriptor.agentId,
          label: descriptor.label,
          protocol: 'acp',
          available: false,
          acp: true,
          protocolVersions: [],
          capabilities: conservativeCapabilities('acp'),
          ...(descriptor.defaultModeId ? { defaultModeId: descriptor.defaultModeId } : {}),
        })
      }
    } else {
      // 探测内部会真实拉起进程做 initialize 握手：并行执行，避免多个 Agent 串行累加。
      const probed = await Promise.all(
        [...this.acpAdapters.values()].map(async (adapter): Promise<AgentRuntimeAgentInfo> => {
          const probe = await adapter.probe(force)
          const policyDraft = this.options.capabilityPolicies?.[adapter.agentId]
          const policy = policyDraft ? normalizeCapabilities(policyDraft, conservativeCapabilities('acp')) : null
          const base = probe.capabilities ?? conservativeCapabilities('acp')
          const cachedSession = this.cachedSessionSchemaFor(adapter.agentId)
          const preferredMode = this.preferences.modeFor(adapter.agentId)
          const preferredModel = this.preferences.modelFor(adapter.agentId)
          const defaultModeId = adapter.descriptor.defaultModeId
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
            ...(cachedSession ? { cachedSession } : {}),
            ...(preferredMode ? { preferredMode } : {}),
            ...(preferredModel ? { preferredModel } : {}),
            ...(defaultModeId ? { defaultModeId } : {}),
          }
        }),
      )
      acpInfos.push(...probed)
    }
    const infos: AgentRuntimeAgentInfo[] = [...acpInfos]
    if (this.nativeAdapter) infos.push({ agentId: this.nativeAdapter.agentId, label: 'Local Agent', protocol: 'native', available: true, acp: false, protocolVersions: [], capabilities: conservativeCapabilities('native') })
    if (this.transcriptAdapter) infos.push({ agentId: this.transcriptAdapter.agentId, label: 'CLI Transcript', protocol: 'transcript', available: true, acp: false, protocolVersions: [], capabilities: conservativeCapabilities('transcript') })
    return infos
  }

  /**
   * 最新一条会话缓存下来的模式/模型/配置清单：新对话先复用，避免为了渲染控件提前建会话。
   * 只看内存实时态、重启恢复与远程目录；都没有就返回 null（控件等首次发送后再出现）。
   */
  private cachedSessionSchemaFor(agentId: string): AgentRuntimeCachedSessionSchema | null {
    let latest: AgentSessionMeta | undefined
    const consider = (meta: AgentSessionMeta) => {
      if (meta.ref.agentId !== agentId) return
      if (!latest || meta.updatedAt > latest.updatedAt) latest = meta
    }
    for (const meta of this.manager.listSessions()) consider(meta)
    for (const meta of this.persistedMetas.values()) consider(meta)
    for (const meta of this.remoteMetas.values()) consider(meta)
    if (!latest) return null
    const cached: AgentRuntimeCachedSessionSchema = {
      availableModes: latest.availableModes ?? [],
      availableModels: latest.availableModels ?? [],
      ...(latest.configOptions?.length ? { configOptions: latest.configOptions } : {}),
      ...(latest.mode ? { mode: latest.mode } : {}),
      ...(latest.model ? { model: latest.model } : {}),
    }
    return cached.availableModes.length || cached.availableModels.length || cached.configOptions?.length ? cached : null
  }

  /** 三源合并列表：内存实时态优先，Repository 补历史；分页按 updatedAt 倒序。 */
  async listSessions(query: AgentRuntimeListQuery): Promise<AgentRuntimeSessionList> {
    // 启动恢复（含 meta.json 目录）完成前列表会漏掉历史会话。
    await this.ensureReady()
    const normalized = normalizeSessionQuery(query)
    const excludedProtocols = new Set(query.excludeProtocols ?? [])
    const merged = new Map<string, AgentSessionMeta>()
    for (const meta of this.manager.listSessions()) merged.set(sessionRefKey(meta.ref), meta)
    for (const [key, meta] of this.remoteMetas) if (!merged.has(key)) merged.set(key, meta)
    // 重启后恢复的 ACP 会话：没有内存记录也能进入目录；比内存旧的不覆盖实时态。
    for (const [key, meta] of this.persistedMetas) {
      const existing = merged.get(key)
      if (!existing || meta.updatedAt > existing.updatedAt) merged.set(key, meta)
    }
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
      .filter((meta) => excludedProtocols.size === 0 || !excludedProtocols.has(meta.capabilities.protocol))
      .filter((meta) => normalized.projectId === undefined || meta.ref.projectId === normalized.projectId)
      .filter((meta) => !normalized.state?.length || normalized.state.includes(meta.state))
    // 同一会话只保留一条：连接重建后 connectionId 会变，磁盘上的旧 meta 可能带着旧 ref 再次被扫入。
    const byThread = new Map<string, AgentSessionMeta>()
    for (const meta of filtered) {
      const identity = `${meta.ref.agentId}\u0000${meta.ref.projectId ?? ''}\u0000${meta.ref.sessionId}`
      const existing = byThread.get(identity)
      if (!existing || meta.updatedAt > existing.updatedAt) byThread.set(identity, meta)
    }
    const deduped = [...byThread.values()].sort((left, right) => right.updatedAt - left.updatedAt)
    const offset = parseCursor(normalized.cursor)
    const items = deduped.slice(offset, offset + normalized.limit)
    const next = offset + items.length
    return { items, nextCursor: next < deduped.length ? String(next) : undefined }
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
    // 未声明 session/list 的 Agent（CodeBuddy）直接视为没有外部会话，不把 unsupported 抛给 UI。
    if (!backend.capabilities.history.list) return []
    const summaries: AgentSessionSummary[] = backend.listSessionSummaries ? await backend.listSessionSummaries() : backend.listSessions ? (await backend.listSessions()).map((ref) => ({ ref })) : []
    const metas = summaries.map(({ ref, title, updatedAt, cwd }) => {
      const described = this.manager.describeSession(ref, backend, title)
      // 用户手动命名的会话：Agent 列表里的标题不覆盖本地锁定的标题。
      const persisted = this.persistedMetas.get(sessionRefKey(ref))
      const locked = described.titleLocked ? described : persisted?.titleLocked ? persisted : null
      const meta = locked ? { ...described, title: locked.title, titleLocked: true } : described
      return { ...meta, ...(updatedAt ? { updatedAt } : {}), ...(cwd ? { cwd } : {}) }
    })
    for (const meta of metas) {
      // 只并入内存目录供显式拉取方（如手机 includeRemote）使用；不落 meta.json：
      // 桌面列表只展示本机已存元信息的会话，外部发现的历史不进本机目录。
      this.remoteMetas.set(sessionRefKey(meta.ref), meta)
    }
    return metas
  }

  // ── 快照 / 历史 ────────────────────────────────────────────

  async getSnapshot(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null> {
    await this.ensureReady()
    this.syncAcpAdapters()
    const live = this.manager.getSnapshot(ref)
    if (live) return live
    const repository = this.repositoryFor(ref)
    if (repository) {
      const snapshot = await repository.get(ref)
      if (snapshot) return snapshot
    }
    if (this.acpAdapters.has(ref.agentId)) {
      try {
        return await this.loadSession(ref)
      } catch (error) {
        // Agent 不可用 / 不支持 session/load：用本地 meta + 事件日志回放出历史正文。
        const restored = await this.restorePersistedSnapshot(ref)
        if (restored) return restored
        throw error
      }
    }
    return this.restorePersistedSnapshot(ref)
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
    this.syncAcpAdapters()
    if (this.acpAdapters.has(ref.agentId)) {
      const backend = await this.acpBackendFor(ref)
      // 重启后会话内存记录已丢：用持久化 meta 里的会话 cwd 重建，避免把会话重新挂回项目根。
      const persistedCwd = this.persistedMetas.get(sessionRefKey(ref))?.cwd
      const sessionKey = sessionRefKey(ref)
      const mcpServers = await this.browserMcpServersFor(sessionKey, ref.projectId, backend.capabilities)
      const snapshot = await this.manager.loadSession(backend, ref.sessionId, { ...options, ...(persistedCwd ? { cwd: persistedCwd } : {}), ...(mcpServers ? { mcpServers } : {}) })
      // 旧会话经 session/load 打开：重启后 MCP token 的 holder 是新建的（ref 为 null）。
      // 这里把实际会话 ref 补进去，否则 Agent 调 ask_user 会报「No active agent session」。
      this.rebindBrowserMcpEntry(sessionKey, sessionRefKey(snapshot.session.ref), snapshot.session.ref)
      this.adoptLoadedRef(ref, snapshot.session)
      // Agent 在 session/load 里回报的 currentModeId 常是它自己的默认值（如 ask）：
      // 重开旧对话时再套一次全局模式，否则会退回 ask。
      await this.applyPreferredMode(snapshot.session.ref, this.manager.getSnapshot(snapshot.session.ref)?.session ?? snapshot.session)
      return this.manager.getSnapshot(snapshot.session.ref) ?? snapshot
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

  /**
   * ACP 会话的浏览器 MCP 注入：仅当 Agent 声明 mcpCapabilities.http、会话属于某个项目、
   * 且内置浏览器已开启时发放配置。同一会话复用缓存条目，session/load 与断线重连不会换 token，
   * 浏览器 tab 的归属 scope 也因此保持稳定。
   */
  private async browserMcpServersFor(key: string, projectId: string | null, capabilities: AgentCapabilitySnapshot): Promise<unknown[] | null> {
    const bridge = this.options.browserMcp
    if (!bridge || capabilities.protocol !== 'acp' || capabilities.mcp?.http !== true || !projectId) return null
    const cached = this.browserMcpEntries.get(key)
    if (cached) return [cached]
    const projectPath = this.options.getProjectPath(projectId)
    if (!projectPath) return null
    // 会话 key 含 NUL 分隔符，不能直接进 tab scope（会被下载目录等路径拼接用到）。
    const holder: { ref: AgentSessionRef | null } = { ref: null }
    const entry = await bridge.issue({ projectId, projectPath, scopeId: `acp-${sha256Hex(key).slice(0, 24)}`, sessionRef: () => holder.ref })
    if (!entry) return null
    this.cacheBrowserMcpEntry(key, entry)
    this.askUserSessions.set(key, holder)
    return [entry]
  }

  private cacheBrowserMcpEntry(key: string, entry: BrowserMcpHttpServerEntry): void {
    while (this.browserMcpEntries.size >= MAX_BROWSER_MCP_ENTRIES) {
      const oldest = this.browserMcpEntries.keys().next().value
      if (oldest === undefined) break
      this.browserMcpEntries.delete(oldest)
    }
    this.browserMcpEntries.set(key, entry)
  }

  private rebindBrowserMcpEntry(from: string, to: string, sessionRef?: AgentSessionRef): void {
    const entry = this.browserMcpEntries.get(from)
    if (!entry) return
    this.browserMcpEntries.delete(from)
    this.cacheBrowserMcpEntry(to, entry)
    const holder = this.askUserSessions.get(from)
    if (holder) {
      this.askUserSessions.delete(from)
      holder.ref = sessionRef ?? null
      this.askUserSessions.set(to, holder)
    }
  }

  /**
   * 连接重建后同一个会话可能被重新推导出新的 connectionId：把持久化 / 远端目录里的旧 key
   * 迁到实际 ref 上，列表不会同时留着新旧两条，重启后再按旧 key 发消息也不会 Unknown。
   */
  private adoptLoadedRef(requested: AgentSessionRef, live: AgentSessionMeta): void {
    if (live.capabilities?.protocol !== 'acp') return
    let oldKey: string
    let newKey: string
    try {
      oldKey = sessionRefKey(requested)
      newKey = sessionRefKey(live.ref)
    } catch {
      return
    }
    if (oldKey === newKey) return
    this.persistedMetas.delete(oldKey)
    this.remoteMetas.delete(oldKey)
    // connectionId 漂移时 MCP token 的缓存键也要迁移，否则旧 token 的 holder 找不到会话。
    this.rebindBrowserMcpEntry(oldKey, newKey, live.ref)
    this.persistSessionMeta(live, { immediate: true })
    this.options.emit({ kind: 'session-meta', meta: live })
  }

  // ── 会话动作 ──────────────────────────────────────────────

  async createSession(input: { agentId: string; projectId: string | null; title?: string; cwd?: string; additionalDirectories?: string[]; modelId?: string }): Promise<AgentThreadSnapshot> {
    if (this.nativeAdapter && input.agentId === this.nativeAdapter.agentId) {
      const path = input.cwd ?? this.requireProjectPath(input.projectId)
      const backend = this.nativeAdapter.backendFor(input.projectId ?? '', path)
      return this.manager.createSession(backend, { title: input.title, cwd: path, ...(input.modelId ? { modelId: input.modelId } : {}) }, input.title)
    }
    // ACP 总开关关闭时不建会话（native 已在上面放行），历史会话仍可查看。
    if (!this.acpIsEnabled()) throw new Error('ACP_DISABLED')
    const backend = await this.acpBackendForProject(input.agentId, input.projectId)
    // 会话可以带自己的工作目录；缺省仍是项目根。additionalDirectories 原样进 session/new。
    const cwd = input.cwd ?? this.requireProjectPath(input.projectId)
    // 新会话还没有 sessionId：先用临时 key 发放 MCP 配置，建会话后迁移到正式 key。
    const pendingKey = `pending:${randomUUID()}`
    const mcpServers = await this.browserMcpServersFor(pendingKey, input.projectId, backend.capabilities)
    const snapshot = await this.manager.createSession(backend, { title: input.title, cwd, ...(input.additionalDirectories?.length ? { additionalDirectories: input.additionalDirectories } : {}), ...(input.modelId ? { modelId: input.modelId } : {}), ...(mcpServers ? { mcpServers } : {}) }, input.title)
    this.rebindBrowserMcpEntry(pendingKey, sessionRefKey(snapshot.session.ref), snapshot.session.ref)
    // 新会话沿用该 Agent 上次选择的模式/模型；不在当前清单里就保持 Agent 默认。
    await this.applyPreferredMode(snapshot.session.ref, snapshot.session)
    await this.applyPreferredModel(snapshot.session.ref, this.manager.getSnapshot(snapshot.session.ref)?.session ?? snapshot.session)
    return this.manager.getSnapshot(snapshot.session.ref) ?? snapshot
  }

  /** 新建 ACP 会话后套用偏好模式：失败只回落到 Agent 默认，不阻塞会话创建。 */
  private async applyPreferredMode(ref: AgentSessionRef, session: AgentSessionMeta): Promise<void> {
    // 用户偏好优先；自定义 Agent 没被用过时套用配置里的默认模式。
    const preferred = this.preferences.modeFor(ref.agentId) ?? this.acpAdapters.get(ref.agentId)?.descriptor.defaultModeId
    if (!preferred || preferred === session.mode) return
    if (!session.availableModes?.some((mode) => mode.id === preferred)) return
    if (!this.manager.getBackend(ref)?.setMode) return
    await this.manager.setMode(ref, preferred).catch(() => undefined)
  }

  /** 新建 ACP 会话后套用偏好模型：Agent 没声明模型清单或偏好已失效时保持默认。 */
  private async applyPreferredModel(ref: AgentSessionRef, session: AgentSessionMeta): Promise<void> {
    const preferred = this.preferences.modelFor(ref.agentId)
    if (!preferred || preferred === session.model) return
    if (!session.availableModels?.some((model) => model.id === preferred)) return
    if (!this.manager.getBackend(ref)?.setModel) return
    await this.manager.setModel(ref, preferred).catch(() => undefined)
  }

  async sendPrompt(ref: AgentSessionRef, input: AgentPromptInput) {
    try {
      await this.ensureReady()
      const live = await this.ensureRecord(ref)
      await this.ensureLiveBackend(live)
      // 同一项目同种 ACP 同时只允许一个会话在跑：新建拦截挡不住「跑旧会话」，
      // 且停掉的会话 state 仍是 active，会把新建误判为重复。只在真正运行时互斥。
      const liveMeta = this.manager.getSessionMeta(live)
      if (liveMeta?.capabilities.protocol === 'acp') {
        // 仅靠不建 adapter 挡不住旧会话续发（ensureLiveBackend 会提前 return），这里显式拦。
        if (!this.acpIsEnabled()) throw new Error('ACP_DISABLED')
        const busy = this.manager.listSessions().find((meta) => meta.capabilities.protocol === 'acp' && meta.ref.sessionId !== live.sessionId && meta.ref.agentId === live.agentId && meta.ref.projectId === live.projectId && (meta.turn.status === 'running' || meta.turn.status === 'waiting-approval'))
        if (busy) throw new Error('ACP_SESSION_BUSY')
      }
      return await this.manager.sendPrompt(live, input)
    } catch (error) {
      // 发送失败（含连接已断）：本轮不可能再收到审批结论，先作废该会话的挂起审批再抛出。
      this.releaseSessionApprovals(ref)
      throw error
    }
  }

  /** 设置页：列出运行中的 ACP 进程，附上该连接的会话统计。 */
  async listConnections(): Promise<AgentRuntimeConnectionInfo[]> {
    await this.ensureReady()
    this.syncAcpAdapters()
    // 会话统计要覆盖重启后恢复的元数据：只数内存实时态会让空闲连接显示 0 个会话。
    const counts = new Map<string, { sessions: number; runningSessions: number }>()
    const seen = new Set<string>()
    const collect = (metas: Iterable<AgentSessionMeta>) => {
      for (const meta of metas) {
        const key = sessionRefKey(meta.ref)
        if (seen.has(key)) continue
        seen.add(key)
        const connectionId = meta.ref.connectionId
        const entry = counts.get(connectionId) ?? { sessions: 0, runningSessions: 0 }
        entry.sessions += 1
        if (meta.turn.status === 'running' || meta.turn.status === 'waiting-approval') entry.runningSessions += 1
        counts.set(connectionId, entry)
      }
    }
    collect(this.manager.listSessions())
    collect(this.persistedMetas.values())
    collect(this.remoteMetas.values())
    const infos: AgentRuntimeConnectionInfo[] = []
    for (const adapter of this.acpAdapters.values()) {
      for (const connection of adapter.listConnections()) {
        const entry = counts.get(connection.connectionId)
        infos.push({
          connectionId: connection.connectionId,
          agentId: adapter.agentId,
          agentLabel: adapter.descriptor.label,
          projectId: connection.key.projectId,
          cwd: connection.key.cwd,
          status: connection.status,
          lastUsedAt: connection.lastUsedAt,
          sessions: entry?.sessions ?? 0,
          runningSessions: entry?.runningSessions ?? 0,
        })
      }
    }
    infos.sort((left, right) => right.lastUsedAt - left.lastUsedAt)
    return infos
  }

  /** 手动结束连接：等同空闲回收，只结束进程；下次发送会重连并 load 会话。 */
  async stopConnection(connectionId: string): Promise<boolean> {
    await this.ensureReady()
    this.syncAcpAdapters()
    for (const adapter of this.acpAdapters.values()) {
      if (await adapter.stopConnection(connectionId)) return true
    }
    return false
  }

  /** 预热连接：打开/选中 ACP Agent 时先建立进程与 initialize，首发不用再等冷启动。 */
  async warmConnection(agentId: string, projectId: string | null): Promise<boolean> {
    if (!this.acpIsEnabled()) return false
    await this.ensureReady()
    this.syncAcpAdapters()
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
    this.syncAcpAdapters()
    if (!this.acpAdapters.has(ref.agentId)) return
    const backend = await this.acpBackendFor(ref)
    if (this.manager.getBackend(ref) !== backend) {
      const mcpServers = await this.browserMcpServersFor(sessionRefKey(ref), ref.projectId, backend.capabilities)
      await this.manager.loadSession(backend, ref.sessionId, mcpServers ? { mcpServers } : {})
      // 空闲回收 / 断线重连后 load 会把模式改回 Agent 默认（常为 ask）：发送前补回全局模式。
      const live = this.manager.getSessionMeta(ref)
      if (live) await this.applyPreferredMode(ref, live)
    }
  }

  async cancel(ref: AgentSessionRef): Promise<void> {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    try {
      await this.manager.cancel(live)
    } finally {
      // 取消后挂起审批与「始终允许」立即作废：审批卡自动收起，重试也不再沿用旧的 remembered。
      this.releaseSessionApprovals(live)
    }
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
    const [runs, details] = await Promise.all([source.listRuns(projectId), source.listQueuedDetails?.(projectId) ?? Promise.resolve([])])
    const byId = new Map(runs.map((run) => [run.id, run]))
    const detailById = new Map(details.map((detail) => [detail.runId, detail]))
    const items: AgentNativeQueueItem[] = []
    ids.forEach((runId, position) => {
      const run = byId.get(runId)
      if (!run) return
      const threadId = run.threadId ?? runId
      const detail = detailById.get(runId)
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
        prompt: detail?.prompt ?? run.title,
        attachments: detail?.attachments ?? [],
        files: detail?.files ?? [],
        contextNotes: detail?.contextNotes ?? [],
        ...(run.queueError ? { error: run.queueError } : {}),
      })
    })
    return items
  }

  async removeQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    if (await this.manager.removeQueued(live, operationId)) return true
    const source = this.nativeSourceFor(live)
    if (source?.removeQueued && live.projectId) return (await source.removeQueued(live.projectId, operationId)).ok
    return false
  }

  async promoteQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    if (await this.manager.promoteQueued(live, operationId)) return true
    const source = this.nativeSourceFor(live)
    if (source?.promoteQueued && live.projectId) return (await source.promoteQueued(live.projectId, operationId)).ok
    return false
  }

  /** 拖拽排序：统一调度器的 Turn 与 native 的排队 run 共用一个入口，targetOperationId 为空即置顶。 */
  async reorderQueued(ref: AgentSessionRef, operationId: string, targetOperationId: string | null): Promise<boolean> {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    if (await this.manager.reorderQueued(live, operationId, targetOperationId)) return true
    const source = this.nativeSourceFor(live)
    if (source?.reorderQueued && live.projectId) return (await source.reorderQueued(live.projectId, operationId, targetOperationId)).ok
    return false
  }

  /** 重试停在队列里的条目（派发前被拒 / 送达未知）。 */
  async retryQueued(ref: AgentSessionRef, operationId: string): Promise<boolean> {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    if (await this.manager.retryQueued(live, operationId)) return true
    const source = this.nativeSourceFor(live)
    if (source?.retryQueued && live.projectId) return (await source.retryQueued(live.projectId, operationId)).ok
    return false
  }

  /** 队列卡里的「插话」：把还在排队的这条直接注入当前轮。 */
  async injectQueued(ref: AgentSessionRef, operationId: string) {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    await this.ensureLiveBackend(live)
    return await this.manager.injectQueued(live, operationId)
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
    const live = await this.ensureRecord(ref)
    await this.manager.resolveDeliveryUnknown(live, operationId)
  }

  async archive(ref: AgentSessionRef, archived: boolean): Promise<void> {
    const live = await this.ensureRecord(ref)
    // native 的归档索引在 LocalAgentService：只在统一层改状态会在重启后丢失。
    const source = this.nativeSourceFor(live)
    if (source?.setThreadArchived && live.projectId) {
      const result = await source.setThreadArchived(live.projectId, live.sessionId, archived)
      if (!result.ok) throw new Error(result.error ?? 'archive-failed')
    }
    await this.manager.archive(live, archived)
  }

  async rename(ref: AgentSessionRef, title: string): Promise<void> {
    const live = await this.ensureRecord(ref)
    const trimmed = title.trim()
    if (!trimmed) return
    // ACP：声明 title 能力时用 session/set_title 同步给 Agent，标题以 Agent 存储结果为准。
    const backend = this.manager.getBackend(live)
    if (backend?.renameSession && backend.capabilities.actions.rename) {
      const stored = await backend.renameSession(live, trimmed)
      await this.manager.rename(live, stored?.trim() || trimmed, { locked: true })
      return
    }
    const source = this.nativeSourceFor(live)
    if (source?.renameThread && live.projectId) {
      const result = await source.renameThread(live.projectId, live.sessionId, trimmed)
      if (!result.ok) throw new Error(result.error ?? 'rename-failed')
    }
    await this.manager.rename(live, trimmed, { locked: true })
  }

  /** 新对话首连前的模式/模型选择：只落偏好，不建会话、不拉进程；首条消息建会话时统一套用。 */
  async setAgentPreference(agentId: string, input: { modeId?: string; modelId?: string }): Promise<void> {
    await this.ensureReady()
    if (!this.acpAdapters.has(agentId)) return
    if (input.modeId) {
      await this.preferences.setMode(agentId, input.modeId)
      this.writeAgentModeToFile(agentId, input.modeId)
    }
    if (input.modelId) await this.preferences.setModel(agentId, input.modelId)
  }

  async setMode(ref: AgentSessionRef, modeId: string): Promise<void> {
    await this.ensureReady()
    const live = await this.ensureRecord(ref)
    await this.manager.setMode(live, modeId)
    // 记住这次选择：下个新会话（桌面或手机）建出来直接套用。
    await this.preferences.setMode(live.agentId, modeId)
    this.writeAgentModeToFile(live.agentId, modeId)
  }

  /** 模式选择回写 agent_servers.json；写文件失败不影响模式已经生效。 */
  private writeAgentModeToFile(agentId: string, modeId: string): void {
    try {
      this.options.onAcpModeChanged?.(agentId, modeId)
    } catch {
      /* 文件不可写：偏好已落盘，模式仍按内存生效 */
    }
  }

  async setModel(ref: AgentSessionRef, modelId: string): Promise<void> {
    const live = await this.ensureRecord(ref)
    await this.manager.setModel(live, modelId)
    // 与模式同口径：记住这次选择，下个新会话建出来直接套用。
    await this.preferences.setModel(live.agentId, modelId)
  }

  async setConfigOption(ref: AgentSessionRef, optionId: string, value: unknown): Promise<void> {
    const live = await this.ensureRecord(ref)
    await this.manager.setConfigOption(live, optionId, value)
  }

  async authenticate(agentId: string, projectId: string | null, methodId: string): Promise<AgentAuthResult> {
    this.syncAcpAdapters()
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
    this.syncAcpAdapters()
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
    this.disposed = true
    if (this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer)
      this.idleSweepTimer = null
    }
    await this.ready.catch(() => undefined)
    // 合并窗口里还压着最后一次快照/元信息：关机前补发，渲染层与远程拿到最终状态。
    this.flushPendingBroadcasts()
    for (const pending of this.pendingElicitations.values()) pending.reject(new Error('Agent runtime disposed'))
    this.pendingElicitations.clear()
    await Promise.allSettled([...this.acpAdapters.values()].map((adapter) => adapter.close(reason)))
    await this.processManager.stopAll(reason).catch(() => undefined)
    await this.manager.closeAll(reason)
    await this.queueStore.close().catch(() => undefined)
    // 流式防抖中的元数据立即落盘：下次启动列表 / 打开才不会缺最后状态。
    await this.sessionMetaStore.flush().catch(() => undefined)
    await this.terminal.dispose()
    await this.options.browserMcp?.dispose().catch(() => undefined)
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
    this.syncAcpAdapters()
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

  private async ensureRecord(ref: AgentSessionRef): Promise<AgentSessionRef> {
    if (this.manager.hasLiveRecord(ref)) return ref
    await this.loadSession(ref)
    return this.adoptLiveRef(ref)
  }

  /**
   * 对齐到内存里的真实会话：重启 / 连接重建后，调用方手里的 connectionId 可能已被重新推导
   * （项目路径、环境或配置指纹变化），按原 ref 查内存记录会得到 Unknown agent session。
   * 先按精确 ref 找，找不到再按 agent + session（+ 项目）认领会话。
   */
  private adoptLiveRef(ref: AgentSessionRef): AgentSessionRef {
    let exact: AgentSessionRef | null = null
    let loose: AgentSessionRef | null = null
    for (const meta of this.manager.listSessions()) {
      if (sessionRefsEqual(meta.ref, ref)) {
        exact = meta.ref
        break
      }
      if (!loose && meta.ref.agentId === ref.agentId && meta.ref.sessionId === ref.sessionId && (ref.projectId === null || meta.ref.projectId === ref.projectId)) {
        loose = meta.ref
      }
    }
    return exact ?? loose ?? ref
  }

  private async requestElicitation(request: AgentElicitationRequest): Promise<ElicitationResponse> {
    return new Promise<ElicitationResponse>((resolve, reject) => {
      this.pendingElicitations.set(request.requestId, { request, resolve, reject })
    })
  }

  /**
   * ACP Agent 经 MCP 调用 ask_user：转成 elicitation 表单投递到会话 UI，阻塞等用户回答。
   * 返回 MCP 工具结果（文本 + isError），调用方据此回传 Agent。
   */
  async askUserViaMcp(sessionRef: AgentSessionRef | null, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    if (!sessionRef) return { text: 'No active agent session to ask the user in.', isError: true }
    const questions = parseAskUserQuestions(args)
    if (!questions.length) return { text: 'ask_user requires questions with at least 2 options each.', isError: true }
    const ask = this.options.approvals?.question
    if (!ask) return { text: 'ask_user is not available in this runtime.', isError: true }
    // 提问卡阻塞期间把 turn 标成 waiting-approval：列表/头部徽标从「运行中」切成「等待审批」。
    // 只在确实有运行中的轮次时切，避免无轮次会话被误标成等待态。
    const turn = this.manager.getSessionMeta(sessionRef)?.turn
    const operationId = turn?.status === 'running' ? turn.operationId : null
    const requestId = randomUUID()
    if (operationId) {
      await this.manager.applyEvent(sessionRef, { type: 'turn-updated', turn: { status: 'waiting-approval', requestId, operationId } })
    }
    try {
      const decision = await ask({ sessionRef, questions })
      return formatAskUserDecision(questions, decision)
    } finally {
      // 回答/取消后恢复运行中；真正的 completed/cancelled 仍由 sendPrompt 收尾。
      // 会话在等待期间被取消时不恢复，避免把已终止的轮次重新点亮。
      const current = this.manager.getSessionMeta(sessionRef)?.turn
      if (operationId && current?.status === 'waiting-approval' && current.requestId === requestId) {
        await this.manager.applyEvent(sessionRef, { type: 'turn-updated', turn: { status: 'running', startedAt: this.now(), operationId, delivery: 'sent' } })
      }
    }
  }

  /** Host Terminal 启动：按会话/项目环境走 WSL bash 或 Windows Git Bash，命令统一按 shell 命令行执行。 */
  private createTerminalSpawner(): TerminalSpawner {
    return (input) => {
      const target = this.resolveTerminalTarget(input.cwd, input.sessionId)
      // WSL 用独立进程组 + pgid 文件，kill 时按发行版内 pgid 整组回收（D5）。
      const token = target.kind === 'wsl' ? randomUUID() : undefined
      const launch = resolveTerminalLaunch({
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        target,
        ...(token ? { processGroupToken: token } : {}),
      })
      const child = spawn(launch.command, launch.args, {
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        env: { ...process.env, ...input.env, ...launch.env },
        windowsHide: true,
        // POSIX：detached 建立新进程组，kill 用 process.kill(-pid)。
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      if (child.pid) this.terminalLaunches.set(child.pid, { target, ...(token ? { token } : {}) })
      const forget = () => {
        if (child.pid) this.terminalLaunches.delete(child.pid)
      }
      return {
        pid: child.pid,
        onData: (listener) => {
          child.stdout?.on('data', (chunk: Buffer | string) => listener(String(chunk)))
          child.stderr?.on('data', (chunk: Buffer | string) => listener(String(chunk)))
        },
        onExit: (listener) => {
          child.on('exit', (code, signal) => {
            forget()
            listener(code, signal)
          })
        },
        onSpawn: (listener) => {
          child.once('spawn', listener)
        },
        onError: (listener) => {
          child.once('error', (error) => {
            forget()
            listener(error)
          })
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

  /** 只持久化 ACP 会话：native / transcript 已有各自 Repository，避免两套目录互相覆盖。 */
  private persistSessionMeta(meta: AgentSessionMeta, options: { immediate?: boolean } = {}): void {
    if (meta.capabilities?.protocol !== 'acp') return
    this.persistedMetas.set(sessionRefKey(meta.ref), meta)
    this.sessionMetaStore.save(meta, options)
  }

  /**
   * 本地回放：meta.json + events.jsonl 重建快照（authority=local）。
   * 用于重启后打开会话或 Agent 暂时不可用；running 轮次没有进程承载，按 interrupted 收尾。
   */
  private async restorePersistedSnapshot(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null> {
    let key: string
    try {
      key = sessionRefKey(ref)
    } catch {
      return null
    }
    const meta = this.persistedMetas.get(key) ?? (await this.sessionMetaStore.read(ref))
    const read = await this.store.read(ref)
    if (!meta && read.events.length === 0 && !read.snapshot) return null

    const base: AgentSessionMeta = meta ?? {
      ref,
      title: ref.sessionId,
      state: 'active',
      connection: 'disconnected',
      auth: 'unknown',
      turn: { status: 'idle' },
      capabilities: conservativeCapabilities('acp'),
      createdAt: read.events[0]?.receivedAt ?? this.now(),
      updatedAt: read.events[read.events.length - 1]?.receivedAt ?? this.now(),
      children: [],
    }
    let snapshot = createEmptyThread(base)
    if (read.snapshot) {
      const restored = read.snapshot as AgentThreadSnapshot
      if (restored?.session?.ref) snapshot = { ...restored, session: { ...restored.session, ...base } }
    }
    const envelopes = stripReplayedHistory(read.events.map((event) => ({ sessionRef: event.sessionRef, event: event.payload as AgentRuntimeEvent })))
    snapshot = replayThread(snapshot, envelopes)

    let session: AgentSessionMeta = { ...snapshot.session, connection: 'disconnected' }
    if (session.turn.status === 'running' || session.turn.status === 'waiting-approval') {
      session = { ...session, turn: { status: 'failed', finishedAt: this.now(), errorCode: 'interrupted', delivery: 'unknown' } }
    }
    // 队列以调度器（queue.json 恢复）为准：事件日志里的旧队列事件可能停在消费前，不能拿来画排队项。
    snapshot = { ...snapshot, authority: 'local', replay: 'live', session, queue: this.manager.queuedTurns(ref) }
    this.persistSessionMeta(session, { immediate: true })
    return snapshot
  }

  /** 会话级审批清理：记住的「始终允许」与挂起的审批卡一起作废（取消 / 关闭 / 断线 / 发送失败）。 */
  private releaseSessionApprovals(ref: AgentSessionRef): void {
    try {
      this.hostServices.invalidateSession(ref)
      this.options.approvals?.discardSession?.(ref)
    } catch {
      /* 清理失败不影响主流程：下一次请求仍会重新审批 */
    }
  }

  /** Host 服务只拿到协议里的 sessionId：在本进程已收录的会话里反查完整引用。 */
  private sessionRefForId(sessionId: string | undefined): AgentSessionRef | undefined {
    if (!sessionId) return undefined
    return this.manager.listSessions().find((meta) => meta.ref.sessionId === sessionId)?.ref
  }

  /**
   * Host 文件/终端允许直接访问的根：限定到当前会话项目与会话 cwd。
   * 不能直接返回全部项目路径——resolveContainedPath 会对每个根 realpath，
   * 触到其它项目的休眠 WSL UNC 路径会冷启动发行版。
   */
  private sessionRoots(sessionId?: string, scope?: HostRequestScope): readonly string[] {
    const ref = sessionId ? this.sessionRefForId(sessionId) : undefined
    return collectSessionHostRoots({
      sessionRef: ref ?? null,
      sessionCwd: ref ? this.manager.getSessionMeta(ref)?.cwd : undefined,
      requestScope: scope,
      resolveProjectPath: (projectId) => this.options.getProjectPath(projectId),
    })
  }

  private async backupBeforeWrite(path: string, sessionId?: string): Promise<HostBackupOutcome> {
    if (!this.backups) return { skipped: true }
    const result = await this.backups.create({ path, ...(sessionId ? { sessionId } : {}) })
    if (result.record) return { backupId: result.record.id }
    return {
      ...(result.skipped ? { skipped: true } : {}),
      ...(result.permanent ? { permanent: true } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
    }
  }

  /** Host 写入备份列表（G7）：仅本进程登记的备份；工具卡按会话过滤。 */
  async listHostBackups(query: AgentHostBackupListQuery = {}): Promise<AgentHostBackupRecord[]> {
    return this.backups ? this.backups.list(query) : []
  }

  /** 外部（ACP）会话的产出/审阅改动：从写类工具调用 + Host 写入备份推导。 */
  async externalSessionChanges(ref: AgentSessionRef): Promise<LocalAgentRunChange[]> {
    const snapshot = await this.getSnapshot(ref)
    if (!snapshot) return []
    const backups = this.backups ? await this.backups.list({ sessionRef: ref }) : []
    return collectExternalSessionChanges(snapshot, backups)
  }

  /** 外部会话单文件审阅 diff：首次写入前（最早备份，新建为空串） vs 当前磁盘。 */
  async externalChangeDiff(ref: AgentSessionRef, filePath: string, kind: LocalAgentRunChange['kind']): Promise<LocalAgentChangeDiffResult> {
    const cwd = this.manager.getSessionMeta(ref)?.cwd ?? this.manager.getSnapshot(ref)?.session.cwd ?? ''
    const backups = this.backups ? await this.backups.list({ sessionRef: ref }) : []
    return computeExternalChangeDiff({ cwd, filePath, kind, backups })
  }

  /** 恢复一条 Host 写入备份：与写入共用 containment / 排除规则 / 审批。 */
  async restoreHostBackup(id: string): Promise<AgentHostBackupRestoreResult> {
    if (!this.backups) return { ok: false, error: 'not-configured' }
    return restoreHostBackup(this.backups, id, {
      roots: (sessionId) => this.sessionRoots(sessionId),
      realpath,
      approve: async (input) =>
        this.approveHost({
          operation: 'fs-write',
          title: input.path,
          cwd: dirname(input.path),
          sessionRef: this.sessionRefForId(input.sessionId),
        }),
      ...(this.options.isPathWriteExcluded ? { isWriteExcluded: this.options.isPathWriteExcluded } : {}),
      copyFile: (from, to) => copyFile(from, to),
    })
  }

  /** TOCTOU best-effort：句柄读写，写前 dev/ino 比对由 HostFilesystemService 完成。 */
  private async openFileHandle(path: string, flags: 'r' | 'w'): Promise<HostFileHandle> {
    const handle = await open(path, flags)
    return {
      stat: async () => toHostFileStat(await handle.stat()),
      readAll: () => handle.readFile({ encoding: 'utf8' }),
      write: (content) => handle.writeFile(content, 'utf8'),
      close: () => handle.close(),
    }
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

export interface SessionHostRootsInput {
  sessionRef: AgentSessionRef | null
  sessionCwd?: string | null
  /** 发起 Host 请求的 ACP 连接作用域：会话未登记时只认它，不回落任意项目。 */
  requestScope?: HostRequestScope
  resolveProjectPath: (projectId: string) => string | null
}

/**
 * Host 文件/终端允许直接访问的根：会话所属项目 + 会话 cwd。
 * 会话未登记（或 Agent 传的 sessionId 查不到）时用发起请求的 ACP 连接项目 / cwd 兜底；
 * 两者都没有就返回空根（由调用方拒绝），绝不从项目列表里挑第一个当工作目录——
 * 多项目同名仓库时会直接把命令落到别的项目。
 */
export function collectSessionHostRoots(input: SessionHostRootsInput): readonly string[] {
  const roots: string[] = []
  for (const projectId of [input.sessionRef?.projectId, input.requestScope?.projectId]) {
    if (!projectId) continue
    const projectPath = input.resolveProjectPath(projectId)
    if (projectPath) {
      roots.push(projectPath)
      break
    }
  }
  const cwd = input.sessionCwd?.trim() || input.requestScope?.cwd?.trim() || ''
  if (cwd && !roots.some((root) => normalizePathForMatch(root) === normalizePathForMatch(cwd))) roots.push(cwd)
  return roots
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

// ── 权限请求危险判定（G3 / D2） ───────────────────────────────
// 危险动作不展示「始终允许」、也不写 remembered；判定只收窄权限，不改变 Agent 的权限模式。

/** 执行类工具：title 就是命令，直接复用命令策略分级。 */
const EXECUTING_PERMISSION_KINDS = new Set(['execute', 'exec', 'run', 'command', 'shell', 'bash', 'terminal', 'execute_command', 'execute-command', 'executecommand'])

/** 非执行类只看明显破坏性标题：宁可多问一次，也不要误杀普通文件读。 */
const DESTRUCTIVE_PERMISSION_TITLE = [/(^|\s)rm\s+-[a-z-]*r[a-z-]*f/i, /(^|\s)rm\s+-[a-z-]*f[a-z-]*r/i, /git\s+push\b[^\n]*--force/i, /\bgit\s+push\b[^\n]*\s-f(\s|$)/i, /(^|\s)format(\s|$)/i, /drop\s+(table|database|schema)\b/i, /remove-item\b[^\n]*-recurse/i]

function isDangerousPermission(request: AgentPermissionRequest): boolean {
  const toolKind = (request.toolKind ?? '').trim().toLowerCase()
  const title = request.title?.trim() ?? ''
  if (EXECUTING_PERMISSION_KINDS.has(toolKind)) {
    const level = classifyAgentCommand(title).level
    return level === 'dangerous' || level === 'critical'
  }
  if (toolKind === 'delete') return true
  return DESTRUCTIVE_PERMISSION_TITLE.some((pattern) => pattern.test(title))
}

// ── 文件 / 进程适配 ─────────────────────────────────────────

function toHostFileStat(info: Awaited<ReturnType<typeof lstat>>): HostFileStat {
  return { isSymbolicLink: info.isSymbolicLink(), isFile: info.isFile(), size: Number(info.size), dev: Number(info.dev), ino: Number(info.ino) }
}

/** 进程回收命令只等待退出，不收集输出；失败由调用方忽略（进程可能已退出）。 */
async function runProcessQuiet(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: 'ignore' })
    child.once('exit', () => resolve())
    child.once('error', () => resolve())
  })
}
