import os from 'node:os'
import { join } from 'node:path'
import { REMOTE_CLOSE_CODES } from '../../../../../packages/remote-protocol/src'
import type { ApprovalEvent } from '../../../shared/approval/types'
import type { CliTranscriptMessage, CliTranscriptSession } from '../../../shared/cliTranscript'
import { listLanHosts } from '../../../shared/lanHosts'
import type { LocalAgentRunEvent } from '../../../shared/localAgent/types'
import type {
  RemoteGatewayConfig,
  RemoteGatewayEvent,
  RemoteGatewayHostKeyRotationReason,
  RemoteGatewayInterfaceOption,
  RemoteGatewayLogEntry,
  RemoteGatewayPairingApproveInput,
  RemoteGatewayPairingPayloadView,
  RemoteGatewaySaveResult,
  RemoteGatewayStatus,
  RemotePairingAddress,
  RemoteTrustedDevice,
} from '../../../shared/remoteGateway/types'
import type { RunTaskConfigReadResult, RunTaskProgressEvent } from '../../../shared/runTasks'
import type { AppConfig, GitRepositorySnapshot, ProjectFileExternalChangeEvent, ProjectTreeChangedEvent } from '../../../shared/types'
import type { ApprovalService } from '../approval/approval-service'
import type { LocalAgentService } from '../local-agent/agent-service'
import { CliSessionSubscriptionService } from './cli/cli-session-subscription-service'
import { type FileSubscriptionService, FileSubscriptionService as FileSubscriptionServiceImpl, type FileWatchPort } from './files/file-subscription-service'
import { RemoteConnectionManager } from './gateway/connection-manager'
import { LanGatewayServer } from './gateway/lan-server'
import { isLoopbackIPv4, isPrivateIPv4, normalizeRemoteGatewayConfig } from './gateway-config'
import { type HostIdentity, HostIdentityManager, type SafeStorageLike } from './host-identity'
import { GatewayEventBridge } from './protocol/event-bridge'
import { CommandJournal } from './router/command-journal'
import { RemoteCommandRouter } from './router/remote-command-router'
import { PairingManager } from './security/pairing-manager'
import { SessionManager } from './security/session-manager'
import { GatewayAuditLog } from './storage/audit-log'
import { DeviceRegistry } from './storage/devices'

type LogLevel = 'info' | 'warn' | 'error'

export type RemoteGatewayServiceOptions = {
  userDataPath: string
  loadConfig: () => AppConfig
  updateConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>
  approvals: ApprovalService
  localAgent: LocalAgentService
  safeStorage: SafeStorageLike
  appVersion: string
  /** 文件浏览订阅需要反向驱动桌面 watcher；由装配层（main/index.ts）注入。 */
  watchPort: FileWatchPort
  /** Git 只读快照：只传读方法，远程层拿不到任何写入口。 */
  git: {
    readGitRepositorySnapshot: (repoRoot: string, traceActionId?: string, options?: { lightweight?: boolean; changedFilesLimit?: number }) => Promise<GitRepositorySnapshot>
  }
  /** 运行任务只读视图（状态 + 日志尾部）；启停方法刻意不注入。 */
  runTasks: {
    getConfig: (projectPath: string) => RunTaskConfigReadResult
    getState: (projectId: string) => RunTaskProgressEvent | null
    getTaskOutput: (projectId: string, taskId: string) => string
  }
  /** CLI Agent transcript 只读视图；不注入任何写方法。 */
  cliTranscript: {
    listSessions: (projectId?: string) => CliTranscriptSession[]
    getSessionHistory: (sessionId: string, before?: number, limit?: number) => CliTranscriptMessage[]
    findFileBySessionId: (sessionId: string) => string | null
    getSessionMessageCount: (sessionId: string) => number
  }
  emitRendererEvent: (event: RemoteGatewayEvent) => void
  now?: () => number
}

export class RemoteGatewayService {
  private readonly options: RemoteGatewayServiceOptions
  private readonly now: () => number
  private readonly storageDir: string
  private readonly identityManager: HostIdentityManager
  private readonly registry: DeviceRegistry
  private readonly journal: CommandJournal
  private readonly audit: GatewayAuditLog

