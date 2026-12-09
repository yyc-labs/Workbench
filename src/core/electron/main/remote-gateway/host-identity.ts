import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import selfsigned from 'selfsigned'
import { HOST_CERT_RENEW_BEFORE_DAYS, HOST_CERT_VALIDITY_DAYS, PLANNED_ROTATION_GRACE_MS } from '../../../../../packages/remote-protocol/src'
import { isPrivateIPv4 } from './gateway-config'

export type SafeStorageLike = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  /** Linux 上可能返回 basic_text（等同明文），必须当不安全处理。 */
  getSelectedStorageBackend?: () => string
}

export type HostIdentityMode = 'persistent' | 'ephemeral'
export type HostSecureStorageState = 'available' | 'unavailable' | 'ephemeral'

export interface HostIdentity {
  hostId: string
  mode: HostIdentityMode
  secureStorage: HostSecureStorageState
  privateKeyPem: string
  publicKeySpkiPem: string
  spkiFingerprint: string
  certPem: string
  certExpiresAt: number
  sanIps: string[]
}

export interface HostPendingRotation {
  spkiFingerprint: string
  announcedAt: number
  effectiveAt: number
}

type PersistedIdentity = {
  version: 1
  hostId: string
  createdAt: number
  notBefore: number
  notAfter: number
  sanIps: string[]
  pending?: {
    announcedAt: number
    notBefore: number
    notAfter: number
    sanIps: string[]
    spkiFingerprint: string
  }
}

const IDENTITY_FILE = 'host-identity.json'
const KEY_FILE = 'host-key.bin'
const CERT_FILE = 'host-cert.pem'
const PENDING_KEY_FILE = 'host-key-pending.bin'

const DAY_MS = 24 * 60 * 60 * 1000

export function spkiFingerprintOf(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('base64url')
}

function atomicWrite(path: string, data: string | Buffer): void {
  const tempPath = `${path}.tmp-${process.pid}`
  writeFileSync(tempPath, data)
  renameSync(tempPath, path)
}

function uniquePrivateAddresses(addresses: string[]): string[] {
  const seen = new Set<string>()
  for (const address of addresses) {
    if (isPrivateIPv4(address)) seen.add(address)
  }
  return [...seen].sort()
}

export class HostIdentityManager {
  private readonly storageDir: string
  private readonly safeStorage: SafeStorageLike
  private readonly listAddresses: () => string[]
  private readonly now: () => number
  private readonly log: (level: 'info' | 'warn' | 'error', message: string) => void
  private identity: HostIdentity | null = null
  private pending: HostPendingRotation | null = null

  constructor(options: {
    storageDir: string
    safeStorage: SafeStorageLike
    listAddresses: () => string[]
    now?: () => number
    log?: (level: 'info' | 'warn' | 'error', message: string) => void
  }) {
    this.storageDir = options.storageDir
    this.safeStorage = options.safeStorage
    this.listAddresses = options.listAddresses
    this.now = options.now ?? Date.now
    this.log = options.log ?? (() => undefined)
  }

  getPendingRotation(): HostPendingRotation | null {
    return this.pending
  }

  getCurrent(): HostIdentity | null {
    return this.identity
  }

  isSecureStorageUsable(): boolean {
    try {
      if (!this.safeStorage.isEncryptionAvailable()) return false
      const backend = this.safeStorage.getSelectedStorageBackend?.()
      return backend !== 'basic_text'
    } catch {
      return false
    }
  }

