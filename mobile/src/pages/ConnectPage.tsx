import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ConnectHero } from '../components/ConnectHero'
import { ConnPill } from '../components/ConnPill'
import { CameraIcon, MonitorIcon, TrashIcon, WifiIcon } from '../components/icons'
import { Sheet } from '../components/Sheet'
import { type ConnectionErrorView, describeConnectionError } from '../lib/connectionError'
import { formatRelative } from '../lib/format'
import { useAppStore } from '../state/appStore'

function ErrorBanner({ view }: { view: ConnectionErrorView }) {
  const [expanded, setExpanded] = useState(false)
  const hasDetail = Boolean(view.detail) && view.detail !== view.hint
  return (
    <div className="banner danger banner-stack">
      <span className="banner-title">{view.title}</span>
      <span className="banner-hint">{view.hint}</span>
      {hasDetail ? (
        <>
          <button type="button" className="banner-toggle" onClick={() => setExpanded((value) => !value)}>
            {expanded ? '收起详细信息' : '详细信息'}
          </button>
          {expanded ? <code className="banner-detail mono">{view.detail}</code> : null}
        </>
      ) : null}
    </div>
  )
}

export function ConnectPage() {
  const navigate = useNavigate()
  const links = useAppStore((state) => state.links)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)
  const [manualOpen, setManualOpen] = useState(false)
  const [manualText, setManualText] = useState('')
  const [error, setError] = useState<ConnectionErrorView | null>(null)
  const [scanning, setScanning] = useState(false)

  const startPairing = (raw: string) => {
    setError(null)
    navigate('/pairing')
    void actions.pairWithPayload(raw).catch((pairError) => {
      setError(describeConnectionError(undefined, pairError instanceof Error ? pairError.message : String(pairError)))
    })
  }

  const scan = async () => {
    if (scanning) return
    setScanning(true)
    try {
      setError(null)
      const raw = await actions.scanPairingCode()
      navigate('/pairing')
      const link = await actions.pairWithPayload(raw)
      if (link) navigate('/sessions')
    } catch (scanError) {
      const message = scanError instanceof Error ? scanError.message : String(scanError)
      if (message.includes('qr_scan_cancelled') || message.includes('qr_scan_in_progress')) return
      if (message.includes('qr_scan_requires_native_app')) setManualOpen(true)
      else if (message.includes('camera_permission_denied')) {
        setError({ title: '相机权限被拒绝', hint: '在系统设置中允许相机权限后重试。' })
      } else if (message.includes('qr_scan_failed')) {
        setManualOpen(true)
        setError({ title: '相机扫码在当前系统不可用', hint: '把电脑上「复制配对数据」的内容粘贴进来。' })
      } else setError(describeConnectionError(undefined, message))
    } finally {
      setScanning(false)
    }
  }

  const banner = error ?? (status.status === 'error' ? describeConnectionError(status.errorCode, status.message) : null)

  return (
    <div className="screen">
      <div className="screen-body">
        <div className="row between" style={{ paddingTop: 8 }}>
          <ConnPill />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('/sessions')}>
            跳过
          </button>
        </div>
        <div style={{ marginTop: 16 }}>
          <h2 className="screen-title">连接电脑</h2>
          <p className="screen-sub">远程操作只发生在同一局域网内，文件不经公网传输。</p>
        </div>

        <div style={{ marginTop: 14 }}>
          <ConnectHero failed={status.status === 'error'} />
        </div>

        {banner ? (
          <div style={{ marginTop: 12 }}>
            <ErrorBanner view={banner} />
          </div>
        ) : null}

        <button type="button" className="btn btn-primary btn-block" style={{ marginTop: 14 }} disabled={scanning} onClick={() => void scan()}>
          <CameraIcon size={17} />
          {scanning ? '正在打开相机' : '打开相机扫码'}
        </button>
        <button type="button" className="btn btn-ghost" style={{ marginTop: 4, width: '100%' }} onClick={() => setManualOpen(true)}>
          手动输入配对数据
        </button>

        <div style={{ marginTop: 18 }} className="stack">
          <div className="section-label">
            <span className="sec-dot" />
            最近连接
          </div>
          {links.length === 0 ? (
            <div className="card host-card">
              <div className="host-avatar">
                <WifiIcon size={19} />
              </div>
              <div className="host-main">
                <div className="host-name">还没有配对过电脑</div>
                <div className="host-meta">在电脑设置 → 局域网远程 中开启并扫描二维码</div>
              </div>
            </div>
          ) : (
            links.map((link) => (
              <div key={`${link.hostId}-${link.deviceId}`} className="card host-card">
                <div className="host-avatar">
                  <MonitorIcon size={19} />
                </div>
                <div className="host-main">
                  <div className="host-name">
                    <span className="ellipsis">{`Workbench · ${link.hostId.slice(0, 6)}`}</span>
                  </div>
                  <div className="host-meta">
                    {link.ip}:{link.port} · {formatRelative(link.lastConnectedAt ?? link.pairedAt)}
                  </div>
                </div>
                <button type="button" className="icon-btn icon-btn-xs" aria-label="移除配对" onClick={() => actions.forgetLink(link)}>
                  <TrashIcon size={15} />
                </button>
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  onClick={() => {
                    void actions
                      .connect(link)
                      .then(() => navigate('/sessions'))
                      .catch(() => undefined)
                  }}
                >
                  连接
                </button>
              </div>
            ))
          )}
          <p className="tiny-note">首次配对需要在电脑上确认并核对验证码；同一 Wi-Fi 下，已配对电脑可直接连接。</p>
        </div>
      </div>

      <Sheet open={manualOpen} title="输入配对数据" onClose={() => setManualOpen(false)}>
        <textarea className="field-input textarea mono" placeholder="粘贴电脑上「复制配对数据」得到的内容" value={manualText} onChange={(event) => setManualText(event.target.value)} />
        <button
          type="button"
          className="btn btn-primary btn-block"
          style={{ marginTop: 12 }}
          disabled={!manualText.trim()}
          onClick={() => {
            setManualOpen(false)
            startPairing(manualText.trim())
          }}
        >
          开始配对
        </button>
      </Sheet>
    </div>
  )
}
