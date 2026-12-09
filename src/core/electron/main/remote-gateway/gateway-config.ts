import { DEFAULT_PORT } from '../../../../../packages/remote-protocol/src'
import type { RemoteGatewayConfig } from '../../../shared/remoteGateway/types'

export function defaultRemoteGatewayConfig(): RemoteGatewayConfig {
  return {
    enabled: false,
    port: DEFAULT_PORT,
    bindAddress: undefined,
    auditLog: true,
  }
}

function normalizePort(value: unknown): number {
  const port = typeof value === 'number' ? Math.floor(value) : Number(value)
  if (!Number.isFinite(port) || port < 1 || port > 65535) return DEFAULT_PORT
  return port
}

function normalizeBindAddress(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function normalizeRemoteGatewayConfig(input: unknown): RemoteGatewayConfig {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Partial<RemoteGatewayConfig>) : {}
  return {
    enabled: raw.enabled === true,
    port: normalizePort(raw.port),
    bindAddress: normalizeBindAddress(raw.bindAddress),
    auditLog: raw.auditLog !== false,
  }
}

export function isPrivateIPv4(address: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)
  if (!match) return false
  const octets = match.slice(1).map((part) => Number(part))
  if (octets.some((octet) => octet > 255)) return false
  const [a, b] = octets
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}
