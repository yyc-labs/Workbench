import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSidebarGestureToggle } from '../../hooks/useSidebarGestureToggle'

/** 折叠按钮长按多久后进入拖宽模式（与各页既有手感一致：按住即拖）。 */
export const PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS = 48

/** 折叠后侧栏保留的窄轨宽度（40px 贴边图标块铺满轨道）。 */
export const PROJECT_SIDEBAR_RAIL_WIDTH = 40

export type ProjectSidebarPane = 'agent' | 'agent-rail' | 'aicommit' | 'aicommit-right' | 'agents' | 'code' | 'file-preview' | 'handoff-package' | 'requirements' | 'requirements-list' | 'sessions' | 'transcript' | 'transcript-reference' | 'yscene-inspector'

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
  /** 拖拽时为另一侧内容区保留的最小宽度（px） */
  minRestWidth?: number
  /**
   * 侧栏与内容区共享的可用总宽度（px），通常是「侧栏 + 内容区」的实际布局宽度。
   * 缺省按 window.innerWidth 计算；传入后 minRestWidth 才真正落到内容区，而不是连左侧栏/应用外框一起算。
   */
  getAvailableWidth?: () => number | null
  /** 只借拖宽能力、没有折叠态的抽屉：传 false 就不参与 Ctrl+右键开合手势。 */
  gestureToggle?: boolean
  /**
   * 折叠态持久化作用域（如 projectId）：传入后折叠态按该作用域独立存储；
   * 该作用域还没有记录时回退旧的全局面板键作为初值。
   */
  collapsedScopeKey?: string
}

export type ProjectSidebarResizeTarget = {
  /** 侧栏当前实际像素宽度（拖拽起点） */
  measure: () => number
  /** 拖拽期间实时写宽：由页面直接写 DOM（grid 模板或 inline width），避免每帧重渲染 */
  apply: (widthPx: number) => void
  /** 拖拽时可用的布局总宽（侧栏 + 内容区）；缺省用 window.innerWidth */
  measureAvailable?: () => number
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
  /** 布局宽度变化（左栏展开/收起、窗口缩放）后按 minRestWidth 重新钳制宽度 */
  syncToAvailable: () => void
}

function resizeDelta(side: 'left' | 'right', latestX: number, startX: number): number {
  const dx = latestX - startX
  return side === 'right' ? -dx : dx
}

function readCollapsed(key: string, fallbackKey?: string): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw !== null) return raw === '1'
    return fallbackKey ? window.localStorage.getItem(fallbackKey) === '1' : false
  } catch {
    return false
  }
}

function baseCollapsedKeyFor(pane: ProjectSidebarPane): string {
  return LEGACY_KEYS[pane]?.collapsed ?? `app:project-sidebar-${pane}-collapsed`
}

export function projectSidebarCollapsedKey(pane: ProjectSidebarPane, scopeKey?: string): string {
  const base = baseCollapsedKeyFor(pane)
  const scope = scopeKey?.trim()
  return scope ? `${base}:${scope}` : base
}

/** 同步读取折叠状态：首帧就要按它布局时用（如让页面头部伸进折叠轨），避免等 effect 回调再跳一下。 */
export function readProjectSidebarCollapsed(pane: ProjectSidebarPane, scopeKey?: string): boolean {
  const key = projectSidebarCollapsedKey(pane, scopeKey)
  const baseKey = baseCollapsedKeyFor(pane)
  return readCollapsed(key, key === baseKey ? undefined : baseKey)
}

