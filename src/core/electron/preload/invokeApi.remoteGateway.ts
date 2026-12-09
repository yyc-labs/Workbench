import { ipcRenderer } from 'electron'
import type { RemoteGatewayConfig, RemoteGatewayHostKeyRotationReason, RemoteGatewayLogEntry, RemoteGatewayPairingApproveInput, RemoteGatewayPairingPayloadView, RemoteGatewaySaveResult, RemoteGatewayStatus, RemoteTrustedDevice } from '../../shared/remoteGateway/types'
import { IPC } from '../main/ipc'

export function createRemoteGatewayInvokeApi() {
  return {
    getRemoteGatewayStatus: () => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_GET_STATUS) as Promise<RemoteGatewayStatus>,

    getRemoteGatewayConfig: () => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_GET_CONFIG) as Promise<RemoteGatewayConfig>,

    saveRemoteGatewayConfig: (config: RemoteGatewayConfig) => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_SAVE_CONFIG, config) as Promise<RemoteGatewaySaveResult>,

    startRemoteGateway: () => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_START) as Promise<RemoteGatewayStatus>,

    stopRemoteGateway: () => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_STOP) as Promise<RemoteGatewayStatus>,

    getRemoteGatewayPairing: (refresh?: boolean) => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_GET_PAIRING, refresh === true) as Promise<RemoteGatewayPairingPayloadView | null>,

    approveRemoteGatewayPairing: (input: RemoteGatewayPairingApproveInput) => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_APPROVE_PAIRING, input) as Promise<boolean>,

    rejectRemoteGatewayPairing: (requestId: string) => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_REJECT_PAIRING, requestId) as Promise<boolean>,

    listRemoteGatewayDevices: () => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_LIST_DEVICES) as Promise<RemoteTrustedDevice[]>,

    revokeRemoteGatewayDevice: (deviceId: string) => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_REVOKE_DEVICE, deviceId) as Promise<boolean>,

    regenerateRemoteGatewayHostKey: (reason: RemoteGatewayHostKeyRotationReason) => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_REGENERATE_HOST_KEY, reason) as Promise<RemoteGatewayStatus>,

    getRemoteGatewayLogs: () => ipcRenderer.invoke(IPC.REMOTE_GATEWAY_GET_LOGS) as Promise<RemoteGatewayLogEntry[]>,
  }
}
