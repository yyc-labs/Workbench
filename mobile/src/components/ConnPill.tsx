import { useAppStore } from '../state/appStore'

/** 必须用户处理的错误：直接说下一步该做什么，而不是笼统的「连接失败」。 */
const FATAL_LABELS: Record<string, string> = {
  AUTH_FAILED: '设备已被移除 · 需重新配对',
  HOST_KEY_CHANGED: '电脑安全密钥已更换 · 需重新扫码',
  PROTOCOL_VIOLATION: '协议错误 · 点击重试',
}

export function ConnPill() {
  const status = useAppStore((state) => state.status)
  const link = useAppStore((state) => state.link)
  const syncBusy = useAppStore((state) => state.syncBusy)
  const connectLast = useAppStore((state) => state.actions.connectLast)

  if (status.status === 'ready') {
    const latency = status.latencyMs ?? 0
    return (
      <span className="conn-pill">
        <span className="dot dot-run pulse" />
        {link?.hostId ? `Workbench · ${link.hostId.slice(0, 6)}` : 'Workbench'}
        {syncBusy ? (
          <span className="conn-meta sync-meta">
            <span className="spin spin-xs" />
            同步中
          </span>
        ) : (
          <span className="conn-meta">{latency > 0 ? `· ${latency} ms` : ''}</span>
        )}
      </span>
    )
  }

  if (status.status === 'connecting' || status.status === 'authenticating') {
    return (
      <span className="conn-pill">
        <span className="dot dot-warn pulse" />
        {status.status === 'authenticating' ? '正在认证' : '连接中'}
      </span>
    )
  }

  return (
    <button type="button" className="conn-pill offline" onClick={() => void connectLast().catch(() => undefined)}>
      <span className="dot dot-off" />
      {status.status === 'error' ? (status.errorCode && FATAL_LABELS[status.errorCode]) || '连接失败 · 点击重试' : '已断开 · 点击重连'}
    </button>
  )
}
