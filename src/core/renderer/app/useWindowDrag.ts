import { useCallback, useEffect, useRef } from 'react'

const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="tab"], [contenteditable="true"]'

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(INTERACTIVE_SELECTOR))
}

type WindowDragState = {
  startScreenX: number
  startScreenY: number
  startWindowX: number
  startWindowY: number
}

/**
 * 系统拖拽区（-webkit-app-region: drag）在 Windows 上不向页面派发指针事件，
 * 而自定义标题栏需要 hover；因此头部改为页面内拖拽，由渲染层按屏幕坐标
 * 驱动主进程移动窗口。双击非交互区域仍保留还原/最大化。
 */
export function useWindowDrag() {
  const dragRef = useRef<WindowDragState | null>(null)
  const frameRef = useRef<number | null>(null)
  const pendingRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const flush = () => {
      frameRef.current = null
      const pending = pendingRef.current
      pendingRef.current = null
      if (pending) void window.electronAPI.setWindowPosition(pending.x, pending.y)
    }

    const onPointerMove = (event: PointerEvent) => {
      const state = dragRef.current
      if (!state) return
      pendingRef.current = {
        x: Math.round(state.startWindowX + (event.screenX - state.startScreenX)),
        y: Math.round(state.startWindowY + (event.screenY - state.startScreenY)),
      }
      if (frameRef.current === null) frameRef.current = window.requestAnimationFrame(flush)
    }

    const stop = () => {
      dragRef.current = null
      pendingRef.current = null
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      stop()
    }
  }, [])

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    if (isInteractiveTarget(event.target)) return
    dragRef.current = {
      startScreenX: event.screenX,
      startScreenY: event.screenY,
      startWindowX: window.screenX,
      startWindowY: window.screenY,
    }
  }, [])

  const onDoubleClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (isInteractiveTarget(event.target)) return
    void window.electronAPI.toggleMaximizeWindow()
  }, [])

  return { onPointerDown, onDoubleClick }
}
