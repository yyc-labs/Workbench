import { useCallback, useEffect, useRef } from 'react'

const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="tab"], [contenteditable="true"]'

export interface WindowDragOptions {
  /** 额外不参与拖动的目标：拖拽区里包着按钮的自定义容器（如浏览器标签、工具栏）。 */
  ignoreSelector?: string
  /** 双击非交互区域是否切换最大化；不可最大化的窗口（如置顶卡片窗）传 false。 */
  doubleClickMaximize?: boolean
  /** 只有真的需要窗口拖动的宿主才装全局监听，未启用的宿主不占 pointermove。 */
  enabled?: boolean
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
 *
 * 置顶浏览器卡片窗的头部同样走这条链路：系统拖拽区在卡片窗上命中不稳定
 * （抓手上按下去经常拖不动，只有标签之间的空白处能拖），改成页面内拖动后
 * 整条 header 的命中判定回到 DOM，行为可预期。
 */
export function useWindowDrag(options: WindowDragOptions = {}) {
  const { ignoreSelector, doubleClickMaximize = true, enabled = true } = options
  const dragRef = useRef<WindowDragState | null>(null)
  const frameRef = useRef<number | null>(null)
  const pendingRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    if (!enabled) return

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
  }, [enabled])

  const isInteractiveTarget = useCallback((target: EventTarget | null) => target instanceof Element && Boolean(target.closest(ignoreSelector ? `${INTERACTIVE_SELECTOR}, ${ignoreSelector}` : INTERACTIVE_SELECTOR)), [ignoreSelector])

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      if (isInteractiveTarget(event.target)) return
      dragRef.current = {
        startScreenX: event.screenX,
        startScreenY: event.screenY,
        startWindowX: window.screenX,
        startWindowY: window.screenY,
      }
    },
    [isInteractiveTarget],
  )

  const onDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (!doubleClickMaximize) return
      if (isInteractiveTarget(event.target)) return
      void window.electronAPI.toggleMaximizeWindow()
    },
    [doubleClickMaximize, isInteractiveTarget],
  )

  return { onPointerDown, onDoubleClick }
}
