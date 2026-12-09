import type { RemoteConnection } from '../../gateway/connection'
import type { RemoteRouterDeps } from '../context'

export async function getDeviceInfo(deps: RemoteRouterDeps, connection: RemoteConnection) {
  return {
    deviceId: connection.deviceId ?? '',
    deviceName: connection.deviceName ?? '',
    platform: connection.platform ?? '',
    scopes: [...connection.scopes],
    serverTime: (deps.now ?? Date.now)(),
    streamId: deps.bridge.streamId,
  }
}
