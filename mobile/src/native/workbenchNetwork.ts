import { Capacitor, type Plugin, type PluginListenerHandle, registerPlugin } from '@capacitor/core'

export interface WorkbenchNetworkPlugin extends Plugin {
  connect(options: { url: string; spkiSha256: string; expectedIp: string }): Promise<{ sessionId: string }>
  disconnect(): Promise<void>
  send(options: { frame: string }): Promise<void>
  /** payload 为 base64url 编码的签名消息原文；返回 base64url(DER ECDSA P-256 签名)。 */
  signChallenge(options: { payload: string }): Promise<{ signature: string }>
  ensureDeviceKey(): Promise<{ spki: string; hardwareBacked: boolean }>
  scanPairingQr(): Promise<{ payload: string }>
  /** 本地缓存加密口令：原生侧由 Keystore/Keychain 包裹保存。 */
  getDatabasePassphrase(): Promise<{ passphrase: string }>
  /** 本地缓存文件尺寸（字节）；Web 回退返回 0。 */
  getDatabaseFileSizes(): Promise<{ db: number; wal: number; shm: number }>
}

export interface PluginMessageEvent {
  frame: string
}

export interface PluginClosedEvent {
  code: number
  reason: string
}

export const WorkbenchNetwork = registerPlugin<WorkbenchNetworkPlugin>('WorkbenchNetwork')

export function isNativeRuntime(): boolean {
  return Capacitor.getPlatform() !== 'web'
}

export async function addPluginListener<T>(event: 'message' | 'closed', callback: (payload: T) => void): Promise<PluginListenerHandle> {
  // registerPlugin 的底座 addListener 在类型里由 Plugin 基类提供，这里按事件收窄。
  return WorkbenchNetwork.addListener(event, callback as never)
}

export type { PluginListenerHandle }