  async ensure(): Promise<HostIdentity> {
    const sanIps = this.resolveSanIps()
    if (this.identity) {
      // 已加载过的身份也要重算 SAN：运行中切网卡（热点/办公网互换）后，旧证书里没有新 IP，
      // 手机侧 SPKI 能过但主机名校验会失败，表现出来就是“电脑收不到确认”。
      if (sameStringSet(this.identity.sanIps, sanIps)) return this.identity
      return this.refreshCertificate(this.identity, sanIps)
    }
    const usable = this.isSecureStorageUsable()
    if (!usable) {
      this.log('warn', 'Secure storage is unavailable; using an ephemeral host identity.')
      this.identity = await this.createIdentity({ hostId: randomUUID(), mode: 'ephemeral', secureStorage: 'unavailable' })
      return this.identity
    }

    mkdirSync(this.storageDir, { recursive: true })
    let persisted = this.readPersistedIdentity()
    let keyPem = this.readPersistedKey()

    if (!persisted || !keyPem) {
      keyPem = this.generatePrivateKeyPem()
      persisted = {
        version: 1,
        hostId: randomUUID(),
        createdAt: this.now(),
        notBefore: this.now(),
        notAfter: 0,
        sanIps,
      }
    }

    const activated = await this.activatePendingIfDue(persisted)
    if (activated) {
      persisted = this.readPersistedIdentity() ?? persisted
      keyPem = this.readPersistedKey() ?? keyPem
    }

    const publicKeyPem = createPublicKey(createPrivateKey(keyPem)).export({ type: 'spki', format: 'pem' }).toString()
    const certNeedsRenewal = !existsSync(join(this.storageDir, CERT_FILE)) || persisted.notAfter - this.now() < HOST_CERT_RENEW_BEFORE_DAYS * DAY_MS || !sameStringSet(persisted.sanIps, sanIps)

    let certPem = ''
    let notAfter = persisted.notAfter
    if (certNeedsRenewal) {
      const issued = await this.issueCertificate(keyPem, publicKeyPem, persisted.hostId, sanIps, persisted.createdAt)
      certPem = issued.certPem
      notAfter = issued.notAfter
      this.log('info', certNeedsRenewal ? 'Re-issued the host certificate (SAN/expiry refresh).' : 'Issued the host certificate.')
    } else {
      certPem = readFileSync(join(this.storageDir, CERT_FILE), 'utf8')
    }

    persisted = { ...persisted, sanIps, notBefore: persisted.notBefore || this.now(), notAfter }
    atomicWrite(join(this.storageDir, IDENTITY_FILE), JSON.stringify(persisted, null, 2))
    atomicWrite(join(this.storageDir, KEY_FILE), this.safeStorage.encryptString(keyPem))
    atomicWrite(join(this.storageDir, CERT_FILE), certPem)

    this.identity = {
      hostId: persisted.hostId,
      mode: 'persistent',
      secureStorage: 'available',
      privateKeyPem: keyPem,
      publicKeySpkiPem: publicKeyPem,
      spkiFingerprint: spkiFingerprintOf(publicKeyPem),
      certPem,
      certExpiresAt: notAfter,
      sanIps,
    }
    return this.identity
  }

  /** 地址集合变化时用同一把私钥重签证书，保持 SPKI 指纹不变（已配对设备不受影响）。 */
  private async refreshCertificate(current: HostIdentity, sanIps: string[]): Promise<HostIdentity> {
    let notBefore = this.now()
    try {
      notBefore = new X509Certificate(current.certPem).validFromDate.getTime()
    } catch {
      // 证书解析失败时退化为当前时间，至少保证新证书可用。
    }
    const issued = await this.issueCertificate(current.privateKeyPem, current.publicKeySpkiPem, current.hostId, sanIps, notBefore)
    const next: HostIdentity = { ...current, certPem: issued.certPem, certExpiresAt: issued.notAfter, sanIps }
    this.identity = next
    if (current.mode === 'persistent') {
      mkdirSync(this.storageDir, { recursive: true })
      const persisted = this.readPersistedIdentity()
      if (persisted) {
        atomicWrite(join(this.storageDir, IDENTITY_FILE), JSON.stringify({ ...persisted, sanIps, notBefore: issued.notBefore, notAfter: issued.notAfter }, null, 2))
      }
      atomicWrite(join(this.storageDir, CERT_FILE), issued.certPem)
    }
    this.log('info', 'Re-issued the host certificate for the current network addresses.')
    return next
  }

  /**
   * 计划轮换：生成新 key 作为 pending，公告新指纹；宽限期后自动切换（沿用 hostId）。
   * 泄露处置不走这里，见 regenerateCompromised。
   */
  async plannedRotation(): Promise<HostPendingRotation> {
    if (!this.isSecureStorageUsable()) throw new Error('Secure storage is unavailable.')
    const current = await this.ensure()
    mkdirSync(this.storageDir, { recursive: true })
    const keyPem = this.generatePrivateKeyPem()
    const publicKeyPem = createPublicKey(createPrivateKey(keyPem)).export({ type: 'spki', format: 'pem' }).toString()
    const issued = await this.issueCertificate(keyPem, publicKeyPem, current.hostId, this.resolveSanIps(), this.now())
    atomicWrite(join(this.storageDir, PENDING_KEY_FILE), this.safeStorage.encryptString(keyPem))
    atomicWrite(join(this.storageDir, 'host-cert-pending.pem'), issued.certPem)

    const persisted = this.readPersistedIdentity()
    if (!persisted) throw new Error('Host identity file is missing.')
    const pending = {
      announcedAt: this.now(),
      notBefore: issued.notBefore,
      notAfter: issued.notAfter,
      sanIps: current.sanIps,
      spkiFingerprint: spkiFingerprintOf(publicKeyPem),
    }
    atomicWrite(join(this.storageDir, IDENTITY_FILE), JSON.stringify({ ...persisted, pending } satisfies PersistedIdentity, null, 2))
    this.pending = {
      spkiFingerprint: pending.spkiFingerprint,
      announcedAt: pending.announcedAt,
      effectiveAt: pending.announcedAt + PLANNED_ROTATION_GRACE_MS,
    }
    return this.pending
  }

