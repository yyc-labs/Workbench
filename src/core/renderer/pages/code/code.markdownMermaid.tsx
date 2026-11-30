import { LoaderCircle } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { useI18n } from '../../i18n'
import { clampWheelZoom, computeFitZoom, WHEEL_ZOOM_COMMIT_IDLE_MS, WHEEL_ZOOM_STEP } from '../../lib/computeFitZoom'
import { sanitizeMermaidSvgMarkup } from './code.markdownMermaid.sanitize'
import type { MarkdownStructuredBlockClickPayload, SourceLineDataProps } from './code.markdown'
import { shouldIgnoreStructuredBlockActivation } from './code.markdownStructuredBlocks'
import { createMermaidRenderConfig } from './code.markdownMermaid.config'
import { useMarkdownNearViewport } from './code.markdownVisibility'

const MARKDOWN_MERMAID_RENDER_ID_PREFIX = 'code-markdown-mermaid'
const MARKDOWN_MERMAID_THEME_VERSION = 3

type MermaidModule = typeof import('mermaid')

let mermaidModulePromise: Promise<MermaidModule> | null = null
const mermaidSvgMarkupCache = new Map<string, Promise<string>>()
let mermaidRenderQueue: Promise<void> = Promise.resolve()
let mermaidRenderSequence = 0

async function loadMermaid(): Promise<MermaidModule> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid')
  }
  return mermaidModulePromise
}

function cleanupMermaidRenderArtifacts(id: string): void {
  if (typeof document === 'undefined') return

  // Mermaid creates temporary nodes using both the requested id and d<id>.
  // Failed parses do not remove them, leaving the red "Syntax error in text"
  // SVG attached to document.body.
  for (const artifactId of [id, `d${id}`]) {
    document.getElementById(artifactId)?.remove()
  }
}

export async function renderMermaidDiagram(id: string, codeText: string, themeMode: 'light' | 'dark'): Promise<string> {
  const cacheKey = `${MARKDOWN_MERMAID_THEME_VERSION}\u0000${themeMode}\u0000${codeText}`
  const cached = mermaidSvgMarkupCache.get(cacheKey)
  if (cached) return cached

  const renderPromise = renderMermaidDiagramUncached(id, codeText, themeMode).catch((error: unknown) => {
    mermaidSvgMarkupCache.delete(cacheKey)
    throw error
  })
  mermaidSvgMarkupCache.set(cacheKey, renderPromise)
  return renderPromise
}

async function renderMermaidDiagramUncached(id: string, codeText: string, themeMode: 'light' | 'dark'): Promise<string> {
  // Mermaid keeps parser and DOM state in a module-level singleton. Serialize
  // initialize/render pairs so opening or searching a document with multiple
  // diagrams cannot interleave two renders and produce a false syntax error.
  const renderTask = mermaidRenderQueue.then(async () => {
    const mermaidModule = await loadMermaid()
    const mermaid = mermaidModule.default
    const renderId = `${id}-${++mermaidRenderSequence}`

    mermaid.initialize(createMermaidRenderConfig(themeMode))

    try {
      const { svg } = await mermaid.render(renderId, codeText)
      return sanitizeMermaidSvgMarkup(svg)
    } catch (error) {
      cleanupMermaidRenderArtifacts(renderId)
      throw error
    }
  })
  mermaidRenderQueue = renderTask.then(
    () => undefined,
    () => undefined,
  )
  return renderTask
}

type MermaidBlockProps = {
  codeText: string
  /** Inline wheel zoom + drag-to-scroll inside the markdown flow (disabled inside modal viewports that zoom themselves). */
  enableInlineZoom: boolean
  /** Right-click opens the structured preview modal (in-page previews only). */
  onStructuredBlockClick?: (payload: MarkdownStructuredBlockClickPayload) => void
  sourceLineProps?: SourceLineDataProps
  themeMode: 'light' | 'dark'
}

// Same engine constants as ZoomPanViewport/computeFitZoom: wheel frames only
// move a composited transform scale, and the CSS layout zoom is committed once
// per gesture, so the vector stays sharp and deep zoom (up to 32x) stays fluid.
const MERMAID_WHEEL_ZOOM_STEP = WHEEL_ZOOM_STEP
const MERMAID_DRAG_START_THRESHOLD_PX = 2

