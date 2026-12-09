import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { clampWheelZoom, computeFitZoom } from '../markdown/zoom'

/**
 * 缩放 / 漫游视口（移植自桌面 `components/ZoomPanViewport` 的交互口径，针对触屏重写）。
 *
 * 与桌面的差异：
 * - 触屏：单指拖动平移，双指捏合缩放（锚点跟随两指中点），双击复位到「适应」；
 * - 桌面上的 Ctrl+滚轮缩放、拖拽平移保留，方便以后桌面直接复用；
 * - 只用 `transform` 做缩放（不做 CSS `zoom` 的两段式提交）：手机上图片居多，
 *   矢量内容 transform 同样清晰，而 `zoom` 在部分 Android WebView 版本上不可用。
 */
export type ZoomPanViewportProps = {
  children: ReactNode
  /** 变化时重新计算「适应」缩放（换文件/刷新）。 */
  resetKey: string
  /** 位图内容不允许放大到 100% 以上，避免糊掉；矢量内容允许铺满。 */
  allowUpscale?: boolean
  className?: string
}

type Point = { x: number; y: number }

const DOUBLE_TAP_MS = 280
const DRAG_START_THRESHOLD_PX = 2

function readContentSize(canvas: HTMLElement): { width: number; height: number } {
  // 位图 <img> 的 layout 尺寸受容器影响，优先用 naturalWidth 取真实像素尺寸。
  const image = canvas.querySelector('img')
  if (image && image.naturalWidth > 0 && image.naturalHeight > 0) {
    return { width: image.naturalWidth, height: image.naturalHeight }
  }
  return { width: canvas.scrollWidth, height: canvas.scrollHeight }
}

