import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeRemoteScopes } from '../../../../../../packages/remote-protocol/src'
import type { RemoteTrustedDevice } from '../../../../shared/remoteGateway/types'

function atomicWrite(path: string, data: string): void {
  const tempPath = `${path}.tmp-${process.pid}`
  writeFileSync(tempPath, data)
  renameSync(tempPath, path)
}

export class DeviceRegistry {
  private readonly filePath: string
  private devices: RemoteTrustedDevice[] = []

  constructor(storageDir: string) {
    mkdirSync(storageDir, { recursive: true })
    this.filePath = join(storageDir, 'devices.json')
    this.load()
  }

  list(): RemoteTrustedDevice[] {
    return this.devices.map((device) => ({ ...device, scopes: [...device.scopes] }))
  }

  find(deviceId: string): RemoteTrustedDevice | null {
    return this.devices.find((device) => device.deviceId === deviceId) ?? null
  }

  add(device: RemoteTrustedDevice): RemoteTrustedDevice {
    const normalized: RemoteTrustedDevice = { ...device, scopes: normalizeRemoteScopes(device.scopes) }
    const existing = this.devices.findIndex((item) => item.deviceId === device.deviceId)
    if (existing >= 0) this.devices[existing] = normalized
    else this.devices.push(normalized)
    this.persist()
    return normalized
  }

  touch(deviceId: string, ip: string | undefined, at: number): void {
    const device = this.devices.find((item) => item.deviceId === deviceId)
    if (!device) return
    device.lastSeenAt = at
    if (ip) device.lastIp = ip
    this.persist()
  }

  revoke(deviceId: string, at: number): boolean {
    const device = this.devices.find((item) => item.deviceId === deviceId)
    if (!device) return false
    device.revokedAt = at
    this.persist()
    return true
  }

  /** hostId 身份废弃（泄露处置）后旧设备全部失效，但记录保留供审计。 */
  revokeAll(at: number): void {
    for (const device of this.devices) device.revokedAt = device.revokedAt ?? at
    this.persist()
  }

  activeDevices(): RemoteTrustedDevice[] {
    return this.devices.filter((device) => !device.revokedAt)
  }

  private load(): void {
    if (!existsSync(this.filePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as { devices?: unknown }
      if (!Array.isArray(raw.devices)) return
      this.devices = raw.devices.filter((item): item is RemoteTrustedDevice => Boolean(item) && typeof item === 'object' && typeof (item as RemoteTrustedDevice).deviceId === 'string').map((device) => ({ ...device, scopes: normalizeRemoteScopes(device.scopes) }))
    } catch {
      this.devices = []
    }
  }

  private persist(): void {
    atomicWrite(this.filePath, JSON.stringify({ version: 1, devices: this.devices }, null, 2))
  }
}