export function MermaidBlock({ codeText, enableInlineZoom, onStructuredBlockClick, sourceLineProps, themeMode }: MermaidBlockProps) {
  const { t } = useI18n()
  const diagramId = useId().replace(/:/g, '-')
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const diagramRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const badgeRef = useRef<HTMLDivElement | null>(null)
  const zoomRef = useRef(1)
  const committedZoomRef = useRef(1)
  const lastFitZoomRef = useRef(1)
  const offsetRef = useRef({ x: 0, y: 0 })
  const lastSuccessfulRenderKeyRef = useRef<string | null>(null)
  const [svgMarkup, setSvgMarkup] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isRendering, setIsRendering] = useState(false)
  // Heavy SVG injection waits until the block approaches its scroll/zoom
  // viewport (provider-rooted), so long documents never mount every diagram at
  // once; rendered markup is cached, later exposure is instant.
  const [visibilityRef, isNearViewport] = useMarkdownNearViewport<HTMLDivElement>()

  const canOpenStructuredPreview = Boolean(onStructuredBlockClick && sourceLineProps)
  // Right-click opens the structured preview modal; left click stays free for drag-panning.
  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!onStructuredBlockClick || !sourceLineProps) return
      if (shouldIgnoreStructuredBlockActivation(event.target, event.currentTarget)) return
      event.preventDefault()
      event.stopPropagation()
      onStructuredBlockClick({
        kind: 'mermaid',
        startLine: sourceLineProps['data-source-start-line'],
        endLine: sourceLineProps['data-source-end-line'],
      })
    },
    [onStructuredBlockClick, sourceLineProps],
  )

  useEffect(() => {
    let cancelled = false
    const renderKey = `${themeMode}\u0000${codeText}`

    if (!isNearViewport) {
      // Deferred: keep any previous markup, but do not queue a new render or
      // show the loading skeleton for blocks far outside the viewport.
      setIsRendering(false)
      return () => {
        cancelled = true
      }
    }

    setErrorMessage(null)
    setIsRendering(true)

    void renderMermaidDiagram(`${MARKDOWN_MERMAID_RENDER_ID_PREFIX}-${diagramId}`, codeText, themeMode)
      .then((svg) => {
        if (cancelled) return
        setSvgMarkup(svg)
        lastSuccessfulRenderKeyRef.current = renderKey
        setErrorMessage(null)
        setIsRendering(false)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (lastSuccessfulRenderKeyRef.current === renderKey) {
          setErrorMessage(null)
          setIsRendering(false)
          return
        }
        const message = error instanceof Error ? error.message : t('codeMarkdown.unknownRenderError')
        setSvgMarkup('')
        setErrorMessage(message)
        setIsRendering(false)
      })

    return () => {
      cancelled = true
    }
  }, [codeText, diagramId, isNearViewport, themeMode, t])

  useEffect(() => {
    if (!enableInlineZoom) return
    const wrap = wrapRef.current
    const diagram = diagramRef.current
    const canvas = canvasRef.current
    if (!wrap || !diagram || !canvas) return

    // Same engine as the structured preview modal (ZoomPanViewport): the svg
    // is laid out at its natural viewBox size inside an absolutely positioned
    // canvas, the initial zoom comes from computeFitZoom, wheel zoom anchors
    // at the cursor, and drag pans via translate3d. The canvas is out of flow
    // and the wrap height is frozen from the fitted size, so zooming can never
    // grow the surrounding page layout.
    const drag = { pointerId: -1, startX: 0, startY: 0, startOffset: { x: 0, y: 0 }, moved: false }
    let wheelViewportOrigin: { x: number; y: number } | null = null
    let wheelAnchor: { x: number; y: number } | null = null
    let animationFrame: number | null = null
    let wheelIdleTimer: number | null = null

    const applyTransform = () => {
      const zoom = zoomRef.current
      const committed = committedZoomRef.current
      // Two-phase like ZoomPanViewport: during a gesture only the composited
      // scale moves; the CSS layout zoom (and its re-raster) is committed once
      // the gesture idles. CSS zoom scales transform lengths too, so the
      // translate is divided back into local px (offset stays in viewport px).
      canvas.style.setProperty('zoom', String(committed))
      canvas.style.transform = `translate3d(${offsetRef.current.x / committed}px, ${offsetRef.current.y / committed}px, 0) scale(${zoom / committed})`
      // HUD: hidden at fit, visible once manually zoomed; dimmed+dash while the
      // composited (soft) scale is still pending its vector re-raster commit.
      const badge = badgeRef.current
      if (badge) {
        badge.textContent = `${Math.round(zoom * 100)}%`
        badge.classList.toggle('is-visible', zoom !== lastFitZoomRef.current)
        badge.classList.toggle('is-interaction-pending', zoom !== committed)
      }
    }

    const commitZoom = () => {
      if (zoomRef.current === committedZoomRef.current) return
      committedZoomRef.current = zoomRef.current
      applyTransform()
    }

    const scheduleTransform = () => {
      if (animationFrame !== null) return
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = null
        applyTransform()
      })
    }

    const readCanvasPaddings = (): { padX: number; padY: number } => {
      const canvasStyle = getComputedStyle(canvas)
      return {
        padX: Number.parseFloat(canvasStyle.paddingLeft) + Number.parseFloat(canvasStyle.paddingRight),
        padY: Number.parseFloat(canvasStyle.paddingTop) + Number.parseFloat(canvasStyle.paddingBottom),
      }
    }

    // Fit the svg (natural viewBox size) into the region width, like the
    // modal's initial fit. Raster upscaling is disallowed the same way: the
    // fit never grows past 100% for small diagrams.
    const fitDiagram = () => {
      const svg = canvas.querySelector<SVGGraphicsElement>('svg')
      if (!svg) return
      const { padX, padY } = readCanvasPaddings()
      const [, , viewBoxWidth, viewBoxHeight] = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number)
      if (Number.isFinite(viewBoxWidth) && Number.isFinite(viewBoxHeight) && viewBoxWidth > 0 && viewBoxHeight > 0) {
        svg.style.setProperty('width', `${viewBoxWidth}px`)
        svg.style.setProperty('height', `${viewBoxHeight}px`)
        const fitZoom = computeFitZoom({
          viewportWidth: Math.max(0, wrap.clientWidth - padX),
          viewportHeight: viewBoxHeight,
          contentWidth: viewBoxWidth,
          contentHeight: viewBoxHeight,
          allowUpscale: false,
        })
        zoomRef.current = fitZoom
        committedZoomRef.current = fitZoom
        lastFitZoomRef.current = fitZoom
        offsetRef.current = { x: 0, y: 0 }
        wrap.style.height = `${viewBoxHeight * fitZoom + padY}px`
        applyTransform()
        return
      }
      // Fallback without a viewBox: keep the CSS-fitted svg at 100%.
      const naturalHeight = svg.getBoundingClientRect().height + padY
      zoomRef.current = 1
      committedZoomRef.current = 1
      lastFitZoomRef.current = 1
      offsetRef.current = { x: 0, y: 0 }
      if (naturalHeight > 0) wrap.style.height = `${naturalHeight}px`
      applyTransform()
    }

    const finishWheelInteraction = () => {
      wheelIdleTimer = null
      wheelViewportOrigin = null
      wheelAnchor = null
      commitZoom()
    }

    const onWheel = (event: WheelEvent) => {
      // Inline zoom requires Ctrl (⌘ on macOS) + wheel; a plain wheel keeps
      // scrolling the page. Ctrl+wheel is also the browser page-zoom gesture,
      // so it always needs preventDefault once accepted.
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      if (drag.pointerId !== -1) return
      if (!wheelViewportOrigin) {
        const bounds = wrap.getBoundingClientRect()
        wheelViewportOrigin = { x: bounds.left + wrap.clientLeft, y: bounds.top + wrap.clientTop }
        wheelAnchor = { x: event.clientX - wheelViewportOrigin.x, y: event.clientY - wheelViewportOrigin.y }
      }
      if (wheelIdleTimer !== null) window.clearTimeout(wheelIdleTimer)
      wheelIdleTimer = window.setTimeout(finishWheelInteraction, WHEEL_ZOOM_COMMIT_IDLE_MS)
      const cursor = wheelAnchor ?? { x: event.clientX - wheelViewportOrigin.x, y: event.clientY - wheelViewportOrigin.y }
      const currentZoom = zoomRef.current
      const nextZoom = clampWheelZoom(currentZoom * MERMAID_WHEEL_ZOOM_STEP ** -event.deltaY)
      if (nextZoom === currentZoom) return
      const scale = nextZoom / currentZoom
      zoomRef.current = nextZoom
      const offset = offsetRef.current
      offsetRef.current = { x: cursor.x - (cursor.x - offset.x) * scale, y: cursor.y - (cursor.y - offset.y) * scale }
      scheduleTransform()
    }

    const onPointerDown = (event: PointerEvent) => {
      // Hold Ctrl to keep native text selection instead of drag-panning.
      if (event.button !== 0 || event.ctrlKey) return
      event.preventDefault()
      drag.pointerId = event.pointerId
      drag.startX = event.clientX
      drag.startY = event.clientY
      drag.startOffset = { ...offsetRef.current }
      drag.moved = false
      wrap.setPointerCapture(event.pointerId)
      wrap.classList.add('is-panning')
    }

    const onPointerMove = (event: PointerEvent) => {
      if (drag.pointerId !== event.pointerId) return
      const deltaX = event.clientX - drag.startX
      const deltaY = event.clientY - drag.startY
      if (!drag.moved && Math.abs(deltaX) <= MERMAID_DRAG_START_THRESHOLD_PX && Math.abs(deltaY) <= MERMAID_DRAG_START_THRESHOLD_PX) return
      drag.moved = true
      offsetRef.current = { x: drag.startOffset.x + deltaX, y: drag.startOffset.y + deltaY }
      scheduleTransform()
    }

    const finishPointer = (event: PointerEvent) => {
      if (drag.pointerId !== event.pointerId) return
      drag.pointerId = -1
      wrap.classList.remove('is-panning')
      if (wrap.hasPointerCapture(event.pointerId)) wrap.releasePointerCapture(event.pointerId)
    }

    // A drag must not trigger the surrounding markdown click behavior.
    const onClickCapture = (event: MouseEvent) => {
      if (!drag.moved) return
      drag.moved = false
      event.preventDefault()
      event.stopPropagation()
    }

    // Refit on viewport resizes, but never fight the user's manual zoom
    // (same guard as the modal viewport).
    const resizeObserver = new ResizeObserver(() => {
      if (zoomRef.current !== lastFitZoomRef.current) return
      fitDiagram()
    })
    resizeObserver.observe(wrap)
    fitDiagram()

    wrap.addEventListener('wheel', onWheel, { passive: false })
    wrap.addEventListener('pointerdown', onPointerDown)
    wrap.addEventListener('pointermove', onPointerMove)
    wrap.addEventListener('pointerup', finishPointer)
    wrap.addEventListener('pointercancel', finishPointer)
    wrap.addEventListener('lostpointercapture', finishPointer)
    wrap.addEventListener('click', onClickCapture, true)
    return () => {
      resizeObserver.disconnect()
      wrap.removeEventListener('wheel', onWheel)
      wrap.removeEventListener('pointerdown', onPointerDown)
      wrap.removeEventListener('pointermove', onPointerMove)
      wrap.removeEventListener('pointerup', finishPointer)
      wrap.removeEventListener('pointercancel', finishPointer)
      wrap.removeEventListener('lostpointercapture', finishPointer)
      wrap.removeEventListener('click', onClickCapture, true)
      wrap.classList.remove('is-panning')
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame)
      if (wheelIdleTimer !== null) window.clearTimeout(wheelIdleTimer)
      const svg = canvas.querySelector<SVGGraphicsElement>('svg')
      svg?.style.removeProperty('width')
      svg?.style.removeProperty('height')
      zoomRef.current = 1
      committedZoomRef.current = 1
      lastFitZoomRef.current = 1
      offsetRef.current = { x: 0, y: 0 }
      canvas.style.removeProperty('zoom')
      canvas.style.removeProperty('transform')
      wrap.style.removeProperty('height')
    }
  }, [enableInlineZoom, svgMarkup])

  const wrapClassName = ['code-markdown-mermaid-wrap', enableInlineZoom ? 'code-markdown-mermaid-wrap--zoomable' : ''].filter(Boolean).join(' ')

  return (
    <div
      ref={(node) => {
        wrapRef.current = node
        visibilityRef(node)
      }}
      className={wrapClassName}
      title={canOpenStructuredPreview ? t('codeMarkdown.mermaidContextExpand') : undefined}
      onContextMenu={canOpenStructuredPreview ? handleContextMenu : undefined}
      {...sourceLineProps}
    >
      {svgMarkup ? (
        <div ref={diagramRef} className="code-markdown-mermaid-diagram">
          <div ref={canvasRef} className="code-markdown-mermaid-canvas" dangerouslySetInnerHTML={{ __html: svgMarkup }} />
        </div>
      ) : isRendering ? (
        <div className="code-markdown-mermaid-loading" role="status">
          <LoaderCircle className="h-4 w-4 animate-spin" />
          <span>{t('codeMarkdown.rendering')}</span>
        </div>
      ) : isNearViewport ? (
        <pre className="code-markdown-plain-block">
          <code className="language-mermaid">{codeText}</code>
        </pre>
      ) : (
        <div aria-busy className="code-markdown-visibility-placeholder" />
      )}
      {errorMessage && (
        <div className="code-markdown-mermaid-error" title={errorMessage}>
          {errorMessage}
        </div>
      )}
      {enableInlineZoom && <div ref={badgeRef} aria-hidden className="code-markdown-mermaid-zoom-badge" />}
    </div>
  )
}
