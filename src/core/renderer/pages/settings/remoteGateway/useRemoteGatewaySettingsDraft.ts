import { useCallback, useEffect, useState } from 'react'
import type { RemoteFilesPushMode, RemoteGatewayConfig, RemoteGatewayHostKeyRotationReason, RemoteGatewayLogEntry, RemoteGatewayPairingPayloadView, RemoteGatewayStatus, RemoteScope, RemoteTrustedDevice } from '../../../../shared/remoteGateway/types'

export type RemoteGatewayDraftState = {
  config: RemoteGatewayConfig | null
  status: RemoteGatewayStatus | null
  devices: RemoteTrustedDevice[]
  logs: RemoteGatewayLogEntry[]
  pairing: RemoteGatewayPairingPayloadView | null
  loading: boolean
  saving: boolean
  error: string
  savedHint: string
  portDraft: string
  bindDraft: string
  setPortDraft: (value: string) => void
  setBindDraft: (value: string) => void
  reload: () => Promise<void>
  start: () => Promise<void>
  /** 运行中切网卡：保存后主进程重建监听并重新生成二维码，已连接设备会短暂断开。 */
  applyInterface: (address: string) => Promise<boolean>
  stop: () => Promise<void>
  refreshPairing: () => Promise<void>
  approvePairing: (scopes: RemoteScope[]) => Promise<boolean>
  rejectPairing: (requestId: string) => Promise<boolean>
  revokeDevice: (deviceId: string) => Promise<boolean>
  rotateHostKey: (reason: RemoteGatewayHostKeyRotationReason) => Promise<boolean>
  setAuditLog: (enabled: boolean) => Promise<boolean>
  /** 文件变更推送口径（auto/on/off）：关闭后手机只保留手动刷新。 */
  setFilesPush: (mode: RemoteFilesPushMode) => Promise<boolean>
}

