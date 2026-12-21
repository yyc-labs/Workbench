import { Check, Copy, Image as ImageIcon, Minus, Plus, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useScrollableContentCapture } from '../hooks/useScrollableContentCapture'
import { useI18n } from '../i18n'
import { isSvgImageSrc, pinSvgImageIntrinsicSize } from '../lib/svgImageIntrinsicSize'
import { decodeSvgSourceTextFromDataUrl, rasterizeSvgToPngBase64 } from '../lib/svgRaster'
import { getContentCaptureLabel } from './ContentCaptureButton'
import { ModalShell } from './ModalShell'
import { toast } from './ui/toast'
import { Tooltip } from './ui/tooltip'
import { ZoomPanViewport, type ZoomPanViewportController } from './ZoomPanViewport'

type ImagePreviewLightboxProps = {
  open: boolean
  onClose: () => void
  src: string
  title: string
  baseZIndex?: number
}

const ZOOM_STEP = 1.25

/**
 * 图片预览灯箱：全屏无卡片外框，顶部悬浮工具栏（名字 / 缩放 / 复制 / 关闭）。
 * 点空白关闭；拖拽平移由 ZoomPanViewport 吞掉松手后的 click，所以位移过就不会误关。
 */
export function ImagePreviewLightbox({ open, onClose, src, title, baseZIndex = 1240 }: ImagePreviewLightboxProps) {
  const { t } = useI18n()
  const capture = useScrollableContentCapture()
  const controllerRef = useRef<ZoomPanViewportController | null>(null)
  const gestureRef = useRef<{ target: Element; x: number; y: number; moved: boolean } | null>(null)
  const [zoomPercent, setZoomPercent] = useState<number | null>(null)
  const [svgCopyStatus, setSvgCopyStatus] = useState<'idle' | 'running' | 'success' | 'error'>('idle')
  const isSvg = isSvgImageSrc(src)
  const copyStatus = isSvg ? svgCopyStatus : capture.status

  // biome-ignore lint/correctness/useExhaustiveDependencies: src/open are the reset triggers for zoom readout and copy state
  useEffect(() => {
    setZoomPercent(null)
    setSvgCopyStatus('idle')
  }, [src, open])

  useEffect(() => {
    if (svgCopyStatus === 'idle' || svgCopyStatus === 'running') return
    const timer = window.setTimeout(() => setSvgCopyStatus('idle'), svgCopyStatus === 'error' ? 2200 : 1600)
    return () => window.clearTimeout(timer)
  }, [svgCopyStatus])

  const copySvgAsImage = async () => {
    setSvgCopyStatus('running')
    try {
      const pngBase64 = await rasterizeSvgToPngBase64(src, decodeSvgSourceTextFromDataUrl(src))
      const copied = await window.electronAPI.writeClipboardImagePngBase64(pngBase64)
      setSvgCopyStatus(copied ? 'success' : 'error')
      if (copied) {
        toast.success(t('transcript.copyStructuredPreviewImageCopied'))
      } else {
        toast.error(t('transcript.copyStructuredPreviewImageFailed'))
      }
    } catch {
      // 跨源 svg 栅格化会污染 canvas，退回截屏拷贝路径。
      const captured = await capture.capture()
      setSvgCopyStatus(captured ? 'success' : 'error')
    }
  }

  const handleCopy = () => {
    if (isSvg) {
      if (svgCopyStatus === 'running') return
      void copySvgAsImage()
      return
    }
    void capture.capture()
  }

  const copyLabel = getContentCaptureLabel(copyStatus, t)

  return (
    <ModalShell plain open={open} onClose={onClose} baseZIndex={baseZIndex} ariaLabel={title}>
      <div
        className="image-preview-lightbox"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          gestureRef.current = { target: event.target as Element, x: event.clientX, y: event.clientY, moved: false }
        }}
        onPointerMove={(event) => {
          const gesture = gestureRef.current
          if (!gesture || gesture.moved) return
          if (Math.abs(event.clientX - gesture.x) > 4 || Math.abs(event.clientY - gesture.y) > 4) gesture.moved = true
        }}
        onPointerUp={(event) => {
          // 「点空白关闭」按手势判定：只要这一按里鼠标位移过（拖拽平移）就不关。
          // 不依赖 click：视口的 setPointerCapture 会改写 click 的 target。
          const gesture = gestureRef.current
          gestureRef.current = null
          if (!gesture || event.button !== 0 || gesture.moved) return
          if (gesture.target.closest('[data-image-lightbox-ui]')) return
          if (gesture.target.closest('img')) return
          onClose()
        }}
        onPointerCancel={() => {
          gestureRef.current = null
        }}
      >
        <div className="preview-lightbox-toolbar" data-image-lightbox-ui>
          <div className="preview-lightbox-chip">
            <ImageIcon className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
            <span className="preview-lightbox-title">{title}</span>
          </div>
          <div className="preview-lightbox-chip">
            <Tooltip content={t('codeMarkdown.zoomOut')}>
              <button type="button" className="preview-lightbox-icon-button" onClick={() => controllerRef.current?.zoomBy(1 / ZOOM_STEP)} aria-label={t('codeMarkdown.zoomOut')}>
                <Minus className="h-4 w-4" />
              </button>
            </Tooltip>
            <span className="preview-lightbox-zoom-value">{zoomPercent ?? 100}%</span>
            <Tooltip content={t('codeMarkdown.zoomIn')}>
              <button type="button" className="preview-lightbox-icon-button" onClick={() => controllerRef.current?.zoomBy(ZOOM_STEP)} aria-label={t('codeMarkdown.zoomIn')}>
                <Plus className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>
          <Tooltip content={copyLabel}>
            <button type="button" className="preview-lightbox-button" onClick={handleCopy} disabled={copyStatus === 'running'} aria-label={copyLabel}>
              {copyStatus === 'running' ? <RefreshCw className="h-4 w-4 animate-spin" /> : copyStatus === 'success' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </Tooltip>
          <Tooltip content={t('common.close')}>
            <button type="button" className="preview-lightbox-button" onClick={onClose} aria-label={t('common.close')}>
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>

        <ZoomPanViewport captureTargetRef={capture.targetRef} controllerRef={controllerRef} onZoomChange={setZoomPercent} resetKey={src}>
          <div
            ref={(node) => {
              capture.contentRef.current = node
            }}
            data-capture-surface="image-preview"
            className="code-markdown-image-preview-canvas"
          >
            <img
              key={src}
              src={src}
              alt={title}
              draggable={false}
              onLoad={(event) => {
                // 百分比根尺寸的 svg 在 max-content 链里会塌成 0x0，需要按原始尺寸钉死。
                if (isSvg) pinSvgImageIntrinsicSize(event)
              }}
            />
          </div>
        </ZoomPanViewport>
      </div>
    </ModalShell>
  )
}
