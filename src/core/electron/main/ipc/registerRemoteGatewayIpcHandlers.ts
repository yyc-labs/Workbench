import { ipcMain } from 'electron'
import { normalizeRemoteScopes } from '../../../../../packages/remote-protocol/src/scopes'
import type { RemoteGatewayConfig, RemoteGatewayHostKeyRotationReason, RemoteGatewayPairingApproveInput } from '../../../shared/remoteGateway/types'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

function normalizePairingApproveInput(value: unknown): RemoteGatewayPairingApproveInput {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as { requestId?: unknown; scopes?: unknown }) : {}
  return {
    requestId: typeof raw.requestId === 'string' ? raw.requestId : '',
    scopes: normalizeRemoteScopes(raw.scopes),
  }
}

function normalizeDeviceId(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function normalizeRotationReason(value: unknown): RemoteGatewayHostKeyRotationReason {
  return value === 'compromised' ? 'compromised' : 'planned'
}

export function registerRemoteGatewayIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  const service = deps.remoteGatewayService

  ipcMain.handle(IPC.REMOTE_GATEWAY_GET_STATUS, () => service.getStatus())

  ipcMain.handle(IPC.REMOTE_GATEWAY_GET_CONFIG, () => service.getConfig())

  ipcMain.handle(IPC.REMOTE_GATEWAY_SAVE_CONFIG, (_event, config: unknown) => service.saveConfig(config as Partial<RemoteGatewayConfig>))

  ipcMain.handle(IPC.REMOTE_GATEWAY_START, () => service.start(true))

  ipcMain.handle(IPC.REMOTE_GATEWAY_STOP, () => service.stop(true))

  ipcMain.handle(IPC.REMOTE_GATEWAY_GET_PAIRING, (_event, refresh: unknown) => service.getPairingPayload(refresh === true))

  ipcMain.handle(IPC.REMOTE_GATEWAY_APPROVE_PAIRING, (_event, input: unknown) => service.approvePairing(normalizePairingApproveInput(input)))

  ipcMain.handle(IPC.REMOTE_GATEWAY_REJECT_PAIRING, (_event, requestId: unknown) => service.rejectPairing(typeof requestId === 'string' ? requestId : ''))

  ipcMain.handle(IPC.REMOTE_GATEWAY_LIST_DEVICES, () => service.listDevices())

  ipcMain.handle(IPC.REMOTE_GATEWAY_REVOKE_DEVICE, (_event, deviceId: unknown) => service.revokeDevice(normalizeDeviceId(deviceId)))

  ipcMain.handle(IPC.REMOTE_GATEWAY_REGENERATE_HOST_KEY, (_event, reason: unknown) => service.regenerateHostKey(normalizeRotationReason(reason)))

  ipcMain.handle(IPC.REMOTE_GATEWAY_GET_LOGS, () => service.getRecentLogs())
}