function writeItem(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

export function useProjectSidebar(options: UseProjectSidebarOptions): ProjectSidebarController {
  const { pane, side = 'left', defaultWidth, minWidth = 200, maxWidth = 560, minRestWidth = 360, getAvailableWidth, gestureToggle = true, collapsedScopeKey } = options
  const legacy = LEGACY_KEYS[pane]
  const collapsedKey = projectSidebarCollapsedKey(pane, collapsedScopeKey)
  const baseCollapsedKey = baseCollapsedKeyFor(pane)
  const widthKey = legacy?.width ?? `app:project-sidebar-${pane}-width`

  const availableWidth = useCallback((): number => {
    const measured = getAvailableWidth?.()
    return measured && measured > 0 ? measured : window.innerWidth
  }, [getAvailableWidth])

  const clampWidthFor = useCallback(
    (width: number, available: number) => {
      // 可用宽度不够时仍保底 minWidth，否则极端窄窗口会把侧栏压没。
      const viewportMax = Math.max(minWidth, Math.min(maxWidth, available - minRestWidth))
      return Math.min(viewportMax, Math.max(minWidth, width))
    },
    [maxWidth, minRestWidth, minWidth],
  )

  const clampWidth = useCallback((width: number) => clampWidthFor(width, availableWidth()), [availableWidth, clampWidthFor])

  const [collapsed, setCollapsedState] = useState<boolean>(() => readCollapsed(collapsedKey, collapsedKey === baseCollapsedKey ? undefined : baseCollapsedKey))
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
  // 布局实际可用宽度：只用于计算显示宽度，不覆盖用户设定值。
  // 左栏展开把它压小、收起后恢复，右侧/左侧都能自动回到用户想要的宽度。
  const [availablePx, setAvailablePx] = useState<number | null>(null)
  const [isResizing, setIsResizing] = useState(false)

  useEffect(() => {
    writeItem(collapsedKey, collapsed ? '1' : '0')
  }, [collapsedKey, collapsed])

  const collapsedRef = useRef(collapsed)
  useEffect(() => {
    collapsedRef.current = collapsed
  }, [collapsed])

  // Ctrl/Cmd + 右键手势默认直接翻转折叠态；开合逻辑特殊的页面传 gestureToggle: false 后自行注册。
  useSidebarGestureToggle({ id: pane, side, enabled: gestureToggle, toggle: () => setCollapsedState(!collapsedRef.current) })

  const resizeRef = useRef<{ rafId: number | null; latestX: number; side: 'left' | 'right'; startWidth: number; startX: number; available: number; target: ProjectSidebarResizeTarget } | null>(null)
  const endResizeRef = useRef<() => void>(() => {})

  const handleMove = useCallback(
    (event: PointerEvent) => {
      const state = resizeRef.current
      if (!state) return
      // 拖拽已经结束（比如在预览访客里松手、mouseup 没回来）后按钮位归零：
      // 此时把残留的拖拽收尾，避免后续悬停继续改宽度。
      if (event.buttons === 0) {
        endResizeRef.current()
        return
      }
      state.latestX = event.clientX
      if (state.rafId === null) {
        state.rafId = window.requestAnimationFrame(() => {
          const current = resizeRef.current
          if (!current) return
          current.rafId = null
          current.target.apply(clampWidthFor(current.startWidth + resizeDelta(current.side, current.latestX, current.startX), current.available))
        })
      }
    },
    [clampWidthFor],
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
    const finalWidth = clampWidthFor(state.startWidth + resizeDelta(state.side, state.latestX, state.startX), state.available)
    const moved = state.latestX !== state.startX
    resizeRef.current = null
    state.target.apply(finalWidth)
    // 只有真正拖动过才写入用户设定值；长按未移动时不要把布局约束后的临时宽度固化成偏好。
    if (moved) {
      setWidth(finalWidth)
      writeItem(widthKey, String(finalWidth))
    }
  }, [clampWidthFor, handleMove, widthKey])

  useEffect(() => {
    endResizeRef.current = endResize
  }, [endResize])

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLElement>, target: ProjectSidebarResizeTarget) => {
      const available = target.measureAvailable?.() ?? availableWidth()
      resizeRef.current = {
        startX: event.clientX,
        startWidth: clampWidthFor(target.measure() || defaultWidth, available),
        latestX: event.clientX,
        rafId: null,
        side,
        available,
        target,
      }
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', endResize)
      window.addEventListener('pointercancel', endResize)
      setIsResizing(true)
    },
    [availableWidth, clampWidthFor, defaultWidth, endResize, handleMove, side],
  )

  const setCollapsed = useCallback((next: boolean) => setCollapsedState(next), [])

  /** 布局宽度变化后重新测量可用空间；用户设定值不动，显示宽度由 resolvedWidth 自动钳制并恢复。 */
  const syncToAvailable = useCallback(() => {
    setAvailablePx(availableWidth())
  }, [availableWidth])

  // 首次测量放到绘制前：带着已展开的左栏进页面时，直接按真实可用宽度出第一帧，不先画宽再收窄。
  useLayoutEffect(() => {
    syncToAvailable()
  }, [syncToAvailable])

  useEffect(() => {
    const onResize = () => syncToAvailable()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [syncToAvailable])

  const resolvedWidth = clampWidthFor(width ?? defaultWidth, availablePx ?? window.innerWidth)

  return { collapsed, setCollapsed, width, resolvedWidth, isResizing, railWidth: PROJECT_SIDEBAR_RAIL_WIDTH, startResize, syncToAvailable }
}
