import { type MutableRefObject, useEffect, useRef } from 'react'
import { useSidebarGestureToggle } from '../../hooks/useSidebarGestureToggle'
import { useAppStore } from '../../stores/appStore'

/**
 * 页面侧的「第三列停靠槽位」：向 App 壳层声明当前页能否停靠，并把槽位矩形发布给面板。
 *
 * 面板本体只有一份（`BrowserPanelLayer`），停靠时以 `fixed` 贴在槽位矩形上；页面只要
 * 在停靠时渲染一个占位节点（`slotRef`）撑出布局空间，不渲染面板本身。
 * 离开页面时 effect 清理会把可停靠标记与矩形复位，面板自动退回悬浮。
 */
export interface BrowserPanelDockSlot {
  /** 当前页是否可以停靠（窄视口/非目标页为 false，面板只能悬浮）。 */
  enabled: boolean
  /** 贴窗全出血布局：停靠面板四角贴齐窗口/分栏，不再保留外侧圆角（Code 页）。 */
  flush?: boolean
  /**
   * 停靠列在本页右侧：登记右侧 Ctrl/Cmd + 右键手势（左滑）折叠/展开面板。
   * 本页右侧已有别的侧栏时不要开，否则一次手势会把两栏一起翻。
   */
  gestureToggle?: boolean
}

export interface BrowserPanelDockSlotState {
  /** 面板正在本页停靠：占位节点需要参与布局。 */
  docked: boolean
  dockWidth: number
  slotRef: MutableRefObject<HTMLDivElement | null>
}

export function useBrowserPanelDockSlot({ enabled, flush = false, gestureToggle = false }: BrowserPanelDockSlot): BrowserPanelDockSlotState {
  const slotRef = useRef<HTMLDivElement | null>(null)
  const visible = useAppStore((s) => s.browserPanelVisible)
  const mode = useAppStore((s) => s.browserPanelGeometry.mode)
  const dockWidth = useAppStore((s) => s.browserPanelGeometry.dockWidth)
  const setCanDock = useAppStore((s) => s.setBrowserPanelCanDock)
  const setDockFlush = useAppStore((s) => s.setBrowserPanelDockFlush)
  const setDockRect = useAppStore((s) => s.setBrowserPanelDockRect)
  const setVisible = useAppStore((s) => s.setBrowserPanelVisible)

  const docked = enabled && visible && mode === 'docked'

  // 面板收起后仍保持登记（几何仍是 docked），否则收起后没法再用手势展开。
  useSidebarGestureToggle({
    id: 'browser-panel-dock',
    side: 'right',
    enabled: enabled && gestureToggle && mode === 'docked',
    toggle: () => setVisible(!visible),
  })

  useEffect(() => {
    setCanDock(enabled)
    return () => setCanDock(false)
  }, [enabled, setCanDock])

  useEffect(() => {
    setDockFlush(flush)
    return () => setDockFlush(false)
  }, [flush, setDockFlush])

  // 槽位矩形发布：面板挂在 App 壳层，靠这个矩形以 fixed 定位贴住本页的占位轨道。
  // 槽位尺寸/位置变化（窗口缩放、侧栏折叠、调宽）都通过 ResizeObserver 重发。
  useEffect(() => {
    const slot = slotRef.current
    if (!docked || !slot) {
      setDockRect(null)
      return
    }
    const publish = () => {
      const rect = slot.getBoundingClientRect()
      // 槽位被隐藏时矩形为 0：宁可不算停靠，让面板退回悬浮，也不要把面板压成一条线。
      if (rect.width < 1 || rect.height < 1) {
        setDockRect(null)
        return
      }
      setDockRect({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
    }
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(slot)
    window.addEventListener('resize', publish)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', publish)
      setDockRect(null)
    }
  }, [docked, setDockRect])

  return { docked, dockWidth, slotRef }
}
