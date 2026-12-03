import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../../../../i18n'
import { base64ToUint8Array } from '../../../../lib/bytes'
import { FileViewerState } from '../fileViewerShared'
import { renderDocxIntoElement } from './docxRenderer'

type DocxQuickPreviewViewProps = {
  /** 原始 DOCX 二进制的 base64（不带 data: 前缀），由 readDocxSource 按需读取。 */
  data: string
  relativePath: string
  /** 刷新信号：即使重读到的内容相同，也重新渲染一次。 */
  reloadKey: number
  onRetry: () => void
  onUsePrecise: () => void
}

const DOCX_ZOOM_MIN = 0.4
const DOCX_ZOOM_MAX = 3
const DOCX_ZOOM_STEP = 0.1

/**
 * 快速预览（默认模式）：docx-preview 直接在工作区 DOM 中渲染 OOXML，不经过 iframe。
 * 渲染逻辑隔离在 docxRenderer.ts（含中文排版与自然分页的精准化处理），
 * 本组件只负责状态（loading/error）与缩放，不感知 docx-preview 的存在。
 * 版式还原不理想时，可从工具栏或错误态切换到精准渲染（LibreOffice → PDF）。
 */
export function DocxQuickPreviewView({ data, relativePath, reloadKey, onRetry, onUsePrecise }: DocxQuickPreviewViewProps) {
  const { t } = useI18n()
  const scrollRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const docxData = useMemo(() => base64ToUint8Array(data), [data])

  // Ctrl/Cmd + 滚轮缩放视口。React 的 onWheel 是 passive 监听，无法
  // preventDefault 阻止浏览器级缩放，这里用非 passive 原生监听。
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      setZoom((prev) => Math.min(DOCX_ZOOM_MAX, Math.max(DOCX_ZOOM_MIN, prev + (event.deltaY < 0 ? DOCX_ZOOM_STEP : -DOCX_ZOOM_STEP))))
    }
    scroller.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      scroller.removeEventListener('wheel', onWheel)
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey 仅作为强制重渲染信号。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    setError(null)
    setIsLoading(true)

    void renderDocxIntoElement(docxData, canvas)
      .then(() => {
        if (cancelled) return
        setIsLoading(false)
      })
      .catch((renderError) => {
        if (cancelled) return
        console.warn(`[file-preview] failed to render "${relativePath}" with docx-preview`, renderError)
        setIsLoading(false)
        setError(t('codeWorkspace.docxLoadFailed'))
      })

    return () => {
      cancelled = true
    }
  }, [docxData, relativePath, t, reloadKey])

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div ref={scrollRef} className="code-docx-viewer-scroll">
        <div ref={canvasRef} className="code-docx-viewer-canvas" style={{ zoom }} />
      </div>
      {isLoading || error ? (
        <div className="code-docx-viewer-overlay">
          {isLoading ? (
            <FileViewerState loading />
          ) : (
            <div className="flex max-w-md flex-col items-center gap-3 px-6 text-center">
              <p className="text-sm text-[color:var(--color-foreground)]">{error}</p>
              <p className="text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.docxQuickErrorHint')}</p>
              <div className="mt-1 flex items-center gap-3">
                <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={onRetry}>
                  {t('codeWorkspace.docxRetry')}
                </button>
                <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={onUsePrecise}>
                  {t('codeWorkspace.docxSwitchToPrecise')}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