  private identity: HostIdentity | null = null
  private server: LanGatewayServer | null = null
  private connections: RemoteConnectionManager | null = null
  private pairing: PairingManager | null = null
  private bridge: GatewayEventBridge | null = null
  private router: RemoteCommandRouter | null = null
  private readonly files: FileSubscriptionService
  private cliSubscriptions: CliSessionSubscriptionService | null = null
  private running = false
  private error: string | undefined
  private actualPort = 0
  private statusPush: NodeJS.Timeout | null = null
  private operation: Promise<unknown> = Promise.resolve()

  constructor(options: RemoteGatewayServiceOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.storageDir = join(options.userDataPath, 'remote-gateway')
    this.identityManager = new HostIdentityManager({
      storageDir: this.storageDir,
      safeStorage: options.safeStorage,
      listAddresses: () => this.privateAddresses(),
      now: this.now,
      log: (level, message) => this.log(level, message),
    })
    this.registry = new DeviceRegistry(this.storageDir)
    this.journal = new CommandJournal(this.storageDir, { now: this.now })
    this.audit = new GatewayAuditLog(this.storageDir)
    this.files = new FileSubscriptionServiceImpl({
      loadConfig: options.loadConfig,
      getConnections: () => this.connections,
      watchPort: options.watchPort,
      now: this.now,
      log: (level, message) => this.log(level, message),
    })
  }

  getConfig(): RemoteGatewayConfig {
    return normalizeRemoteGatewayConfig(this.options.loadConfig().remoteGateway)
  }

  start(persist = true): Promise<RemoteGatewayStatus> {
    this.operation = this.operation.then(() => this.doStart(persist)).catch(() => undefined)
    return this.operation.then(() => this.getStatus())
  }

  stop(persist = true): Promise<RemoteGatewayStatus> {
    this.operation = this.operation.then(() => this.doStop(persist)).catch(() => undefined)
    return this.operation.then(() => this.getStatus())
  }

  async saveConfig(input: unknown): Promise<RemoteGatewaySaveResult> {
    const previous = this.getConfig()
    const next = normalizeRemoteGatewayConfig(input)
    const wasRunning = this.running
    await this.options.updateConfig({ remoteGateway: next })
    const listenerChanged = previous.enabled !== next.enabled || previous.port !== next.port || previous.bindAddress !== next.bindAddress
    if (next.enabled && next.bindAddress) {
      // 只有监听面变化才需要重建；只切日志开关不能把在线设备踢下线。
      if (listenerChanged) {
        if (wasRunning) await this.doStop(false)
        await this.start(false)
        if (!this.running) await this.options.updateConfig({ remoteGateway: { ...next, enabled: false } })
      } else {
        this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
      }
    } else if (this.running) {
      await this.stop(false)
    } else {
      this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
    }
    return { config: next, status: await this.getStatus() }
  }

  async getStatus(): Promise<RemoteGatewayStatus> {
    const config = this.getConfig()
    const pairingPayload = this.running && this.pairing ? this.pairing.createPairingPayload() : null
    return {
      enabled: config.enabled,
      running: this.running,
      bindAddress: config.bindAddress,
      port: this.actualPort || config.port,
      error: this.error,
      identity: this.identity ? this.identitySummary(this.identity) : undefined,
      interfaces: this.listInterfaces(),
      pairing: pairingPayload ? this.pairingView(pairingPayload, config) : undefined,
      pendingPairing: this.pairing?.getPending() ?? undefined,
      activeSessions: this.connections?.authenticatedCount ?? 0,
      deviceCount: this.registry.activeDevices().length,
      serverTime: this.now(),
    }
  }

  async getPairingPayload(refresh = false): Promise<RemoteGatewayPairingView | null> {
    if (!this.running || !this.pairing) return null
    const payload = this.pairing.createPairingPayload({ refresh })
    return payload ? this.pairingView(payload, this.getConfig()) : null
  }

  async approvePairing(input: RemoteGatewayPairingApproveInput): Promise<boolean> {
    const pairing = this.pairing
    const connections = this.connections
    if (!pairing || !connections) return false
    const approved = pairing.approve(input.requestId, input.scopes)
    if (!approved) return false
    connections.sendTo(approved.connection, 'pairing.approved', { device: approved.device, scopes: approved.scopes }, null)
    connections.sendTo(
      approved.connection,
      'connection.ready',
      {
        streamId: this.bridge?.streamId ?? '',
        serverTime: this.now(),
        deviceId: approved.device.deviceId,
      },
      null,
    )
    this.log('info', `Pairing approved for ${approved.device.name}.`)
    this.options.emitRendererEvent({ kind: 'pairing-resolved', requestId: input.requestId, approved: true })
    this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
    return true
  }

