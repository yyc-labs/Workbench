import { type RefObject, useEffect, useRef } from 'react'

/**
 * Ctrl+滚轮缩放：捕获阶段拦下（passive: false），避免 Monaco 或浏览器缩放抢走事件。
 * 具体字号偏好与边界由调用方决定，step 经 ref 间接调用以免频繁重绑监听。
 */
export function useCtrlWheelFontSize(targetRef: RefObject<HTMLElement | null>, onStep: (direction: 1 | -1) => void, resetKey?: unknown): void {
  const stepRef = useRef(onStep)
  stepRef.current = onStep
  useEffect(() => {
    const node = targetRef.current
    if (!node) return
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      stepRef.current(event.deltaY < 0 ? 1 : -1)
    }
    node.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    return () => node.removeEventListener('wheel', handleWheel, { capture: true })
  }, [targetRef, resetKey])
}
