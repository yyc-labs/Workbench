import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * 测量占位元素的视口位置，作为 body 级 portal 悬浮层的锚点矩形。
 * 悬浮层移出 overflow-hidden / contain 祖先链后，--shadow-popover 阴影不再被容器边缘截断；
 * 每次渲染后重新测量（矩形未变化时保持原引用），并监听窗口尺寸变化。
 */
export function useFloatingAnchorRect<T extends HTMLElement>() {
  const ref = useRef<T | null>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const measure = useCallback(() => {
    const element = ref.current
    if (!element) return
    const next = element.getBoundingClientRect()
    setRect((prev) => (prev && prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.height === next.height ? prev : next))
  }, [])

  useLayoutEffect(() => {
    measure()
  })

  useEffect(() => {
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure])

  return { ref, rect }
}