  async rejectPairing(requestId: string): Promise<boolean> {
    if (!this.pairing) return false
    const rejected = this.pairing.reject(requestId, 'rejected on desktop')
    if (rejected) this.options.emitRendererEvent({ kind: 'pairing-resolved', requestId, approved: false })
    return rejected
  }

  listDevices(): RemoteTrustedDevice[] {
    return this.registry.list()
  }

  async revokeDevice(deviceId: string): Promise<boolean> {
    if (!this.registry.revoke(deviceId, this.now())) return false
    this.server?.dropDeviceConnections(deviceId)
    this.log('warn', `Device revoked: ${deviceId}.`)
    this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
    return true
  }

  async regenerateHostKey(reason: RemoteGatewayHostKeyRotationReason): Promise<RemoteGatewayStatus> {
    if (reason === 'planned') {
      const pending = await this.identityManager.plannedRotation()
      this.connections?.broadcast(
        'hostKey.announced',
        {
          hostId: this.identity?.hostId ?? '',
          spki: pending.spkiFingerprint,
          effectiveAt: pending.effectiveAt,
        },
        null,
      )
      this.log('info', 'Announced a planned host key rotation.')
    } else {
      const shouldRestart = this.running || this.getConfig().enabled
      // 泄露处置下旧身份作废：先用专门关闭码告诉在线设备「需要重新扫码」，否则它们只会无意义地退避重连。
      this.server?.closeAll('host key changed', REMOTE_CLOSE_CODES.hostKeyChanged)
      await this.doStop(false)
      this.registry.revokeAll(this.now())
      this.identity = null
      if (shouldRestart) await this.doStart(this.getConfig().enabled)
      this.log('warn', 'Host identity was regenerated after a suspected key compromise.')
    }
    return this.getStatus()
  }

  getRecentLogs(): RemoteGatewayLogEntry[] {
    return this.audit.recent()
  }

  /**
   * 电脑窗口里「待发送」的排队条数变了：只推变化的那几个会话。
   * 手机只读展示，没有任何撤回/插话入口，也拿不到正文。
   */
  notifyPendingSendQueue(deltas: ReadonlyArray<{ projectId: string; threadId: string; count: number }>): void {
    if (!this.running || !this.connections || deltas.length === 0) return
    for (const delta of deltas) this.connections.broadcast('agent.pending-send', delta, 'agent:read')
  }

  /** 桌面删除会话/运行后调用；手机本地清理只认这两条事件（§8.2）。传入 runId 表示只删了该轮，会话仍在。 */
  notifyThreadDeleted(projectId: string, threadId: string, runId?: string): void {
    if (!this.running || !this.connections) return
    if (runId) {
      this.connections.broadcast('run.deleted', { projectId, threadId, runId }, 'agent:read')
      return
    }
    this.connections.broadcast('thread.deleted', { projectId, threadId }, 'agent:read')
  }

  /** 文件树结构脏（来自 ProjectTreeWatcher）：按订阅命中裁剪后在网关侧合并下发。 */
  handleProjectTreeChanged(event: ProjectTreeChangedEvent): void {
    if (!this.running) return
    this.files.onProjectTreeChanged(event)
  }

  /** 订阅中的文件内容变更：仅推给订阅了该文件的设备，带 rev 供客户端幂等替换。 */
  handleProjectFileExternalChange(event: ProjectFileExternalChangeEvent): void {
    if (!this.running) return
    void this.files.onProjectFileExternalChange(event).catch((error) => this.log('warn', `files.changed fan-out failed: ${String(error)}`))
  }

  handleApprovalEvent(event: ApprovalEvent): void {
    if (!this.running || !this.connections) return
    if (event.kind === 'requested') {
      this.connections.broadcast('approval.requested', { request: event.request }, 'approval:read')
      return
    }
    this.connections.broadcast('approval.resolved', { id: event.id, approved: event.approved, remember: event.remember }, 'approval:read')
  }