export function ZoomPanViewport({ children, resetKey, allowUpscale = false, className }: ZoomPanViewportProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef(1)
  const offsetRef = useRef<Point>({ x: 0, y: 0 })
  const pointersRef = useRef(new Map<number, Point>())
  const dragRef = useRef<{ pointerId: number; start: Point; startOffset: Point; moved: boolean; startAt: number } | null>(null)
  const pinchRef = useRef<{ startDistance: number; startZoom: number; anchor: Point } | null>(null)
  const [zoomLabel, setZoomLabel] = useState(1)

  const applyTransform = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.style.transform = `translate3d(${offsetRef.current.x}px, ${offsetRef.current.y}px, 0) scale(${zoomRef.current})`
    setZoomLabel(zoomRef.current)
  }, [])

  const fit = useCallback(() => {
    const viewport = viewportRef.current
    const canvas = canvasRef.current
    if (!viewport || !canvas) return
    const content = readContentSize(canvas)
    const zoom = computeFitZoom({
      viewportWidth: viewport.clientWidth,
      viewportHeight: viewport.clientHeight,
      contentWidth: content.width,
      contentHeight: content.height,
      allowUpscale,
    })
    zoomRef.current = zoom
    // 内容小于视口时居中：偏移取剩余空间的一半。
    offsetRef.current = {
      x: Math.max(0, (viewport.clientWidth - content.width * zoom) / 2),
      y: Math.max(0, (viewport.clientHeight - content.height * zoom) / 2),
    }
    applyTransform()
  }, [allowUpscale, applyTransform])

  // 换文件 / 刷新 / 尺寸变化都回到「适应」；content 变化（异步图片加载完）也要重新 fit。
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey 是重新适应的显式触发信号
  useEffect(() => {
    zoomRef.current = 1
    offsetRef.current = { x: 0, y: 0 }
    fit()
  }, [resetKey, fit])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const observer = new ResizeObserver(() => {
      // 用户手动缩放过就不再抢回焦点，只在「刚好是 fit 状态」时跟随尺寸。
      fit()
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [fit])

  const zoomAt = useCallback(
    (nextZoomRaw: number, anchor: Point) => {
      const nextZoom = clampWheelZoom(nextZoomRaw)
      const current = zoomRef.current
      if (nextZoom === current) return
      const scale = nextZoom / current
      const offset = offsetRef.current
      offsetRef.current = { x: anchor.x - (anchor.x - offset.x) * scale, y: anchor.y - (anchor.y - offset.y) * scale }
      zoomRef.current = nextZoom
      applyTransform()
    },
    [applyTransform],
  )

  const centerPoint = useCallback((): Point => {
    const viewport = viewportRef.current
    if (!viewport) return { x: 0, y: 0 }
    return { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }
  }, [])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return

    const onWheel = (event: WheelEvent) => {
      // 与桌面一致：只有 Ctrl/⌘ + 滚轮才缩放，普通滚轮留给页面滚动。
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      const bounds = viewport.getBoundingClientRect()
      zoomAt(zoomRef.current * 1.0015 ** -event.deltaY, { x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    }

    const pointerPoint = (event: PointerEvent): Point => {
      const bounds = viewport.getBoundingClientRect()
      return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const point = pointerPoint(event)
      pointersRef.current.set(event.pointerId, point)
      if (pointersRef.current.size === 1) {
        dragRef.current = { pointerId: event.pointerId, start: point, startOffset: { ...offsetRef.current }, moved: false, startAt: Date.now() }
        viewport.setPointerCapture(event.pointerId)
        return
      }
      if (pointersRef.current.size === 2) {
        const [first, second] = [...pointersRef.current.values()]
        dragRef.current = null
        pinchRef.current = {
          startDistance: Math.hypot(first.x - second.x, first.y - second.y),
          startZoom: zoomRef.current,
          anchor: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
        }
      }
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!pointersRef.current.has(event.pointerId)) return
      const point = pointerPoint(event)
      pointersRef.current.set(event.pointerId, point)

      const pinch = pinchRef.current
      if (pinch && pointersRef.current.size >= 2) {
        const [first, second] = [...pointersRef.current.values()]
        const distance = Math.hypot(first.x - second.x, first.y - second.y)
        if (pinch.startDistance > 0) zoomAt((pinch.startZoom * distance) / pinch.startDistance, pinch.anchor)
        return
      }

      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const deltaX = point.x - drag.start.x
      const deltaY = point.y - drag.start.y
      if (!drag.moved && Math.abs(deltaX) <= DRAG_START_THRESHOLD_PX && Math.abs(deltaY) <= DRAG_START_THRESHOLD_PX) return
      drag.moved = true
      offsetRef.current = { x: drag.startOffset.x + deltaX, y: drag.startOffset.y + deltaY }
      applyTransform()
    }

    const finishPointer = (event: PointerEvent) => {
      const wasSinglePointer = pointersRef.current.size === 1
      pointersRef.current.delete(event.pointerId)
      if (pointersRef.current.size < 2) pinchRef.current = null
      if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId)

      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      dragRef.current = null
      // 快速双击（触屏双点）复位到「适应」：手机上比找按钮可靠。
      if (!drag.moved && wasSinglePointer && Date.now() - drag.startAt <= DOUBLE_TAP_MS) {
        fit()
      }
    }

    viewport.addEventListener('wheel', onWheel, { passive: false })
    viewport.addEventListener('pointerdown', onPointerDown)
    viewport.addEventListener('pointermove', onPointerMove)
    viewport.addEventListener('pointerup', finishPointer)
    viewport.addEventListener('pointercancel', finishPointer)
    viewport.addEventListener('lostpointercapture', finishPointer)
    return () => {
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('pointerdown', onPointerDown)
      viewport.removeEventListener('pointermove', onPointerMove)
      viewport.removeEventListener('pointerup', finishPointer)
      viewport.removeEventListener('pointercancel', finishPointer)
      viewport.removeEventListener('lostpointercapture', finishPointer)
    }
  }, [applyTransform, fit, zoomAt])

  return (
    <div ref={viewportRef} className={className ? `fpv-zoom-viewport ${className}` : 'fpv-zoom-viewport'}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 手势表面（拖动/捏合/双击复位），交互主体是父层原生指针监听器，无可聚焦控件语义 */}
      <div ref={canvasRef} className="fpv-zoom-canvas" onDoubleClick={() => fit()}>
        {children}
      </div>
      <div className="fpv-zoom-hud">
        <button type="button" className="fpv-zoom-btn" onClick={() => zoomAt(zoomRef.current / 1.4, centerPoint())} aria-label="缩小">
          −
        </button>
        <span className="fpv-zoom-value">{Math.round(zoomLabel * 100)}%</span>
        <button type="button" className="fpv-zoom-btn" onClick={() => zoomAt(zoomRef.current * 1.4, centerPoint())} aria-label="放大">
          +
        </button>
        <button type="button" className="fpv-zoom-btn" onClick={fit} aria-label="适应">
          ⤢
        </button>
      </div>
    </div>
  )
}
