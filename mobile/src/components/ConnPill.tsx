import { useAppStore } from '../state/appStore'

export function ConnPill() {
  const status = useAppStore((state) => state.status)
  const link = useAppStore((state) => state.link)
  const connectLast = useAppStore((state) => state.actions.connectLast)

  if (status.status === 'ready') {
    const latency = status.latencyMs ?? 0
    return (
      <span className="conn-pill">
        <span className="dot dot-run pulse" />
        {link?.hostId ? `Workbench · ${link.hostId.slice(0, 6)}` : 'Workbench'}
        <span className="conn-meta">{latency > 0 ? `· ${latency} ms` : ''}</span>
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
      {status.status === 'error' ? '连接失败 · 点击重试' : '已断开 · 点击重连'}
    </button>
  )
}