  handleAgentEvent(event: LocalAgentRunEvent): void {
    if (!this.running || !this.connections) return
    switch (event.kind) {
      case 'status':
        this.connections.broadcast('agent.status', event, 'agent:read')
        return
      case 'retry':
        this.connections.broadcast('agent.retry', event, 'agent:read')
        return
      case 'thread-renamed':
        this.connections.broadcast('agent.thread-renamed', event, 'agent:read')
        return
      case 'approval-resolved':
        this.connections.broadcast('agent.approval-resolved', event, 'agent:read')
        return
      case 'message':
        this.connections.broadcast('agent.message', event, 'transcript:read')
        return
      case 'message-delta':
        this.connections.broadcast('agent.message-delta', event, 'transcript:read')
        return
      case 'compress-progress':
        this.connections.broadcast('agent.compress-progress', event, 'transcript:read')
        return
      default:
        return
    }
  }

  /**
   * CLI transcript 消费到新落盘消息时由装配层调用：按会话精确投递给订阅者。
   * 不走 broadcast，避免每台设备都收到所有会话的增量；权限仍由 transcript:read 统一把关。
   */
  handleCliMessages(sessionId: string, messages: CliTranscriptMessage[]): void {
    if (!this.running || !this.cliSubscriptions) return
    this.cliSubscriptions.fanout(sessionId, messages)
  }

  async shutdown(): Promise<void> {
    await this.doStop(false)
  }

  private async doStart(persist: boolean): Promise<void> {
    if (this.running) return
    const config = this.getConfig()
    if (!config.bindAddress) {
      this.error = 'Select a private network interface before starting.'
      this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
      return
    }
    if (!isPrivateIPv4(config.bindAddress) && !isLoopbackIPv4(config.bindAddress)) {
      this.error = `Refusing to listen on ${config.bindAddress}: only private IPv4 (10/8, 172.16/12, 192.168/16) or loopback is allowed.`
      this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
      return
    }
    this.error = undefined
    try {
      const identity = await this.identityManager.ensure()
      this.identity = identity
      this.bridge = new GatewayEventBridge()
      const sessions = new SessionManager({ now: this.now })
      const pairing = new PairingManager({
        hostId: identity.hostId,
        spkiFingerprint: identity.spkiFingerprint,
        registry: this.registry,
        sessions,
        now: this.now,
        onPending: (pending) => {
          this.options.emitRendererEvent({ kind: 'pairing-request', pairing: pending })
          this.publishStatus()
        },
        onResolved: (requestId, approved) => {
          this.options.emitRendererEvent({ kind: 'pairing-resolved', requestId, approved })
          this.publishStatus()
        },
        log: (level, message) => this.log(level, message),
      })
      pairing.setAddresses(this.pairingAddresses(config.port))
      this.pairing = pairing

      const cliSubscriptions = new CliSessionSubscriptionService({
        getConnections: () => this.connections,
        sessionExists: (sessionId) => Boolean(this.options.cliTranscript.findFileBySessionId(sessionId)),
        messageCountOf: (sessionId) => this.options.cliTranscript.getSessionMessageCount(sessionId),
        log: (level, message) => this.log(level, message),
      })
      this.cliSubscriptions = cliSubscriptions

      const router = new RemoteCommandRouter(
        {
          approvals: this.options.approvals,
          localAgent: this.options.localAgent,
          loadConfig: this.options.loadConfig,
          hostId: identity.hostId,
          appVersion: this.options.appVersion,
          journal: this.journal,
          bridge: this.bridge,
          files: this.files,
          cliSubscriptions,
          git: this.options.git,
          runTasks: this.options.runTasks,
          cliTranscript: this.options.cliTranscript,
          now: this.now,
          log: (level, message) => this.log(level, message),
        },
        () => this.connections?.authenticatedCount ?? 0,
      )
      this.router = router

      const connections = new RemoteConnectionManager({
        hostId: identity.hostId,
        getIdentity: () => identity,
        registry: this.registry,
        sessions,
        pairing,
        router,
        bridge: this.bridge,
        log: (level, message) => this.log(level, message),
        onSessionChange: () => this.publishStatus(),
        onConnectionClosed: (connection) => {
          this.files.release(connection.id)
          this.cliSubscriptions?.release(connection.id)
        },
        now: this.now,
      })
      this.connections = connections
      connections.start()

      const server = new LanGatewayServer({
        onConnection: (connection) => connections.register(connection),
        hooks: {
          onFrame: (connection, envelope) => {
            if (envelope.type === 'request') connections.handleFrame(connection, envelope)
          },
          onClose: (connection, reason, code) => connections.handleClose(connection, reason, code),
        },
        log: (level, message) => this.log(level, message),
        now: this.now,
      })
      this.server = server
      const port = await server.start({
        certPem: identity.certPem,
        keyPem: identity.privateKeyPem,
        bindAddress: config.bindAddress,
        port: config.port,
      })
      this.actualPort = port
      this.running = true
      if (persist) await this.options.updateConfig({ remoteGateway: { ...config, enabled: true } })
      this.log('info', `Remote gateway started on ${config.bindAddress}:${port} (${identity.mode}).`)
      this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      this.log('error', `Failed to start the remote gateway: ${this.error}`)
      await this.teardown()
      this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
    }
  }

