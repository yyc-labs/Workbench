import os from 'node:os'
import { join } from 'node:path'
import type { ApprovalEvent } from '../../../shared/approval/types'
import { listLanHosts } from '../../../shared/lanHosts'
import type { LocalAgentRunEvent } from '../../../shared/localAgent/types'
import type { RemoteGatewayConfig, RemoteGatewayEvent, RemoteGatewayHostKeyRotationReason, RemoteGatewayLogEntry, RemoteGatewayPairingApproveInput, RemoteGatewayPairingPayloadView, RemoteGatewaySaveResult, RemoteGatewayStatus, RemoteTrustedDevice } from '../../../shared/remoteGateway/types'
import type { AppConfig } from '../../../shared/types'
import type { ApprovalService } from '../approval/approval-service'
import type { LocalAgentService } from '../local-agent/agent-service'
import { RemoteConnectionManager } from './gateway/connection-manager'
import { LanGatewayServer } from './gateway/lan-server'
import { isPrivateIPv4, normalizeRemoteGatewayConfig } from './gateway-config'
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
  private running = false
  private error: string | undefined
  private actualPort = 0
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
    const next = normalizeRemoteGatewayConfig(input)
    const wasRunning = this.running
    await this.options.updateConfig({ remoteGateway: next })
    if (next.enabled && next.bindAddress) {
      // 监听地址或端口变化必须重建监听面，不能沿用旧 socket。
      if (wasRunning) await this.doStop(false)
      await this.start(false)
      if (!this.running) await this.options.updateConfig({ remoteGateway: { ...next, enabled: false } })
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

  /** 桌面删除会话/运行后调用；手机本地清理只认这两条事件（§8.2）。传入 runId 表示只删了该轮，会话仍在。 */
  notifyThreadDeleted(projectId: string, threadId: string, runId?: string): void {
    if (!this.running || !this.connections) return
    if (runId) {
      this.connections.broadcast('run.deleted', { projectId, threadId, runId }, 'agent:read')
      return
    }
    this.connections.broadcast('thread.deleted', { projectId, threadId }, 'agent:read')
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
        onPending: (pending) => this.options.emitRendererEvent({ kind: 'pairing-request', pairing: pending }),
        onResolved: (requestId, approved) => {
          this.options.emitRendererEvent({ kind: 'pairing-resolved', requestId, approved })
        },
        log: (level, message) => this.log(level, message),
      })
      pairing.setAddresses(this.pairingAddresses(config.port))
      this.pairing = pairing

      const router = new RemoteCommandRouter(
        {
          approvals: this.options.approvals,
          localAgent: this.options.localAgent,
          loadConfig: this.options.loadConfig,
          hostId: identity.hostId,
          appVersion: this.options.appVersion,
          journal: this.journal,
          bridge: this.bridge,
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
          onClose: (connection, reason) => connections.handleClose(connection, reason),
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

  private pairingAddresses(port: number) {
    const addresses = this.privateAddresses()
    const list = addresses.length > 0 ? addresses : ['127.0.0.1']
    return list.map((ip) => ({ ip, port: this.actualPort || port }))
  }

  private privateAddresses(): string[] {
    return listLanHosts(() => os.networkInterfaces())
      .map((hostItem) => hostItem.host)
      .filter((address) => isPrivateIPv4(address))
  }

  private listInterfaces() {
    const seen = new Set<string>()
    const list: Array<{ name: string; address: string }> = []
    for (const hostItem of listLanHosts(() => os.networkInterfaces())) {
      if (!isPrivateIPv4(hostItem.host) || seen.has(hostItem.host)) continue
      seen.add(hostItem.host)
      list.push({ name: hostItem.interfaceName, address: hostItem.host })
    }
    return list
  }

  private log(level: LogLevel, message: string): void {
    this.audit.write(level, message)
  }
}

export type RemoteGatewayPairingView = RemoteGatewayPairingPayloadView
