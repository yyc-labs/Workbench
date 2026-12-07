import { useCallback, useEffect, useRef, useState } from 'react'

/** 折叠按钮长按多久后进入拖宽模式（与各页既有手感一致：按住即拖）。 */
export const PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS = 48

/** 折叠后侧栏保留的窄轨宽度（容纳会话轨同款悬浮卡片：w-12 条目 + 卡片内边距）。 */
export const PROJECT_SIDEBAR_RAIL_WIDTH = 72

export type ProjectSidebarPane = 'agent' | 'agent-rail' | 'aicommit' | 'agents' | 'code' | 'file-preview' | 'handoff-package' | 'requirements' | 'requirements-list' | 'sessions' | 'transcript' | 'yscene-inspector'

/** code 页历史键，接入公共层后继续沿用，避免丢用户已有偏好。 */
const LEGACY_KEYS: Partial<Record<ProjectSidebarPane, { collapsed: string; width: string }>> = {
  code: { collapsed: 'app:code-left-sidebar-collapsed', width: 'app:code-left-sidebar-width' },
  transcript: { collapsed: 'app:transcript-list-sidebar-collapsed', width: 'app:transcript-list-sidebar-width' },
  'agent-rail': { collapsed: 'app:project-sidebar-agent-requirements-collapsed', width: 'app:project-sidebar-agent-requirements-width' },
  'file-preview': { collapsed: 'app:file-preview-sidebar-collapsed', width: 'app:file-preview-sidebar-width' },
}

export type UseProjectSidebarOptions = {
  pane: ProjectSidebarPane
  /** 侧栏在窗口的哪一侧：右栏的把手在左边缘，拖拽位移方向要反过来。 */
  side?: 'left' | 'right'
  /** 未持久化时的默认宽度 */
  defaultWidth: number
  minWidth?: number
  maxWidth?: number
  /** 拖拽时为右侧内容区保留的最小宽度（px） */
  minRestWidth?: number
}

export type ProjectSidebarResizeTarget = {
  /** 侧栏当前实际像素宽度（拖拽起点） */
  measure: () => number
  /** 拖拽期间实时写宽：由页面直接写 DOM（grid 模板或 inline width），避免每帧重渲染 */
  apply: (widthPx: number) => void
}

export type ProjectSidebarController = {
  collapsed: boolean
  setCollapsed: (collapsed: boolean) => void
  /** 已持久化的宽度；null 表示沿用页面 CSS 默认 */
  width: number | null
  resolvedWidth: number
  isResizing: boolean
  railWidth: number
  /** 供 SidebarRailButton 的 onLongPress 使用 */
  startResize: (event: React.PointerEvent<HTMLElement>, target: ProjectSidebarResizeTarget) => void
}

function resizeDelta(side: 'left' | 'right', latestX: number, startX: number): number {
  const dx = latestX - startX
  return side === 'right' ? -dx : dx
}

function readCollapsed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

function writeItem(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

export function useProjectSidebar(options: UseProjectSidebarOptions): ProjectSidebarController {
  const { pane, side = 'left', defaultWidth, minWidth = 200, maxWidth = 560, minRestWidth = 360 } = options
  const legacy = LEGACY_KEYS[pane]
  const collapsedKey = legacy?.collapsed ?? `app:project-sidebar-${pane}-collapsed`
  const widthKey = legacy?.width ?? `app:project-sidebar-${pane}-width`

  const clampWidth = useCallback(
    (width: number) => {
      const viewportMax = Math.min(maxWidth, window.innerWidth - minRestWidth)
      return Math.min(viewportMax, Math.max(minWidth, width))
    },
    [maxWidth, minRestWidth, minWidth],
  )

  const [collapsed, setCollapsedState] = useState<boolean>(() => readCollapsed(collapsedKey))
  const [width, setWidth] = useState<number | null>(() => {
    try {
      const raw = window.localStorage.getItem(widthKey)
      if (!raw) return null
      const value = Number(raw)
      if (!Number.isFinite(value) || value <= 0) return null
      return clampWidth(value)
    } catch {
      return null
    }
  })
  const [isResizing, setIsResizing] = useState(false)

  useEffect(() => {
    writeItem(collapsedKey, collapsed ? '1' : '0')
  }, [collapsedKey, collapsed])

  const resizeRef = useRef<{ rafId: number | null; latestX: number; side: 'left' | 'right'; startWidth: number; startX: number; target: ProjectSidebarResizeTarget } | null>(null)

  const handleMove = useCallback(
    (event: PointerEvent) => {
      const state = resizeRef.current
      if (!state) return
      state.latestX = event.clientX
      if (state.rafId === null) {
        state.rafId = window.requestAnimationFrame(() => {
          const current = resizeRef.current
          if (!current) return
          current.rafId = null
          current.target.apply(clampWidth(current.startWidth + resizeDelta(current.side, current.latestX, current.startX)))
        })
      }
    },
    [clampWidth],
  )

  const endResize = useCallback(() => {
    const state = resizeRef.current
    window.removeEventListener('pointermove', handleMove)
    window.removeEventListener('pointerup', endResize)
    window.removeEventListener('pointercancel', endResize)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    setIsResizing(false)
    if (!state) return
    if (state.rafId !== null) window.cancelAnimationFrame(state.rafId)
    const finalWidth = clampWidth(state.startWidth + resizeDelta(state.side, state.latestX, state.startX))
    resizeRef.current = null
    state.target.apply(finalWidth)
    setWidth(finalWidth)
    writeItem(widthKey, String(finalWidth))
  }, [clampWidth, handleMove, widthKey])

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLElement>, target: ProjectSidebarResizeTarget) => {
      resizeRef.current = {
        startX: event.clientX,
        startWidth: clampWidth(target.measure() || defaultWidth),
        latestX: event.clientX,
        rafId: null,
        side,
        target,
      }
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', endResize)
      window.addEventListener('pointercancel', endResize)
      setIsResizing(true)
    },
    [clampWidth, defaultWidth, endResize, handleMove, side],
  )

  const setCollapsed = useCallback((next: boolean) => setCollapsedState(next), [])

  return { collapsed, setCollapsed, width, resolvedWidth: width ?? defaultWidth, isResizing, railWidth: PROJECT_SIDEBAR_RAIL_WIDTH, startResize }
}