  /** 泄露处置：立即废弃旧身份与新 hostId；调用方负责清空已配对设备并断开连接。 */
  async regenerateCompromised(): Promise<HostIdentity> {
    this.identity = null
    this.pending = null
    for (const file of [KEY_FILE, CERT_FILE, IDENTITY_FILE, PENDING_KEY_FILE, 'host-cert-pending.pem']) {
      rmSync(join(this.storageDir, file), { force: true })
    }
    return this.ensure()
  }

  private readPersistedIdentity(): PersistedIdentity | null {
    try {
      const raw = JSON.parse(readFileSync(join(this.storageDir, IDENTITY_FILE), 'utf8')) as PersistedIdentity
      if (!raw || typeof raw.hostId !== 'string') return null
      return raw
    } catch {
      return null
    }
  }

  private readPersistedKey(): string | null {
    try {
      return this.safeStorage.decryptString(readFileSync(join(this.storageDir, KEY_FILE)))
    } catch {
      return null
    }
  }

  private async readPendingKey(): Promise<string | null> {
    try {
      return this.safeStorage.decryptString(readFileSync(join(this.storageDir, PENDING_KEY_FILE)))
    } catch {
      return null
    }
  }

  private async activatePendingIfDue(persisted: PersistedIdentity): Promise<boolean> {
    const pending = persisted.pending
    if (!pending) return false
    this.pending = {
      spkiFingerprint: pending.spkiFingerprint,
      announcedAt: pending.announcedAt,
      effectiveAt: pending.announcedAt + PLANNED_ROTATION_GRACE_MS,
    }
    if (this.now() < this.pending.effectiveAt) return false
    const keyPem = await this.readPendingKey()
    if (!keyPem) {
      this.log('warn', 'Pending host key is unreadable; keeping the current identity.')
      return false
    }
    atomicWrite(join(this.storageDir, KEY_FILE), this.safeStorage.encryptString(keyPem))
    const pendingCertPath = join(this.storageDir, 'host-cert-pending.pem')
    if (existsSync(pendingCertPath)) {
      atomicWrite(join(this.storageDir, CERT_FILE), readFileSync(pendingCertPath))
      rmSync(pendingCertPath, { force: true })
    }
    rmSync(join(this.storageDir, PENDING_KEY_FILE), { force: true })
    const next: PersistedIdentity = {
      ...persisted,
      pending: undefined,
      notBefore: pending.notBefore,
      notAfter: pending.notAfter,
      sanIps: pending.sanIps,
    }
    atomicWrite(join(this.storageDir, IDENTITY_FILE), JSON.stringify(next, null, 2))
    this.pending = null
    this.log('info', 'Activated the announced host key rotation.')
    return true
  }

  private resolveSanIps(): string[] {
    const addresses = uniquePrivateAddresses(this.listAddresses())
    return addresses.length > 0 ? addresses : ['127.0.0.1']
  }

  private generatePrivateKeyPem(): string {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }

  private async createIdentity(input: { hostId: string; mode: HostIdentityMode; secureStorage: HostSecureStorageState }): Promise<HostIdentity> {
    const privateKeyPem = this.generatePrivateKeyPem()
    const publicKeyPem = createPublicKey(createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString()
    const issued = await this.issueCertificate(privateKeyPem, publicKeyPem, input.hostId, this.resolveSanIps(), this.now())
    return {
      hostId: input.hostId,
      mode: input.mode,
      secureStorage: input.secureStorage,
      privateKeyPem,
      publicKeySpkiPem: publicKeyPem,
      spkiFingerprint: spkiFingerprintOf(publicKeyPem),
      certPem: issued.certPem,
      certExpiresAt: issued.notAfter,
      sanIps: this.resolveSanIps(),
    }
  }

  private async issueCertificate(privateKeyPem: string, publicKeyPem: string, hostId: string, sanIps: string[], notBefore: number): Promise<{ certPem: string; notBefore: number; notAfter: number }> {
    const start = new Date(notBefore)
    const end = new Date(this.now() + HOST_CERT_VALIDITY_DAYS * DAY_MS)
    const issued = await selfsigned.generate([{ name: 'commonName', value: `Workbench ${hostId}` }], {
      keyPair: { privateKey: privateKeyPem, publicKey: publicKeyPem },
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notBeforeDate: start,
      notAfterDate: end,
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true },
        { name: 'extKeyUsage', serverAuth: true },
        {
          name: 'subjectAltName',
          altNames: [{ type: 2, value: 'localhost' }, ...sanIps.map((ip) => ({ type: 7 as const, ip }))],
        },
      ],
    })
    const cert = new X509Certificate(issued.cert)
    return { certPem: issued.cert, notBefore: cert.validFromDate.getTime(), notAfter: cert.validToDate.getTime() }
  }
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((item) => set.has(item))
}
