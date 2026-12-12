import { type MutableRefObject, type ReactNode, type Ref, useCallback, useEffect, useRef } from 'react'
import { clampWheelZoom, computeFitZoom, WHEEL_ZOOM_COMMIT_IDLE_MS } from '../lib/computeFitZoom'
import { isSvgImageSrc } from '../lib/svgImageIntrinsicSize'

/** 命令式视口入口：给需要「适应窗口 / 还原缩放 / 定位某个节点」的宿主 Viewer 使用。 */
export type ZoomPanViewportController = {
  fitToContent: () => void
  resetZoom: () => void
  focusElement: (target: Element | null) => void
  /** 以视口中心为锚点做一次离散缩放（工具栏 +/- 按钮），倍率夹在与滚轮同一区间。 */
  zoomBy: (factor: number) => void
}

type ZoomPanViewportProps = {
  captureTargetRef?: Ref<HTMLDivElement>
  children: ReactNode
  /** Exposes the viewport element so children can root an IntersectionObserver on it (lazy block rendering). */
  viewportElementRef?: MutableRefObject<HTMLDivElement | null>
  /** 视口命令句柄；挂载时写入，卸载时置空。 */
  controllerRef?: MutableRefObject<ZoomPanViewportController | null>
  /** 倍率变化回调（百分比整数），供外部工具栏显示，内部角标不再需要时也可用。 */
  onZoomChange?: (percent: number) => void
  resetKey: string
}

// Two-phase zoom: during a gesture the canvas keeps its committed layout zoom
// and only a composited `transform: scale()` changes (no layout, no raster of
// the whole tree per frame). Once the gesture idles we commit the target zoom
// into the CSS `zoom` property once, so SVG/text re-rasterize sharp at the
// final size. `offset` is always in viewport px; CSS zoom scales the canvas
// local coordinate space (transform lengths included), so translate values are
// divided back into local px and the temporary scale sits between them.
function applyCanvasTransform(canvas: HTMLDivElement | null, committedZoom: number, zoom: number, offset: { x: number; y: number }): void {
  if (!canvas) return
  canvas.style.setProperty('zoom', String(committedZoom))
  canvas.style.transform = `translate3d(${offset.x / committedZoom}px, ${offset.y / committedZoom}px, 0) scale(${zoom / committedZoom})`
}

// Inline `<svg>` with a percentage width (mermaid renders `width="100%"`) has
// no intrinsic size. Inside this canvas every ancestor sizes itself with
// `width: max-content`, so the percentage resolves against an indefinite width
// and Chromium collapses the whole chain to 0x0 (raster `<img>` is unaffected
// because it has intrinsic pixel dimensions). Give viewBox-based svgs a
// definite px size before measuring, same strategy as MermaidBlock's fit.
function sizeSvgsFromViewBox(canvas: HTMLDivElement): void {
  canvas.querySelectorAll<SVGSVGElement>('svg').forEach((svg) => {
    if (svg.style.width && svg.style.height) return
    const [, , viewBoxWidth, viewBoxHeight] = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number)
    if (!Number.isFinite(viewBoxWidth) || !Number.isFinite(viewBoxHeight) || viewBoxWidth <= 0 || viewBoxHeight <= 0) return
    svg.style.setProperty('width', `${viewBoxWidth}px`)
    svg.style.setProperty('height', `${viewBoxHeight}px`)
  })
}

// Vector content is either an inline `<svg>` (mermaid) or an svg delivered
// through `<img>` (svg files in the file viewer, `![](x.svg)` in markdown).
// The img case has no reliable intrinsic px either (percentage-rooted svgs
// fall back to a small natural size), so the fit must be allowed to upscale
// it — layout zoom keeps the vector sharp.
function hasVectorContent(canvas: HTMLDivElement): boolean {
  if (canvas.querySelector('svg')) return true
  return Array.from(canvas.querySelectorAll('img')).some((img) => isSvgImageSrc(img.currentSrc || img.getAttribute('src') || ''))
}

