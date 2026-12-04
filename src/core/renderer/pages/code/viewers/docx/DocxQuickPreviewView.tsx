import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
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
  /** 递增信号：请求按当前窗口宽度自适应缩放（宿主“自适应”按钮语义）。 */
  fitSignal?: number
}

const DOCX_ZOOM_MIN = 0.25
const DOCX_ZOOM_MAX = 5
const DOCX_ZOOM_STEP = 0.1
/** 自适应时窗口两侧保留的总留白（与 PDF 预览的 PAGE_GUTTER 一致，每侧 32px）。 */
const DOCX_FIT_GUTTER = 64

/**
 * 快速预览（默认模式）：docx-preview 直接在工作区 DOM 中渲染 OOXML，不经过 iframe。
 * 渲染逻辑隔离在 docxRenderer.ts（含中文排版与自然分页的精准化处理），
 * 本组件只负责状态（loading/error）与缩放，不感知 docx-preview 的存在。
 * 版式还原不理想时，可从工具栏或错误态切换到精准渲染（LibreOffice → PDF）。
 */
export function DocxQuickPreviewView({ data, relativePath, reloadKey, onRetry, onUsePrecise, fitSignal = 0 }: DocxQuickPreviewViewProps) {
  const { t } = useI18n()
  const scrollRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  /** 每次请求自适应都 +1：即使算出的缩放与当前相同，也要重新复核溢出。 */
  const [fitEpoch, setFitEpoch] = useState(0)
  const zoomRef = useRef(zoom)
  /** 同一帧内累积的缩放步数，避免连续手势里每个滚轮事件都触发整篇重排。 */
  const pendingStepsRef = useRef(0)
  const frameRef = useRef<number | null>(null)
  /** 下一次缩放要补偿的滚动锚点（相对滚动视口），让光标下的文档位置保持不动。 */
  const pendingAnchorRef = useRef<{ x: number; y: number; prevZoom: number } | null>(null)
  /** 处于自适应模式时，容器尺寸变化会重新贴合窗口宽度。文档打开即进入该模式。 */
  const fitModeRef = useRef(true)
  /** fit 后剩余的实际溢出复核次数（宽表格等内容可能超出声明的纸面宽度）。 */
  const fitCorrectionPassesRef = useRef(0)
  /** 初始为 0：宿主此前点过“自适应”时（切模式/换文件后重挂载）按信号立即贴合。 */
  const lastFitSignalRef = useRef(0)
  const docxData = useMemo(() => base64ToUint8Array(data), [data])

  const computeFitZoom = useCallback(() => {
    const scroller = scrollRef.current
    const canvas = canvasRef.current
    if (!scroller || !canvas) return null
    // 不同 section（如横向页）纸面宽度可能不同，按最宽的一页估算。
    let sectionWidth = 0
    for (const section of canvas.querySelectorAll<HTMLElement>('.docx-wrapper > section.docx')) {
      const width = Number.parseFloat(section.style.width)
      if (Number.isFinite(width) && width > sectionWidth) sectionWidth = width
    }
    if (!(sectionWidth > 0)) return null
    const firstSection = canvas.querySelector<HTMLElement>('.docx-wrapper > section.docx')
    const paddingOf = (element: Element | null) => {
      if (!element) return 0
      const style = getComputedStyle(element)
      return (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
    }
    const outerWidth = sectionWidth + paddingOf(canvas) + paddingOf(firstSection?.parentElement ?? null)
    const usableWidth = Math.max(scroller.clientWidth - DOCX_FIT_GUTTER, 80)
    const next = usableWidth / outerWidth
    return Math.min(DOCX_ZOOM_MAX, Math.max(DOCX_ZOOM_MIN, Math.round(next * 100) / 100))
  }, [])

  const applyFitZoom = useCallback(() => {
    fitModeRef.current = true
    const next = computeFitZoom()
    if (next == null) return
    pendingAnchorRef.current = null
    zoomRef.current = next
    // 先估算再实测：纸面宽度未必覆盖宽表格等溢出内容，落地后按 scrollWidth 收一次。
    fitCorrectionPassesRef.current = 3
    setFitEpoch((value) => value + 1)
    setZoom(next)
  }, [computeFitZoom])

  // 自适应模式下跟随窗口尺寸变化重新贴合宽度。ResizeObserver 回调发生在
  // paint 之前，这里同步应用，避免退出全屏时先画出一帧旧缩放再跳动。
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const observer = new ResizeObserver(() => {
      if (!fitModeRef.current) return
      flushSync(() => applyFitZoom())
    })
    observer.observe(scroller)
    return () => {
      observer.disconnect()
    }
  }, [applyFitZoom])

  // 自适应按钮：只在信号变化后生效，挂载时的初始值不触发（保留已存缩放）。
  useEffect(() => {
    if (lastFitSignalRef.current === fitSignal) return
    lastFitSignalRef.current = fitSignal
    applyFitZoom()
  }, [fitSignal, applyFitZoom])

  // Ctrl/Cmd + 滚轮缩放视口，与 PDF 预览同一套语义：以光标为锚点，
  // 缩放后反向补偿滚动量，视口里的文档位置不跳动。React 的 onWheel 是
  // passive 监听，无法 preventDefault 阻止浏览器级缩放，这里用非 passive 原生监听。
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    const applyPendingZoom = () => {
      frameRef.current = null
      const base = zoomRef.current
      const next = Math.min(DOCX_ZOOM_MAX, Math.max(DOCX_ZOOM_MIN, Math.round((base + pendingStepsRef.current) * 100) / 100))
      pendingStepsRef.current = 0
      if (next === base || !pendingAnchorRef.current) return
      fitModeRef.current = false
      fitCorrectionPassesRef.current = 0
      pendingAnchorRef.current = { ...pendingAnchorRef.current, prevZoom: base }
      zoomRef.current = next
      setZoom(next)
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const bounds = scroller.getBoundingClientRect()
      pendingStepsRef.current += event.deltaY < 0 ? DOCX_ZOOM_STEP : -DOCX_ZOOM_STEP
      pendingAnchorRef.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top, prevZoom: zoomRef.current }
      frameRef.current ??= window.requestAnimationFrame(applyPendingZoom)
    }
    scroller.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      scroller.removeEventListener('wheel', onWheel)
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current)
    }
  }, [])

  // 缩放落到 DOM 后：先复核自适应是否仍有横向溢出并收回，再补滚动锚点。
  // biome-ignore lint/correctness/useExhaustiveDependencies: fitEpoch 是“重新复核溢出”的触发信号，effect 体无需引用。
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    if (fitCorrectionPassesRef.current > 0) {
      const overflow = scroller.scrollWidth - scroller.clientWidth
      if (overflow > 0) {
        // 按实测比例收回缩放（留 1px 余量），宽表格等超出纸面的内容也一并装进窗口。
        fitCorrectionPassesRef.current -= 1
        const ratio = Math.max((scroller.clientWidth - 1) / scroller.scrollWidth, 0.05)
        const corrected = Math.max(DOCX_ZOOM_MIN, Math.floor(zoom * ratio * 1000) / 1000)
        if (corrected < zoom) {
          zoomRef.current = corrected
          pendingAnchorRef.current = null
          setZoom(corrected)
          return
        }
      }
      fitCorrectionPassesRef.current = 0
    }
    const pending = pendingAnchorRef.current
    if (!pending) return
    pendingAnchorRef.current = null
    const ratio = zoom / pending.prevZoom
    scroller.scrollLeft = (scroller.scrollLeft + pending.x) * ratio - pending.x
    scroller.scrollTop = (scroller.scrollTop + pending.y) * ratio - pending.y
  }, [zoom, fitEpoch])

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey 仅作为强制重渲染信号。
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    // 文档（重新）渲染后总是自动贴合窗口，用户手动缩放后才退出跟随。
    fitModeRef.current = true
    setError(null)
    setIsLoading(true)

    void renderDocxIntoElement(docxData, canvas)
      .then((committed) => {
        // committed=false：本次渲染已被更新的请求（换文件/刷新）取代，由那一次负责收尾。
        if (cancelled || !committed) return
        setIsLoading(false)
        applyFitZoom()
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
  }, [docxData, relativePath, t, reloadKey, applyFitZoom])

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
