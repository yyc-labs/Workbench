import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react'
import { AGENTS_SIDEBAR_RECENT_HEIGHT_DEFAULT, clampAgentsSidebarRecentHeight, readAgentsSidebarRecentHeight, saveAgentsSidebarRecentHeight } from './agentsSidebarRecentHeight'

export type AgentsSidebarRecentHeightController = {
  /** 挂在侧栏主体（最近对话 + 项目共用的容器）上，用它的实际高度算可用上限。 */
  bodyRef: (element: HTMLDivElement | null) => void
  /** 当前应渲染的「最近对话」区块高度（已按容器高度钳制）。 */
  height: number
  isResizing: boolean
  startResize: (event: ReactPointerEvent<HTMLElement>) => void
  /** 双击分隔线：清掉持久化记录，回到当前形态的默认高度。 */
  reset: () => void
}

type UseAgentsSidebarRecentHeightOptions = {
  /**
   * 没有持久化记录时的默认高度。
   * 展开态与折叠轨浮层卡片默认不同，但共享同一条 localStorage 记录：拖过之后两边一致。
   */
  defaultHeight?: number
}

type DragState = {
  startY: number
  startHeight: number
  latestY: number
  rafId: number | null
  /** 拖拽开始时容器高度，拖拽期间不会变（主体是 flex-1），用它一次性钳制即可。 */
  availableHeight: number | null
}

/**
 * 侧栏「最近对话」区块的可拖高度：拖动时逐帧跟随指针，松手才落 localStorage。
 * 持久化值按窗口高度重新钳制，窗口变矮时先让步的是最近对话，项目列表始终留得下。
 */
export function useAgentsSidebarRecentHeight({ defaultHeight = AGENTS_SIDEBAR_RECENT_HEIGHT_DEFAULT }: UseAgentsSidebarRecentHeightOptions = {}): AgentsSidebarRecentHeightController {
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  // null = 用户没拖过，按当前形态的默认高度渲染（展开态 / 折叠轨卡片各有一套）。
  const [storedHeight, setStoredHeight] = useState<number | null>(() => readAgentsSidebarRecentHeight())
  const [dragHeight, setDragHeight] = useState<number | null>(null)
  const [bodyHeight, setBodyHeight] = useState<number | null>(null)
  const [isResizing, setIsResizing] = useState(false)
  const dragRef = useRef<DragState | null>(null)
  const teardownRef = useRef<(() => void) | null>(null)

  const bodyRef = useCallback((element: HTMLDivElement | null) => setBody(element), [])

  useEffect(() => {
    if (!body) {
      setBodyHeight(null)
      return
    }
    const measure = () => setBodyHeight(Math.round(body.getBoundingClientRect().height))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [body])

  const resolveHeight = useCallback((height: number) => clampAgentsSidebarRecentHeight(height, bodyHeight), [bodyHeight])
  const height = resolveHeight(dragHeight ?? storedHeight ?? defaultHeight)

  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      const startHeight = resolveHeight(dragHeight ?? storedHeight ?? defaultHeight)
      const state: DragState = {
        startY: event.clientY,
        startHeight,
        latestY: event.clientY,
        rafId: null,
        availableHeight: bodyHeight,
      }
      dragRef.current = state
      setIsResizing(true)
      document.body.style.cursor = 'row-resize'
      document.body.style.userSelect = 'none'

      const heightAt = (latestY: number) => clampAgentsSidebarRecentHeight(state.startHeight + (latestY - state.startY), state.availableHeight)

      const handleMove = (moveEvent: PointerEvent) => {
        const current = dragRef.current
        if (!current) return
        current.latestY = moveEvent.clientY
        if (current.rafId !== null) return
        // 逐帧写 state：拖拽中每帧都重渲染一次，比直接改 DOM 更稳（高度参与 flex 布局）。
        current.rafId = window.requestAnimationFrame(() => {
          const active = dragRef.current
          if (!active) return
          active.rafId = null
          setDragHeight(heightAt(active.latestY))
        })
      }

      const teardown = () => {
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', handleUp)
        window.removeEventListener('pointercancel', teardown)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        teardownRef.current = null
        const active = dragRef.current
        dragRef.current = null
        setIsResizing(false)
        if (!active) return
        if (active.rafId !== null) window.cancelAnimationFrame(active.rafId)
        const finalHeight = heightAt(active.latestY)
        setDragHeight(null)
        // 只有真正拖动过才落偏好：单击分隔线不该把当前临时高度固化成用户设定值。
        if (active.latestY === active.startY) return
        setStoredHeight(finalHeight)
        saveAgentsSidebarRecentHeight(finalHeight)
      }
      const handleUp = () => teardown()

      teardownRef.current = teardown
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', handleUp)
      window.addEventListener('pointercancel', teardown)
    },
    [bodyHeight, defaultHeight, dragHeight, resolveHeight, storedHeight],
  )

  const reset = useCallback(() => {
    setDragHeight(null)
    setStoredHeight(null)
    saveAgentsSidebarRecentHeight(null)
  }, [])

  // 拖拽中途卸载（切页/收起侧栏）时收掉全局监听与 body 样式，避免光标卡在 row-resize。
  useEffect(() => () => teardownRef.current?.(), [])

  return { bodyRef, height, isResizing, startResize, reset }
}