export function ZoomPanViewport({ captureTargetRef, children, viewportElementRef, controllerRef, onZoomChange, resetKey }: ZoomPanViewportProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const badgeRef = useRef<HTMLDivElement | null>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const onZoomChangeRef = useRef(onZoomChange)

  useEffect(() => {
    onZoomChangeRef.current = onZoomChange
  }, [onZoomChange])
  const zoomRef = useRef(1)
  const committedZoomRef = useRef(1)
  const lastFitZoomRef = useRef(1)
  /** 用户是否自己平移/缩放/还原过；一旦动过，自动 refit 就不该再改画面。 */
  const userAdjustedRef = useRef(false)
  const offsetRef = useRef({ x: 0, y: 0 })
  const dragRef = useRef<{
    pointerId: number
    startPointer: { x: number; y: number }
    startOffset: { x: number; y: number }
    viewportOrigin: { x: number; y: number }
    moved: boolean
  } | null>(null)
  const didDragRef = useRef(false)
  const animationFrameRef = useRef<number | null>(null)
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null)
  const wheelIdleTimerRef = useRef<number | null>(null)

  // Imperative corner badge: shows the effective zoom percentage, dims while a
  // composited (still soft) scale is pending, and restores once the layout-zoom
  // commit has re-rasterized the vector content sharply.
  const syncZoomBadge = useCallback(() => {
    onZoomChangeRef.current?.(Math.round(zoomRef.current * 100))
    const badge = badgeRef.current
    if (!badge) return
    badge.textContent = `${Math.round(zoomRef.current * 100)}%`
    badge.classList.toggle('is-interaction-pending', zoomRef.current !== committedZoomRef.current)
  }, [])

  useEffect(() => {
    void resetKey
    didDragRef.current = false

    const viewport = viewportRef.current
    const canvas = canvasRef.current
    if (!viewport || !canvas) {
      zoomRef.current = 1
      committedZoomRef.current = 1
      lastFitZoomRef.current = 1
      offsetRef.current = { x: 0, y: 0 }
      applyCanvasTransform(canvas, 1, 1, offsetRef.current)
      syncZoomBadge()
      return
    }

    const fitContent = () => {
      sizeSvgsFromViewBox(canvas)
      // Layout zoom 会污染测量：zoom ≠ 1 时 padding/百分比在重排中按分数
      // 像素取整，capture/canvas 的 scrollWidth/offsetHeight 随 zoom 漂移
      // （例如 capture 的 padding 被放大取整后"超出"画布原始高度），于是
      // fit → 重排 → 再测量得到不同结果 → zoom 在两个值之间来回冲突。
      // 测量前把 zoom 归一，测得的是 zoom 无关的 local 尺寸，反馈环断开。
      canvas.style.setProperty('zoom', '1')
      const viewportWidth = viewport.clientWidth
      const viewportHeight = viewport.clientHeight
      const contentWidth = canvas.scrollWidth
      const contentHeight = canvas.scrollHeight
      if (viewportWidth <= 0 || viewportHeight <= 0 || contentWidth <= 0 || contentHeight <= 0) return

      // Derive the zoom from the actual measured content instead of a fixed
      // value: vector diagrams (svg) may grow past 100% to fill the viewport,
      // raster content stays at or below 100% to avoid blur.
      const nextZoom = computeFitZoom({
        viewportWidth,
        viewportHeight,
        contentWidth,
        contentHeight,
        allowUpscale: hasVectorContent(canvas),
      })
      zoomRef.current = nextZoom
      committedZoomRef.current = nextZoom
      lastFitZoomRef.current = nextZoom
      offsetRef.current = {
        x: (viewportWidth - canvas.offsetWidth * nextZoom) / 2,
        y: (viewportHeight - canvas.offsetHeight * nextZoom) / 2,
      }
      applyCanvasTransform(canvas, nextZoom, nextZoom, offsetRef.current)
      syncZoomBadge()
      userAdjustedRef.current = false
    }
    fitRef.current = fitContent

    const animationFrame = window.requestAnimationFrame(fitContent)
    // 内容长高（异步渲染、模块重载）时补一次 fit，前提是用户没有自己动过视口。
    const contentResizeObserver = new ResizeObserver(() => {
      if (userAdjustedRef.current) return
      if (zoomRef.current !== lastFitZoomRef.current) return
      fitContent()
    })
    contentResizeObserver.observe(canvas)

    // 视口改尺寸（拖分栏、全屏）不重新 fit：那会把 zoom 和位置一起吸回正中，
    // 覆盖用户挑好的画面。只把中心位移补上，画面相对视口中心保持不动。
    let lastViewportWidth = viewport.clientWidth
    let lastViewportHeight = viewport.clientHeight
    const viewportResizeObserver = new ResizeObserver(() => {
      const nextWidth = viewport.clientWidth
      const nextHeight = viewport.clientHeight
      const deltaX = (nextWidth - lastViewportWidth) / 2
      const deltaY = (nextHeight - lastViewportHeight) / 2
      lastViewportWidth = nextWidth
      lastViewportHeight = nextHeight
      if (deltaX === 0 && deltaY === 0) return
      offsetRef.current = { x: offsetRef.current.x + deltaX, y: offsetRef.current.y + deltaY }
      applyCanvasTransform(canvas, committedZoomRef.current, zoomRef.current, offsetRef.current)
    })
    viewportResizeObserver.observe(viewport)

    return () => {
      window.cancelAnimationFrame(animationFrame)
      contentResizeObserver.disconnect()
      viewportResizeObserver.disconnect()
    }
  }, [resetKey, syncZoomBadge])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    let wheelViewportOrigin: { x: number; y: number } | null = null
    let wheelAnchor: { x: number; y: number } | null = null

    const consumePendingPointer = () => {
      const pendingPointer = pendingPointerRef.current
      const drag = dragRef.current
      if (!pendingPointer || !drag) return
      const deltaX = pendingPointer.x - drag.startPointer.x
      const deltaY = pendingPointer.y - drag.startPointer.y
      const moved = drag.moved || Math.abs(deltaX) > 1 || Math.abs(deltaY) > 1
      drag.moved = moved
      didDragRef.current = moved
      if (moved) userAdjustedRef.current = true
      offsetRef.current = { x: drag.startOffset.x + deltaX, y: drag.startOffset.y + deltaY }
      pendingPointerRef.current = null
    }

    const scheduleTransform = () => {
      if (animationFrameRef.current !== null) return
      animationFrameRef.current = window.requestAnimationFrame(() => {
        animationFrameRef.current = null
        consumePendingPointer()
        applyCanvasTransform(canvasRef.current, committedZoomRef.current, zoomRef.current, offsetRef.current)
        syncZoomBadge()
      })
    }

    // One layout commit per gesture: fold the target zoom into the CSS zoom
    // property and drop the temporary composited scale, re-rasterizing vector
    // content sharply at the final size. Offsets are viewport px and stay
    // continuous across the swap (both mappings resolve to zoom·p + offset).
    const commitZoom = () => {
      if (zoomRef.current === committedZoomRef.current) return
      committedZoomRef.current = zoomRef.current
      applyCanvasTransform(canvasRef.current, committedZoomRef.current, zoomRef.current, offsetRef.current)
      syncZoomBadge()
    }

    const finishWheelInteraction = () => {
      wheelIdleTimerRef.current = null
      wheelViewportOrigin = null
      wheelAnchor = null
      commitZoom()
    }

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (dragRef.current) return
      consumePendingPointer()
      if (!wheelViewportOrigin) {
        const bounds = viewport.getBoundingClientRect()
        wheelViewportOrigin = { x: bounds.left + viewport.clientLeft, y: bounds.top + viewport.clientTop }
        wheelAnchor = { x: event.clientX - wheelViewportOrigin.x, y: event.clientY - wheelViewportOrigin.y }
      }
      if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current)
      wheelIdleTimerRef.current = window.setTimeout(finishWheelInteraction, WHEEL_ZOOM_COMMIT_IDLE_MS)
      const cursor = wheelAnchor ?? { x: event.clientX - wheelViewportOrigin.x, y: event.clientY - wheelViewportOrigin.y }
      const currentZoom = zoomRef.current
      // Gesture frames only touch transform (composited scale); the layout
      // zoom commit happens once on idle, so the wheel stays fluid up to 32x.
      const nextZoom = clampWheelZoom(currentZoom * 1.0015 ** -event.deltaY)
      const scale = nextZoom / currentZoom
      zoomRef.current = nextZoom
      userAdjustedRef.current = true
      offsetRef.current = { x: cursor.x - (cursor.x - offsetRef.current.x) * scale, y: cursor.y - (cursor.y - offsetRef.current.y) * scale }
      scheduleTransform()
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      // Ctrl + left button opts into native text selection instead of panning.
      if (event.ctrlKey) return
      event.preventDefault()
      if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current)
      finishWheelInteraction()
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }
      commitZoom()
      const bounds = viewport.getBoundingClientRect()
      const viewportOrigin = { x: bounds.left + viewport.clientLeft, y: bounds.top + viewport.clientTop }
      const pointerPosition = { x: event.clientX - viewportOrigin.x, y: event.clientY - viewportOrigin.y }
      viewport.setPointerCapture(event.pointerId)
      viewport.classList.add('is-panning')
      didDragRef.current = false
      dragRef.current = {
        pointerId: event.pointerId,
        startPointer: pointerPosition,
        startOffset: offsetRef.current,
        viewportOrigin,
        moved: false,
      }
    }

    const updatePendingPointer = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const coalescedEvents = event.getCoalescedEvents?.()
      const pointerEvent = coalescedEvents?.[coalescedEvents.length - 1] ?? event
      const pointerPosition = { x: pointerEvent.clientX - drag.viewportOrigin.x, y: pointerEvent.clientY - drag.viewportOrigin.y }
      pendingPointerRef.current = pointerPosition
      scheduleTransform()
    }
    const updatePendingPointerListener: EventListener = (event) => updatePendingPointer(event as PointerEvent)

    const supportsPointerRawUpdate = 'onpointerrawupdate' in window

    const onPointerUp = (event: PointerEvent) => {
      if (dragRef.current?.pointerId !== event.pointerId) return
      consumePendingPointer()
      dragRef.current = null
      viewport.classList.remove('is-panning')
      if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId)
    }

    const onClickCapture = (event: MouseEvent) => {
      if (!didDragRef.current) return
      event.preventDefault()
      event.stopPropagation()
      didDragRef.current = false
    }

    // Hold Ctrl to switch the viewport into text-selection mode: the cursor
    // hint changes and pointer events stay native so the user can select text.
    const setTextSelectMode = (enabled: boolean) => {
      viewport.classList.toggle('is-text-select-mode', enabled)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Control') setTextSelectMode(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Control') setTextSelectMode(false)
    }
    const onWindowBlur = () => setTextSelectMode(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onWindowBlur)

    viewport.addEventListener('wheel', onWheel, { passive: false })
    viewport.addEventListener('pointerdown', onPointerDown)
    viewport.addEventListener(supportsPointerRawUpdate ? 'pointerrawupdate' : 'pointermove', updatePendingPointerListener)
    viewport.addEventListener('pointerup', onPointerUp)
    viewport.addEventListener('pointercancel', onPointerUp)
    viewport.addEventListener('lostpointercapture', onPointerUp)
    viewport.addEventListener('click', onClickCapture, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onWindowBlur)
      viewport.classList.remove('is-text-select-mode')
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('pointerdown', onPointerDown)
      viewport.removeEventListener(supportsPointerRawUpdate ? 'pointerrawupdate' : 'pointermove', updatePendingPointerListener)
      viewport.removeEventListener('pointerup', onPointerUp)
      viewport.removeEventListener('pointercancel', onPointerUp)
      viewport.removeEventListener('lostpointercapture', onPointerUp)
      viewport.removeEventListener('click', onClickCapture, true)
      viewport.classList.remove('is-panning')
      if (wheelIdleTimerRef.current !== null) window.clearTimeout(wheelIdleTimerRef.current)
      if (animationFrameRef.current !== null) window.cancelAnimationFrame(animationFrameRef.current)
    }
  }, [syncZoomBadge])

  // Imperative handles for hosts that expose their own toolbar buttons (fit /
  // reset / jump to a node) instead of reimplementing the zoom math.
  const fitToContent = useCallback(() => fitRef.current?.(), [])

  const resetZoom = useCallback(() => {
    const viewport = viewportRef.current
    const canvas = canvasRef.current
    if (!viewport || !canvas) return
    canvas.style.setProperty('zoom', '1')
    zoomRef.current = 1
    committedZoomRef.current = 1
    lastFitZoomRef.current = 1
    offsetRef.current = { x: (viewport.clientWidth - canvas.offsetWidth) / 2, y: (viewport.clientHeight - canvas.offsetHeight) / 2 }
    applyCanvasTransform(canvas, 1, 1, offsetRef.current)
    // 显式选了 100%，就别让后续内容长高把画面又吸回 fit。
    userAdjustedRef.current = true
    syncZoomBadge()
  }, [syncZoomBadge])

  // Pan keeps the current zoom: the offset lives in viewport px, so the delta
  // between viewport center and the node center can be added directly.
  const focusElement = useCallback(
    (target: Element | null) => {
      const viewport = viewportRef.current
      const canvas = canvasRef.current
      if (!viewport || !canvas || !target) return
      const viewportBounds = viewport.getBoundingClientRect()
      const targetBounds = target.getBoundingClientRect()
      offsetRef.current = {
        x: offsetRef.current.x + viewportBounds.left + viewportBounds.width / 2 - targetBounds.left - targetBounds.width / 2,
        y: offsetRef.current.y + viewportBounds.top + viewportBounds.height / 2 - targetBounds.top - targetBounds.height / 2,
      }
      applyCanvasTransform(canvas, committedZoomRef.current, zoomRef.current, offsetRef.current)
      syncZoomBadge()
    },
    [syncZoomBadge],
  )

  // 离散缩放（工具栏 +/-）：锚定视口中心，一步到位写入 layout zoom；视口
  // 尺寸变化只做位移补偿，不会再把画面吸回 fit。
  const zoomBy = useCallback(
    (factor: number) => {
      const viewport = viewportRef.current
      const canvas = canvasRef.current
      if (!viewport || !canvas) return
      const nextZoom = clampWheelZoom(zoomRef.current * factor)
      if (nextZoom === zoomRef.current) return
      const anchor = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }
      const scale = nextZoom / zoomRef.current
      zoomRef.current = nextZoom
      committedZoomRef.current = nextZoom
      offsetRef.current = {
        x: anchor.x - (anchor.x - offsetRef.current.x) * scale,
        y: anchor.y - (anchor.y - offsetRef.current.y) * scale,
      }
      userAdjustedRef.current = true
      applyCanvasTransform(canvas, nextZoom, nextZoom, offsetRef.current)
      syncZoomBadge()
    },
    [syncZoomBadge],
  )

  useEffect(() => {
    if (!controllerRef) return
    controllerRef.current = { fitToContent, resetZoom, focusElement, zoomBy }
    return () => {
      controllerRef.current = null
    }
  }, [controllerRef, fitToContent, resetZoom, focusElement, zoomBy])

  return (
    <div
      ref={(element) => {
        viewportRef.current = element
        if (viewportElementRef) {
          viewportElementRef.current = element
        }
        if (typeof captureTargetRef === 'function') {
          captureTargetRef(element)
        } else if (captureTargetRef) {
          ;(captureTargetRef as MutableRefObject<HTMLDivElement | null>).current = element
        }
      }}
      className="transcript-preview-zoom-viewport min-h-0 flex-1 overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-background-subtle)]"
      style={{ touchAction: 'none' }}
    >
      <div ref={canvasRef} className="transcript-preview-zoom-canvas">
        {children}
      </div>
      <div ref={badgeRef} aria-hidden className="transcript-preview-zoom-badge" />
    </div>
  )
}
