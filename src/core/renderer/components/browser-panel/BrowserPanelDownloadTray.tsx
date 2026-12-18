import { AlertCircle, CheckCircle2, Download, FolderOpen, Loader2, Pause, Play, Trash2, X, XCircle } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserPanelDownloadEvent } from '../../../shared/browserPanel/types'
import { useI18n } from '../../i18n'

const TRAY_WIDTH = 340
const TRAY_MAX_HEIGHT = 380

interface AnchorRect {
  left: number
  right: number
  top: number
  bottom: number
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

function downloadPercent(download: BrowserPanelDownloadEvent): number | null {
  if (download.totalBytes <= 0) return null
  return Math.max(0, Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100)))
}

/** 浏览器下载列表卡片：进行中显示实时进度与暂停/取消，结束显示终态并可定位到文件。 */
export function BrowserPanelDownloadTray({
  downloads,
  anchor,
  onClose,
  onReveal,
  onPause,
  onResume,
  onCancel,
  onClearFinished,
}: {
  downloads: BrowserPanelDownloadEvent[]
  anchor: AnchorRect
  onClose: () => void
  onReveal: (id: string) => void
  onPause: (id: string) => void
  onResume: (id: string) => void
  onCancel: (id: string) => void
  onClearFinished: () => void
}) {
  const { t } = useI18n()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const hasFinished = downloads.some((item) => item.state !== 'progressing' && item.state !== 'paused')

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const card = cardRef.current
      if (!card) return
      if (card.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const style = useMemo<CSSProperties>(() => {
    const viewportWidth = window.innerWidth
    const left = Math.min(Math.max(8, anchor.right - TRAY_WIDTH), Math.max(8, viewportWidth - TRAY_WIDTH - 8))
    const top = Math.min(anchor.bottom + 6, Math.max(8, window.innerHeight - TRAY_MAX_HEIGHT - 8))
    return { left, top, width: TRAY_WIDTH, maxHeight: TRAY_MAX_HEIGHT }
  }, [anchor.bottom, anchor.right])

  return createPortal(
    <div ref={cardRef} className="browser-download-tray" style={style} role="dialog" aria-label={t('codeWorkspace.browserDownloads')}>
      <div className="browser-download-tray-head">
        <span className="browser-download-tray-title">
          <Download className="h-3.5 w-3.5" strokeWidth={1.9} />
          {t('codeWorkspace.browserDownloads')}
        </span>
        {hasFinished ? (
          <button type="button" className="browser-download-tray-clear" onClick={onClearFinished}>
            <Trash2 className="h-3 w-3" strokeWidth={1.9} />
            {t('codeWorkspace.browserDownloadsClearFinished')}
          </button>
        ) : (
          <button type="button" className="browser-panel-icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      {downloads.length === 0 ? (
        <p className="browser-download-tray-empty">{t('codeWorkspace.browserDownloadsEmpty')}</p>
      ) : (
        <div className="browser-download-tray-list">
          {downloads.map((download) => {
            const percent = downloadPercent(download)
            const progressing = download.state === 'progressing'
            const paused = download.state === 'paused'
            const active = progressing || paused
            const completed = download.state === 'completed'
            const denied = download.state === 'denied'
            const interrupted = download.state === 'interrupted'
            const sizeText = download.totalBytes > 0 ? `${formatBytes(download.receivedBytes)} / ${formatBytes(download.totalBytes)}${percent !== null ? ` · ${percent}%` : ''}` : formatBytes(download.receivedBytes)
            const statusText = progressing
              ? sizeText
              : paused
                ? `${t('codeWorkspace.browserDownloadPaused')} · ${sizeText}`
                : completed
                  ? `${t('codeWorkspace.browserDownloadCompleted')} · ${formatBytes(download.totalBytes || download.receivedBytes)}`
                  : denied
                    ? download.reason === 'too_large'
                      ? t('codeWorkspace.browserDownloadDeniedTooLarge')
                      : download.reason === 'user_denied'
                        ? t('codeWorkspace.browserDownloadDeniedUser')
                        : t('codeWorkspace.browserDownloadDeniedFailed')
                    : interrupted
                      ? t('codeWorkspace.browserDownloadInterrupted')
                      : t('codeWorkspace.browserDownloadCancelled')
            return (
              <div key={download.id} className={`browser-download-item is-${download.state}`}>
                <span className="browser-download-item-icon" aria-hidden="true">
                  {progressing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : paused ? <Pause className="h-3.5 w-3.5" /> : completed ? <CheckCircle2 className="h-3.5 w-3.5" /> : denied ? <AlertCircle className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                </span>
                <div className="browser-download-item-body">
                  <p className="browser-download-item-name" title={download.path ?? download.filename}>
                    {download.filename}
                  </p>
                  <p className="browser-download-item-status">{statusText}</p>
                  {active ? (
                    <div className={`browser-download-progress${!paused && percent === null ? ' is-indeterminate' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
                      <span style={{ width: percent === null ? undefined : `${percent}%` }} />
                    </div>
                  ) : null}
                </div>
                <div className="browser-download-item-actions">
                  {progressing ? (
                    <button type="button" className="browser-download-item-action" onClick={() => onPause(download.id)} title={t('codeWorkspace.browserDownloadPause')} aria-label={t('codeWorkspace.browserDownloadPause')}>
                      <Pause className="h-3.5 w-3.5" strokeWidth={1.9} />
                    </button>
                  ) : null}
                  {paused ? (
                    <button type="button" className="browser-download-item-action" onClick={() => onResume(download.id)} title={t('codeWorkspace.browserDownloadResume')} aria-label={t('codeWorkspace.browserDownloadResume')}>
                      <Play className="h-3.5 w-3.5" strokeWidth={1.9} />
                    </button>
                  ) : null}
                  {active ? (
                    <button type="button" className="browser-download-item-action" onClick={() => onCancel(download.id)} title={t('codeWorkspace.browserDownloadCancel')} aria-label={t('codeWorkspace.browserDownloadCancel')}>
                      <X className="h-3.5 w-3.5" strokeWidth={1.9} />
                    </button>
                  ) : null}
                  {download.path ? (
                    <button type="button" className="browser-download-item-action" onClick={() => onReveal(download.id)} title={t('codeWorkspace.browserDownloadReveal')} aria-label={t('codeWorkspace.browserDownloadReveal')}>
                      <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.9} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>,
    document.body,
  )
}
