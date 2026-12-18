import { Download, Loader2, Pause } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { BrowserPanelDownloadTray } from './BrowserPanelDownloadTray'

interface AnchorRect {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * 工具栏下载入口：自己订阅下载列表，进度推送只重渲染这一个按钮/列表，
 * 不带着整个浏览器面板一起刷新。active=false（宿主隐藏 / 无头部全屏）时收起列表。
 */
export function BrowserPanelDownloads({ active }: { active: boolean }) {
  const { t } = useI18n()
  const downloads = useAppStore((s) => s.browserPanelDownloads)
  const clearFinished = useAppStore((s) => s.clearFinishedBrowserPanelDownloads)
  const activeDownloads = useMemo(() => downloads.filter((item) => item.state === 'progressing'), [downloads])
  const pausedDownloads = useMemo(() => downloads.filter((item) => item.state === 'paused'), [downloads])
  const pendingCount = activeDownloads.length + pausedDownloads.length
  const activePercent = useMemo(() => {
    if (activeDownloads.length === 0) return null
    let received = 0
    let total = 0
    for (const item of activeDownloads) {
      received += Math.max(0, item.receivedBytes)
      total += Math.max(0, item.totalBytes)
    }
    if (total <= 0) return null
    return Math.max(0, Math.min(100, Math.round((received / total) * 100)))
  }, [activeDownloads])
  const [anchor, setAnchor] = useState<AnchorRect | null>(null)

  useEffect(() => {
    if (!active) setAnchor(null)
  }, [active])

  const open = Boolean(anchor)
  return (
    <>
      <button
        type="button"
        className={`browser-panel-icon-btn browser-panel-download-btn${pendingCount > 0 ? ' is-active' : ''}${open ? ' is-open' : ''}`}
        data-no-drag="true"
        onClick={(event) => {
          if (anchor) {
            setAnchor(null)
            return
          }
          const rect = event.currentTarget.getBoundingClientRect()
          setAnchor({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })
        }}
        title={t('codeWorkspace.browserDownloads')}
        aria-label={t('codeWorkspace.browserDownloads')}
        aria-pressed={open}
      >
        {activeDownloads.length > 0 ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : pausedDownloads.length > 0 ? <Pause className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
        {pendingCount > 0 ? <span className="browser-panel-download-btn-label">{activeDownloads.length > 0 && activePercent !== null ? `${activePercent}%` : String(pendingCount)}</span> : null}
      </button>
      {anchor ? (
        <BrowserPanelDownloadTray
          downloads={downloads}
          anchor={anchor}
          onClose={() => setAnchor(null)}
          onReveal={(id) => void window.electronAPI.revealBrowserPanelDownload(id).catch(() => undefined)}
          onPause={(id) => void window.electronAPI.pauseBrowserPanelDownload(id).catch(() => undefined)}
          onResume={(id) => void window.electronAPI.resumeBrowserPanelDownload(id).catch(() => undefined)}
          onCancel={(id) => void window.electronAPI.cancelBrowserPanelDownload(id).catch(() => undefined)}
          onClearFinished={clearFinished}
        />
      ) : null}
    </>
  )
}
