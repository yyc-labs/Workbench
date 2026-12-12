import type { PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FloatingTerminalDock } from '../../../shared/types'

/**
 * 面板停靠拖拽：按住标题栏空白处或把手，拖到窗口任意一边停靠。
 *
 * 与排序拖拽共用同一套手感：5px 激活、Esc / 失焦 / pointercancel 取消、
 * 中心区域松手保持原位；命中区取离窗口边缘最近的一边（阈值 22%）。
 */

const ACTIVATION_THRESHOLD = 5
const ZONE_RATIO = 0.22
const HINT_DELAY_MS = 500

const DOCK_ORDER: readonly FloatingTerminalDock[] = ['top', 'bottom', 'left', 'right']

/** 命中判定（纯函数）：取离窗口四边最近的一边，超过 22% 视为取消区。 */
export function resolveTerminalDockZone(clientX: number, clientY: number, width: number, height: number): FloatingTerminalDock | null {
  const x = clientX / (width || 1)
  const y = clientY / (height || 1)
  if (x < -0.15 || x > 1.15 || y < -0.15 || y > 1.15) return null
  const distance: Record<FloatingTerminalDock, number> = { top: y, bottom: 1 - y, left: x, right: 1 - x }
  let best: FloatingTerminalDock = 'top'
  for (const dock of DOCK_ORDER) {
    if (distance[dock] < distance[best]) best = dock
  }
  return distance[best] <= ZONE_RATIO ? best : null
}

export interface TerminalDockDragState {
  dragging: boolean
  zone: FloatingTerminalDock | null
  hintVisible: boolean
}

const IDLE_STATE: TerminalDockDragState = { dragging: false, zone: null, hintVisible: false }

export function useTerminalDockDrag(onDock: (dock: FloatingTerminalDock) => void) {
  const [state, setState] = useState<TerminalDockDragState>(IDLE_STATE)
  const onDockRef = useRef(onDock)
  onDockRef.current = onDock
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      cleanupRef.current?.()
    },
    [],
  )

  const startDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || cleanupRef.current) return
    event.preventDefault()

    const startX = event.clientX
    const startY = event.clientY
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    let active = false
    let zone: FloatingTerminalDock | null = null
    let hintTimer = 0

    const finish = (cancelled: boolean) => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleCancel)
      window.removeEventListener('blur', handleCancel)
      window.removeEventListener('keydown', handleKey)
      window.clearTimeout(hintTimer)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      cleanupRef.current = null
      setState(IDLE_STATE)
      if (!cancelled && active && zone) onDockRef.current(zone)
    }

    const handleMove = (moveEvent: PointerEvent) => {
      if (!active) {
        if (Math.max(Math.abs(moveEvent.clientX - startX), Math.abs(moveEvent.clientY - startY)) <= ACTIVATION_THRESHOLD) return
        active = true
        document.body.style.cursor = 'grabbing'
        document.body.style.userSelect = 'none'
        setState({ dragging: true, zone: null, hintVisible: false })
        hintTimer = window.setTimeout(() => setState((previous) => (previous.dragging ? { ...previous, hintVisible: true } : previous)), HINT_DELAY_MS)
      }
      const nextZone = resolveTerminalDockZone(moveEvent.clientX, moveEvent.clientY, window.innerWidth, window.innerHeight)
      if (nextZone === zone) return
      zone = nextZone
      setState((previous) => (previous.dragging ? { ...previous, zone } : previous))
    }

    const handleUp = () => finish(false)
    const handleCancel = () => finish(true)
    const handleKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== 'Escape') return
      keyEvent.preventDefault()
      finish(true)
    }

    cleanupRef.current = () => finish(true)
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', handleCancel)
    window.addEventListener('blur', handleCancel)
    window.addEventListener('keydown', handleKey)
  }, [])

  return { ...state, startDrag }
}