  private async doStop(persist: boolean): Promise<void> {
    if (!this.running && !this.server) return
    await this.teardown()
    if (persist) {
      const config = this.getConfig()
      await this.options.updateConfig({ remoteGateway: { ...config, enabled: false } })
    }
    this.log('info', 'Remote gateway stopped.')
    this.options.emitRendererEvent({ kind: 'status', status: await this.getStatus() })
  }

  private async teardown(): Promise<void> {
    if (this.statusPush) {
      clearTimeout(this.statusPush)
      this.statusPush = null
    }
    // 先退订：释放 watcher 的 remote 引用并清掉待发合并窗口，避免停机后仍有定时器跑。
    this.files.releaseAll()
    this.cliSubscriptions?.releaseAll()
    this.cliSubscriptions = null
    this.connections?.stop()
    await this.server?.stop()
    this.connections = null
    this.server = null
    this.pairing = null
    this.router = null
    this.bridge = null
    this.running = false
    this.actualPort = 0
  }

  private identitySummary(identity: HostIdentity) {
    const pending = this.identityManager.getPendingRotation()
    return {
      hostId: identity.hostId,
      spkiFingerprint: identity.spkiFingerprint,
      certExpiresAt: identity.certExpiresAt,
      mode: identity.mode,
      secureStorage: identity.secureStorage,
      sanIps: identity.sanIps,
      ...(pending ? { pendingSpkiFingerprint: pending.spkiFingerprint, pendingEffectiveAt: pending.effectiveAt } : {}),
    }
  }

  private pairingView(payload: { payload: string; nonce: string; expiresAt: number }, config: RemoteGatewayConfig): RemoteGatewayPairingPayloadView {
    return {
      payload: payload.payload,
      nonce: payload.nonce,
      expiresAt: payload.expiresAt,
      addresses: this.pairingAddresses(config.port),
    }
  }

  private pairingAddresses(port: number): RemotePairingAddress[] {
    // 二维码只公布用户选中的那张网卡：多网卡（尤其 WSL/Hyper-V/Docker 的 172.x 虚拟网卡）时
    // 全量公布会让手机先撞一堆不可达地址，甚至永远连不到正在监听的那张。
    const bindAddress = this.getConfig().bindAddress
    if (bindAddress) return [{ ip: bindAddress, port: this.actualPort || port }]
    const list = this.privateAddresses()
    const fallback = list.length > 0 ? list : ['127.0.0.1']
    return fallback.map((ip) => ({ ip, port: this.actualPort || port }))
  }

  private privateAddresses(): string[] {
    return listLanHosts(() => os.networkInterfaces())
      .map((hostItem) => hostItem.host)
      .filter((address) => isPrivateIPv4(address))
  }

  private listInterfaces(): RemoteGatewayInterfaceOption[] {
    const seen = new Set<string>()
    const list: RemoteGatewayInterfaceOption[] = []
    for (const hostItem of listLanHosts(() => os.networkInterfaces())) {
      if (!isPrivateIPv4(hostItem.host) || seen.has(hostItem.host)) continue
      seen.add(hostItem.host)
      list.push({ name: hostItem.interfaceName, address: hostItem.host, kind: hostItem.kind })
    }
    return list
  }

  private log(level: LogLevel, message: string): void {
    // 日志开关关闭时不写盘、不推送；状态推送由 onSessionChange 等显式回调驱动，不依赖日志。
    if (!this.getConfig().auditLog) return
    this.options.emitRendererEvent({ kind: 'log', entry: this.audit.write(level, message) })
  }

  /** 合并短时间内的多次状态变化，只推一次最新状态。 */
  private publishStatus(): void {
    if (this.statusPush) return
    this.statusPush = setTimeout(() => {
      this.statusPush = null
      void this.getStatus()
        .then((status) => this.options.emitRendererEvent({ kind: 'status', status }))
        .catch(() => undefined)
    }, 150)
  }
}

export type RemoteGatewayPairingView = RemoteGatewayPairingPayloadView