export function useRemoteGatewaySettingsDraft(): RemoteGatewayDraftState {
  const [config, setConfig] = useState<RemoteGatewayConfig | null>(null)
  const [status, setStatus] = useState<RemoteGatewayStatus | null>(null)
  const [devices, setDevices] = useState<RemoteTrustedDevice[]>([])
  const [logs, setLogs] = useState<RemoteGatewayLogEntry[]>([])
  const [pairing, setPairing] = useState<RemoteGatewayPairingPayloadView | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedHint, setSavedHint] = useState('')
  const [portDraft, setPortDraft] = useState('')
  const [bindDraft, setBindDraft] = useState('')

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [nextConfig, nextStatus, nextDevices, nextLogs] = await Promise.all([window.electronAPI.getRemoteGatewayConfig(), window.electronAPI.getRemoteGatewayStatus(), window.electronAPI.listRemoteGatewayDevices(), window.electronAPI.getRemoteGatewayLogs()])
      setConfig(nextConfig)
      setStatus(nextStatus)
      setPairing(nextStatus.pairing ?? null)
      setDevices(nextDevices)
      setLogs(nextLogs)
      setPortDraft(String(nextStatus.port || nextConfig.port))
      setBindDraft(nextStatus.bindAddress ?? nextConfig.bindAddress ?? nextStatus.interfaces[0]?.address ?? '')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'load-failed')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    // 状态、日志、设备全部由主进程推送：连接/认证/关闭/配对变化时才会更新，不做轮询。
    return window.electronAPI.onRemoteGatewayEvent((event) => {
      if (event.kind === 'status') {
        setStatus(event.status)
        setPairing(event.status.pairing ?? null)
        return
      }
      if (event.kind === 'log') {
        setLogs((current) => [...current, event.entry].slice(-200))
        return
      }
      if (event.kind === 'pairing-request') {
        // 状态推送有 150ms 合并窗口，这里直接把待配对卡片落地，扫完码立刻能看到。
        setStatus((current) => (current ? { ...current, pendingPairing: event.pairing } : current))
        return
      }
      if (event.kind === 'pairing-resolved') {
        void window.electronAPI
          .listRemoteGatewayDevices()
          .then(setDevices)
          .catch(() => undefined)
      }
    })
  }, [])

  const saveAndStart = async (bindAddress?: string): Promise<boolean> => {
    const targetBind = bindAddress ?? bindDraft
    if (!targetBind) {
      setError('no-interface')
      return false
    }
    setSaving(true)
    setError('')
    setSavedHint('')
    try {
      const result = await window.electronAPI.saveRemoteGatewayConfig({
        enabled: true,
        port: Number(portDraft) || 43128,
        bindAddress: targetBind,
        auditLog: config?.auditLog !== false,
      })
      setConfig(result.config)
      setStatus(result.status)
      setPairing(result.status.pairing ?? null)
      setBindDraft(targetBind)
      const [nextDevices, nextLogs] = await Promise.all([window.electronAPI.listRemoteGatewayDevices(), window.electronAPI.getRemoteGatewayLogs()])
      setDevices(nextDevices)
      setLogs(nextLogs)
      return result.status.running
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'save-failed')
      return false
    } finally {
      setSaving(false)
    }
  }

  const start = async () => {
    if (await saveAndStart()) setSavedHint('started')
  }

  const applyInterface = async (address: string): Promise<boolean> => {
    if (!address) return false
    setBindDraft(address)
    return saveAndStart(address)
  }

  const stop = async () => {
    setSaving(true)
    setError('')
    try {
      const next = await window.electronAPI.stopRemoteGateway()
      setStatus(next)
      setPairing(null)
    } catch (stopError) {
      setError(stopError instanceof Error ? stopError.message : 'stop-failed')
    } finally {
      setSaving(false)
    }
  }

  const refreshPairing = async () => {
    const next = await window.electronAPI.getRemoteGatewayPairing(true)
    setPairing(next)
  }

  const approvePairing = async (scopes: RemoteScope[]) => {
    const pending = status?.pendingPairing
    if (!pending) return false
    try {
      const approved = await window.electronAPI.approveRemoteGatewayPairing({ requestId: pending.requestId, scopes })
      if (approved) {
        const [nextStatus, nextDevices] = await Promise.all([window.electronAPI.getRemoteGatewayStatus(), window.electronAPI.listRemoteGatewayDevices()])
        setStatus(nextStatus)
        setDevices(nextDevices)
      }
      return approved
    } catch (approveError) {
      setError(approveError instanceof Error ? approveError.message : 'approve-failed')
      return false
    }
  }

  const rejectPairing = async (requestId: string) => {
    try {
      const rejected = await window.electronAPI.rejectRemoteGatewayPairing(requestId)
      if (rejected) {
        const nextStatus = await window.electronAPI.getRemoteGatewayStatus()
        setStatus(nextStatus)
      }
      return rejected
    } catch {
      return false
    }
  }

  const revokeDevice = async (deviceId: string) => {
    try {
      const revoked = await window.electronAPI.revokeRemoteGatewayDevice(deviceId)
      if (revoked) {
        setDevices(await window.electronAPI.listRemoteGatewayDevices())
        setStatus(await window.electronAPI.getRemoteGatewayStatus())
      }
      return revoked
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : 'revoke-failed')
      return false
    }
  }

  const rotateHostKey = async (reason: RemoteGatewayHostKeyRotationReason) => {
    try {
      const next = await window.electronAPI.regenerateRemoteGatewayHostKey(reason)
      setStatus(next)
      setSavedHint(reason === 'planned' ? 'rotation-announced' : 'rotation-done')
      return true
    } catch (rotateError) {
      setError(rotateError instanceof Error ? rotateError.message : 'rotate-failed')
      return false
    }
  }

  const setAuditLog = async (enabled: boolean) => {
    if (!config) return false
    setSaving(true)
    setError('')
    try {
      // 只改日志开关：主进程不会重建监听面，在线设备不受影响。
      const result = await window.electronAPI.saveRemoteGatewayConfig({ ...config, auditLog: enabled })
      setConfig(result.config)
      setStatus(result.status)
      setPairing(result.status.pairing ?? null)
      return true
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'save-failed')
      return false
    } finally {
      setSaving(false)
    }
  }

  const setFilesPush = async (mode: RemoteFilesPushMode) => {
    if (!config) return false
    setSaving(true)
    setError('')
    try {
      // 与日志开关同理：只改推送口径，不重建监听面，已配对设备不掉线。
      const result = await window.electronAPI.saveRemoteGatewayConfig({ ...config, filesPush: mode })
      setConfig(result.config)
      setStatus(result.status)
      setPairing(result.status.pairing ?? null)
      return true
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'save-failed')
      return false
    } finally {
      setSaving(false)
    }
  }

  return {
    config,
    status,
    devices,
    logs,
    pairing,
    loading,
    saving,
    error,
    savedHint,
    portDraft,
    bindDraft,
    setPortDraft,
    setBindDraft,
    reload,
    start,
    applyInterface,
    stop,
    refreshPairing,
    approvePairing,
    rejectPairing,
    revokeDevice,
    rotateHostKey,
    setAuditLog,
    setFilesPush,
  }
}
