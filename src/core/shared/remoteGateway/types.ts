import type { RemoteScope } from '../../../../packages/remote-protocol/src'

export type { RemoteScope } from '../../../../packages/remote-protocol/src'

export interface RemoteGatewayConfig {
  enabled: boolean
  /** TCP 监听端口；默认 43128。 */
  port: number
  /** 选定的私有网段 IPv4；空表示不监听。 */
  bindAddress?: string
  /** 是否记录网关审计日志并推送给界面；关闭后不再写盘、不再推送。 */
  auditLog: boolean
  /**
   * 文件变更推送（docs/todo/27 §11 Q3）：
   * - `auto`（默认）：非 WSL 项目推送，WSL 项目不推（避免后台触碰 UNC 冷启动发行版）；
   * - `on`：一律推送；
   * - `off`：完全不推，手机端只保留手动刷新（列表/读取接口仍可用）。
   */
  filesPush?: RemoteFilesPushMode
}

export type RemoteFilesPushMode = 'auto' | 'on' | 'off'

export type RemoteGatewayIdentityMode = 'persistent' | 'ephemeral'

export type RemoteSecureStorageState = 'available' | 'unavailable' | 'ephemeral'

export interface RemoteGatewayIdentitySummary {
  hostId: string
  /** base64url(sha256(SPKI DER)) */
  spkiFingerprint: string
  certExpiresAt: number
  mode: RemoteGatewayIdentityMode
  secureStorage: RemoteSecureStorageState
  sanIps: string[]
  /** 计划轮换已公告、尚未生效的新指纹。 */
  pendingSpkiFingerprint?: string
  pendingEffectiveAt?: number
}

export type RemoteGatewayInterfaceKind = 'wifi' | 'ethernet' | 'vpn' | 'virtual' | 'other'

export interface RemoteGatewayInterfaceOption {
  name: string
  address: string
  /** 网卡类型；virtual 多为 WSL/Hyper-V/Docker 的虚拟网卡，默认在界面里折叠。 */
  kind: RemoteGatewayInterfaceKind
}

export interface RemotePairingAddress {
  ip: string
  port: number
}

export interface RemotePendingPairing {
  requestId: string
  deviceId: string
  deviceName: string
  platform: 'android' | 'ios'
  verificationCode: string
  devicePublicKeySpki: string
  hardwareBacked?: boolean
  createdAt: number
  expiresAt: number
}

export interface RemoteTrustedDevice {
  deviceId: string
  name: string
  platform: 'android' | 'ios'
  publicKeySpki: string
  scopes: RemoteScope[]
  pairedAt: number
  lastSeenAt: number
  lastIp?: string
  revokedAt?: number
  hardwareBacked?: boolean
}

export interface RemoteGatewayPairingPayloadView {
  payload: string
  nonce: string
  expiresAt: number
  addresses: RemotePairingAddress[]
}

export interface RemoteGatewayStatus {
  enabled: boolean
  running: boolean
  bindAddress?: string
  port: number
  error?: string
  identity?: RemoteGatewayIdentitySummary
  interfaces: RemoteGatewayInterfaceOption[]
  pairing?: RemoteGatewayPairingPayloadView
  pendingPairing?: RemotePendingPairing
  activeSessions: number
  deviceCount: number
  serverTime: number
}

export type RemoteGatewayLogLevel = 'info' | 'warn' | 'error'

export interface RemoteGatewayLogEntry {
  at: number
  level: RemoteGatewayLogLevel
  message: string
}

export interface RemoteGatewaySaveResult {
  config: RemoteGatewayConfig
  status: RemoteGatewayStatus
}

export interface RemoteGatewayPairingApproveInput {
  requestId: string
  scopes: RemoteScope[]
}

export type RemoteGatewayHostKeyRotationReason = 'planned' | 'compromised'

export type RemoteGatewayEvent = { kind: 'status'; status: RemoteGatewayStatus } | { kind: 'pairing-request'; pairing: RemotePendingPairing } | { kind: 'pairing-resolved'; requestId: string; approved: boolean } | { kind: 'log'; entry: RemoteGatewayLogEntry }
