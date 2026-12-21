import { Check, Copy, FileText, Minus, Plus, RefreshCw, X } from 'lucide-react'
import { type CSSProperties, memo, type Ref, type RefObject, useEffect, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { useI18n } from '../i18n'
import { MARKDOWN_BASE_REMARK_PLUGINS } from '../pages/code/code.markdownInlineSvg'
import { transformMarkdownUrl } from '../pages/code/code.markdownUrls'
import { MarkdownPreviewVisibilityProvider } from '../pages/code/code.markdownVisibility'
import { ModalShell } from './ModalShell'
import { StructuredPreviewTableWidthControl, useStructuredPreviewTableWidth } from './StructuredPreviewTableWidth'
import { Tooltip } from './ui/tooltip'
import { ZoomPanViewport, type ZoomPanViewportController } from './ZoomPanViewport'

const ZOOM_STEP = 1.25

export type StructuredPreviewCaptureState = {
  status: 'idle' | 'running' | 'success' | 'error'
  targetRef: Ref<HTMLDivElement>
  contentRef: Ref<HTMLElement>
  capture: () => Promise<boolean>
}

type StructuredPreviewLightboxProps = {
  open: boolean
  onClose: () => void
  title: string
  lineRangeLabel?: string | null
  hint?: string
  markdown: string
  components: Components
  capture: StructuredPreviewCaptureState
  captureLabel: string
  ariaLabel?: string
  baseZIndex?: number
}

// Blocks render lazily against the zoom viewport (root=viewport): content far
// outside the visible region stays a placeholder until panning/zooming brings
// it near, and 「复制为图片」 force-materializes everything before capturing
// (see useScrollableContentCapture + capture body-class gate in
// code.markdownVisibility).
const StructuredPreviewMarkdown = memo(function StructuredPreviewMarkdown({ contentRef, markdown, components, viewportRootRef }: { contentRef: Ref<HTMLElement>; markdown: string; components: Components; viewportRootRef: RefObject<HTMLDivElement | null> }) {
  return (
    <article ref={contentRef} className="code-markdown-content code-markdown-content--modal transcript-markdown-content px-5 py-8">
      <MarkdownPreviewVisibilityProvider rootRef={viewportRootRef}>
        <ReactMarkdown remarkPlugins={MARKDOWN_BASE_REMARK_PLUGINS} components={components} urlTransform={transformMarkdownUrl}>
          {markdown}
        </ReactMarkdown>
      </MarkdownPreviewVisibilityProvider>
    </article>
  )
})

/**
 * 结构化预览灯箱：与图片预览同款全屏无卡片外框，顶部悬浮工具栏（类型 / 缩放 / 表格宽度 / 复制图片 / 关闭）。
 * 点空白处关闭；拖拽平移由 ZoomPanViewport 吞掉松手后的 click，位移过就不会误关。
 */
export function StructuredPreviewLightbox({ open, onClose, title, lineRangeLabel, hint, markdown, components, capture, captureLabel, ariaLabel, baseZIndex = 1180 }: StructuredPreviewLightboxProps) {
  const { t } = useI18n()
  const [tableWidth, setTableWidth] = useStructuredPreviewTableWidth()
  const controllerRef = useRef<ZoomPanViewportController | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const gestureRef = useRef<{ target: Element; x: number; y: number; moved: boolean } | null>(null)
  const [zoomPercent, setZoomPercent] = useState<number | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: markdown/open are the reset triggers for the zoom readout
  useEffect(() => {
    setZoomPercent(null)
  }, [markdown, open])

  return (
    <ModalShell plain open={open} onClose={onClose} baseZIndex={baseZIndex} ariaLabel={ariaLabel ?? title}>
      <div
        className={`structured-preview-lightbox transcript-structured-preview-modal${tableWidth > 0 ? ' has-structured-preview-table-limit' : ''}`}
        style={{ '--structured-preview-table-max-width': tableWidth > 0 ? `${tableWidth}px` : 'none' } as CSSProperties}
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
          // 「点空白关闭」按手势判定：只要这一按里鼠标位移过（拖拽平移）就不关，也不依赖被 setPointerCapture 改写后的 click target。
          const gesture = gestureRef.current
          gestureRef.current = null
          if (!gesture || event.button !== 0 || gesture.moved) return
          if (gesture.target.closest('[data-structured-preview-ui]')) return
          if (gesture.target.closest('.transcript-markdown-content')) return
          onClose()
        }}
        onPointerCancel={() => {
          gestureRef.current = null
        }}
      >
        <div className="preview-lightbox-toolbar" data-structured-preview-ui>
          <Tooltip content={hint ?? ''}>
            <div className="preview-lightbox-chip">
              <FileText className="h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
              <span className="preview-lightbox-title">{title}</span>
              {lineRangeLabel ? <span className="preview-lightbox-chip-meta">{lineRangeLabel}</span> : null}
            </div>
          </Tooltip>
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
          <StructuredPreviewTableWidthControl value={tableWidth} onChange={setTableWidth} />
          <Tooltip content={captureLabel}>
            <button
              type="button"
              className={`preview-lightbox-button${capture.status === 'success' ? ' is-success' : capture.status === 'error' ? ' is-error' : ''}`}
              onClick={() => {
                void capture.capture()
              }}
              disabled={capture.status === 'running'}
              aria-label={captureLabel}
            >
              {capture.status === 'running' ? <RefreshCw className="h-4 w-4 animate-spin" /> : capture.status === 'success' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </Tooltip>
          <Tooltip content={t('common.close')}>
            <button type="button" className="preview-lightbox-button" onClick={onClose} aria-label={t('common.close')}>
              <X className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>

        <ZoomPanViewport captureTargetRef={capture.targetRef} viewportElementRef={viewportRef} controllerRef={controllerRef} onZoomChange={setZoomPercent} resetKey={markdown}>
          <div data-capture-surface="structured-preview" className="transcript-preview-zoom-capture">
            <StructuredPreviewMarkdown contentRef={capture.contentRef} markdown={markdown} components={components} viewportRootRef={viewportRef} />
          </div>
        </ZoomPanViewport>
      </div>
    </ModalShell>
  )
}
