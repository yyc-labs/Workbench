import type { PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * 终端列表拖拽排序（右轨条目 / 标签共用心智）：
 * - 5px 激活；激活前松手等同普通点击（切换终端）；
 * - 拖动中实时让位，松手一次性提交顺序；
 * - 拖出列表 24px 进入取消态；Esc / 失焦 / pointercancel 取消并还原；
 * - 指针悬停在其他项目 tab（禁止落点）时给禁止态，不提交。
 */

const ACTIVATION_THRESHOLD = 5
const CANCEL_MARGIN = 24
const AUTOSCROLL_EDGE = 24
const AUTOSCROLL_SPEED = 8
const CLICK_SUPPRESS_MS = 400

const IDLE_STATE: TerminalReorderDragState = { draggingKey: null, cancelIntent: false, forbiddenProjectId: null }

export interface TerminalReorderDragState {
  draggingKey: string | null
  /** 指针已拖出列表：松手取消排序。 */
  cancelIntent: boolean
  /** 指针悬停在禁止迁移的项目 tab 上。 */
  forbiddenProjectId: string | null
}

interface UseTerminalReorderDragOptions {
  /** 当前展示顺序（processKey）。 */
  getKeys: () => string[]
  /** 列表滚动容器（自动滚动 + 出界判定）。 */
  getScrollElement: () => HTMLElement | null
  /** 拖动中的临时顺序；null 表示结束拖拽。 */
  onPreview: (keys: string[] | null) => void
  /** 松手提交最终顺序。 */
  onCommit: (keys: string[]) => void
  /** 指针下的元素属于其他项目 tab 时返回其 projectId。 */
  resolveForbiddenProjectId: (element: Element | null) => string | null
  /** 在禁止落点松手。 */
  onForbiddenDrop: () => void
}

function isInteractiveTarget(target: Element | null): boolean {
  return Boolean(target?.closest('input, textarea, select, button, [data-no-reorder]'))
}

export function useTerminalReorderDrag(options: UseTerminalReorderDragOptions) {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [state, setState] = useState<TerminalReorderDragState>(IDLE_STATE)
  const cleanupRef = useRef<(() => void) | null>(null)
  const suppressClickRef = useRef(false)

  useEffect(
    () => () => {
      cleanupRef.current?.()
    },
    [],
  )

  /** 拖动结束后的第一次 click 应被吞掉（避免误切换终端）。 */
  const consumeClickSuppression = useCallback((): boolean => {
    if (!suppressClickRef.current) return false
    suppressClickRef.current = false
    return true
  }, [])

  const startDrag = useCallback((event: ReactPointerEvent<HTMLElement>, processKey: string) => {
    if (event.button !== 0 || cleanupRef.current) return
    if (isInteractiveTarget(event.target as Element | null)) return
    const keys = optionsRef.current.getKeys()
    if (keys.length < 2) return

    const startX = event.clientX
    const startY = event.clientY
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    // 不调用 preventDefault：保留激活阈值内的普通点击（选中终端）；只暂停文本选择。
    document.body.style.userSelect = 'none'
    let active = false
    let cancelIntent = false
    let forbiddenProjectId: string | null = null
    let current: string[] = [...keys]
    let lastEvent: PointerEvent | null = null
    let frame = 0

    const scrollElement = () => optionsRef.current.getScrollElement()

    const isOutside = (clientX: number, clientY: number): boolean => {
      const element = scrollElement()
      if (!element) return false
      const rect = element.getBoundingClientRect()
      return clientX < rect.left - CANCEL_MARGIN || clientX > rect.right + CANCEL_MARGIN || clientY < rect.top - CANCEL_MARGIN || clientY > rect.bottom + CANCEL_MARGIN
    }

    const computeNext = (clientY: number): string[] => {
      const element = scrollElement()
      if (!element) return current
      const rows = [...element.querySelectorAll<HTMLElement>('[data-terminal-key]')].filter((row) => row.dataset.terminalKey !== processKey)
      let insertAt = rows.length
      for (let index = 0; index < rows.length; index += 1) {
        const rect = rows[index].getBoundingClientRect()
        if (clientY < rect.top + rect.height / 2) {
          insertAt = index
          break
        }
      }
      const without = current.filter((key) => key !== processKey)
      return [...without.slice(0, insertAt), processKey, ...without.slice(insertAt)]
    }

    const publish = (clientX: number, clientY: number) => {
      const forbidden = optionsRef.current.resolveForbiddenProjectId(document.elementFromPoint(clientX, clientY))
      const outside = isOutside(clientX, clientY)
      if (forbidden !== forbiddenProjectId) {
        forbiddenProjectId = forbidden
        setState((previous) => ({ ...previous, forbiddenProjectId }))
      }
      const nextCancel = outside && !forbidden
      if (nextCancel !== cancelIntent) {
        cancelIntent = nextCancel
        setState((previous) => ({ ...previous, cancelIntent }))
      }
      if (outside || forbidden) return
      const next = computeNext(clientY)
      if (next.every((key, index) => key === current[index])) return
      current = next
      optionsRef.current.onPreview(next)
    }

    const autoScrollTick = () => {
      if (!active) return
      const element = scrollElement()
      const pointer = lastEvent
      if (element && pointer && !cancelIntent && !forbiddenProjectId && isOutside(pointer.clientX, pointer.clientY) === false) {
        const rect = element.getBoundingClientRect()
        let delta = 0
        if (pointer.clientY < rect.top + AUTOSCROLL_EDGE) delta = -Math.min(AUTOSCROLL_SPEED, rect.top + AUTOSCROLL_EDGE - pointer.clientY)
        else if (pointer.clientY > rect.bottom - AUTOSCROLL_EDGE) delta = Math.min(AUTOSCROLL_SPEED, pointer.clientY - (rect.bottom - AUTOSCROLL_EDGE))
        if (delta !== 0) {
          const before = element.scrollTop
          element.scrollTop += delta
          if (element.scrollTop !== before) publish(pointer.clientX, pointer.clientY)
        }
      }
      frame = window.requestAnimationFrame(autoScrollTick)
    }

    const finish = (forceCancel: boolean) => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleCancel)
      window.removeEventListener('blur', handleCancel)
      window.removeEventListener('keydown', handleKey)
      window.cancelAnimationFrame(frame)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      cleanupRef.current = null
      const wasActive = active
      const cancelled = forceCancel || cancelIntent
      const forbidden = forbiddenProjectId
      const preview = current
      active = false
      setState(IDLE_STATE)
      if (!wasActive) return
      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, CLICK_SUPPRESS_MS)
      optionsRef.current.onPreview(null)
      if (forbidden) {
        optionsRef.current.onForbiddenDrop()
        return
      }
      if (cancelled) return
      if (preview.every((key, index) => key === keys[index])) return
      optionsRef.current.onCommit(preview)
    }

    const handleMove = (moveEvent: PointerEvent) => {
      lastEvent = moveEvent
      if (!active) {
        if (Math.max(Math.abs(moveEvent.clientX - startX), Math.abs(moveEvent.clientY - startY)) <= ACTIVATION_THRESHOLD) return
        active = true
        document.body.style.cursor = 'grabbing'
        setState({ draggingKey: processKey, cancelIntent: false, forbiddenProjectId: null })
        optionsRef.current.onPreview(current)
        frame = window.requestAnimationFrame(autoScrollTick)
      }
      moveEvent.preventDefault()
      publish(moveEvent.clientX, moveEvent.clientY)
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

  return { ...state, startDrag, consumeClickSuppression }
}
