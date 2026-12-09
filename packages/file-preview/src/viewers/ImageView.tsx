import { useEffect, useMemo, useState } from 'react'
import { useFilePreview, useFilePreviewT } from '../host'
import { ZoomPanViewport } from './ZoomPanViewport'

/**
 * 图片预览：宿主按二进制通道取回字节 → Blob URL → 缩放漫游视口。
 *
 * 不走 `<img src="远程地址">`：局域网协议没有「静态资源 URL」这一层，
 * 分块拉回来的字节只有包成 Blob 才能交给渲染引擎，顺带也就拿到 mime 与真实尺寸。
 */
export function ImageView({ path, resetKey }: { path: string; resetKey: string }) {
  const services = useFilePreview()
  const t = useFilePreviewT()
  const [url, setUrl] = useState<string | null>(null)
  const [mimeType, setMimeType] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null)
  const [pngTooLarge, setPngTooLarge] = useState(false)

  useEffect(() => {
    if (!services.readBinary) {
      setError(t('filePreview.unsupported'))
      return
    }
    let active = true
    let objectUrl: string | null = null
    setUrl(null)
    setError(null)
    setPngTooLarge(false)
    setProgress(null)

    void services
      .readBinary(path, (loaded, total) => {
        if (!active) return
        setProgress({ loaded, total })
      })
      .then((content) => {
        if (!active) return
        const blob = new Blob([content.bytes as unknown as BlobPart], { type: content.mimeType || 'application/octet-stream' })
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
        setMimeType(content.mimeType || '')
        setProgress(null)
      })
      .catch((cause: unknown) => {
        if (!active) return
        const message = cause instanceof Error ? cause.message : String(cause)
        // 协议层用 unsupportedReason 区分「太大」与「类型不支持」，宿主把 code 放在 message 里。
        if (message.includes('size-limit')) setPngTooLarge(true)
        else setError(message)
      })

    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, services, t])

  const progressLabel = useMemo(() => {
    if (!progress) return null
    const total = progress.total > 0 ? formatBytes(progress.total) : '?'
    return t('filePreview.binaryProgress', { loaded: formatBytes(progress.loaded), total })
  }, [progress, t])

  if (pngTooLarge) return <div className="fpv-empty">{t('filePreview.sizeLimit')}</div>
  if (error) return <div className="fpv-empty">{error}</div>
  if (!url) {
    return (
      <div className="fpv-empty">
        <span className="spin spin-sm" />
        <span>{progressLabel ?? t('filePreview.loading')}</span>
      </div>
    )
  }

  return (
    // 位图不允许放大（糊），矢量 SVG 允许铺满：与桌面 ZoomPanViewport 的 allowUpscale 口径一致。
    <ZoomPanViewport resetKey={resetKey} allowUpscale={mimeType.includes('svg')}>
      <img className="fpv-image" src={url} alt={path} draggable={false} onError={() => setError(t('filePreview.imageLoadFailed'))} />
    </ZoomPanViewport>
  )
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}
