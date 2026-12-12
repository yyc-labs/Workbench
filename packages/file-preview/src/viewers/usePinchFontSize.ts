import { type RefObject, useEffect, useRef } from 'react'
import { PREVIEW_FONT_SIZE_DEFAULT, PREVIEW_FONT_SIZE_MAX, PREVIEW_FONT_SIZE_MIN, normalizePreviewFontSize } from '../fontSize'

type PinchFontSizeOptions = {
  /** 当前字号（px）；手势开始时以它为基准。 */
  value: number
  /** 只对文本预览启用；图片/PDF 有各自的缩放手势。 */
  enabled: boolean
  /** 手势进行中的实时字号（未取整）：宿主只写 CSS 变量，不触发重渲染。 */
  onPreview: (fontSize: number) => void
  /** 手势结束后的提交值（已归一化）。 */
  onCommit: (fontSize: number) => void
}

function distanceOf(touches: TouchList): number {
  const [first, second] = [touches[0], touches[1]]
  return Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)
}

function clampRaw(value: number): number {
  return Math.min(PREVIEW_FONT_SIZE_MAX, Math.max(PREVIEW_FONT_SIZE_MIN, value))
}

/**
 * 双指捏合调整字号。
 *
 * 用非被动的 `touchmove` 而不是 `touch-action`：代码块与表格靠横向滚动，
 * `touch-action: pan-y` 会把它们的横向滚动一起禁掉。单指完全不拦截，页面照常滚动。
 */
export function usePinchFontSize(ref: RefObject<HTMLElement | null>, { value, enabled, onPreview, onCommit }: PinchFontSizeOptions): void {
  const valueRef = useRef(value)
  const onPreviewRef = useRef(onPreview)
  const onCommitRef = useRef(onCommit)
  const startRef = useRef<{ distance: number; fontSize: number } | null>(null)
  const currentRef = useRef<number | null>(null)

  useEffect(() => {
    valueRef.current = value
  }, [value])

  useEffect(() => {
    onPreviewRef.current = onPreview
    onCommitRef.current = onCommit
  }, [onCommit, onPreview])

  useEffect(() => {
    const element = ref.current
    if (!enabled || !element) return

    const handleStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return
      const distance = distanceOf(event.touches)
      if (distance <= 0) return
      // 第二根手指落下时先拦掉浏览器手势，后续 touchmove 才能稳定收到双指位移。
      event.preventDefault()
      const fontSize = normalizePreviewFontSize(valueRef.current)
      startRef.current = { distance, fontSize }
      currentRef.current = fontSize
    }

    const handleMove = (event: TouchEvent) => {
      const start = startRef.current
      if (!start || event.touches.length !== 2) return
      // 双指归我们：拦掉 WebView 自带的页面缩放。
      event.preventDefault()
      const next = clampRaw(start.fontSize * (distanceOf(event.touches) / start.distance))
      currentRef.current = next
      onPreviewRef.current(next)
    }

    const handleEnd = (event: TouchEvent) => {
      if (!startRef.current || event.touches.length >= 2) return
      startRef.current = null
      const raw = currentRef.current
      currentRef.current = null
      if (raw === null) return
      onCommitRef.current(normalizePreviewFontSize(raw))
    }

    element.addEventListener('touchstart', handleStart, { passive: false })
    element.addEventListener('touchmove', handleMove, { passive: false })
    element.addEventListener('touchend', handleEnd)
    element.addEventListener('touchcancel', handleEnd)
    return () => {
      element.removeEventListener('touchstart', handleStart)
      element.removeEventListener('touchmove', handleMove)
      element.removeEventListener('touchend', handleEnd)
      element.removeEventListener('touchcancel', handleEnd)
    }
  }, [enabled, ref])
}

/** 实时缩放系数：手势过程中用它写 CSS 变量，结束后再落到归一化字号上。 */
export function rawPreviewFontScale(fontSize: number): number {
  return Math.round((clampRaw(fontSize) / PREVIEW_FONT_SIZE_DEFAULT) * 1000) / 1000
}
