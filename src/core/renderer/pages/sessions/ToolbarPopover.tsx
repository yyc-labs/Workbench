import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const VIEWPORT_PADDING = 12
const TRIGGER_GAP = 8
const POPOVER_Z_INDEX = 1180

interface ToolbarPopoverProps {
  open: boolean
  onClose: () => void
  anchorRef: RefObject<HTMLElement | null>
  width?: number
  maxHeight?: number
  align?: 'start' | 'end'
  /** 浮层相对锚点的方位：below = 触发器下方（默认）；left-top = 贴锚点左侧、顶边与锚点顶边对齐（右侧操作列用，不遮锚点）；right-top = 贴锚点右侧、顶边对齐（左侧折叠轨用）。 */
  placement?: 'below' | 'left-top' | 'right-top'
  /** 返回 false 时外点/Esc 不关闭（进行中锁定，由内容方自己判定）。 */
  canDismiss?: () => boolean
  /** 面板层级；宿主处于更高 z-index 的弹层（如全部项目抽屉 20001）时需要覆盖。 */
  zIndex?: number
  children: ReactNode
}

/** 工具栏「紧凑按钮 + portal 浮层」通用面板：document 捕获阶段判外点关闭，Esc 关闭；不加全屏拦截层，外点不会被吞。 */
export function ToolbarPopover({ open, onClose, anchorRef, width = 360, maxHeight = 460, align = 'end', placement = 'below', canDismiss, zIndex = POPOVER_Z_INDEX, children }: ToolbarPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [layout, setLayout] = useState({ top: 0, left: 0, maxHeight })

  const updateLayout = useCallback(() => {
    const rect = anchorRef.current?.getBoundingClientRect()
    if (!rect) return
    const panelWidth = Math.min(width, window.innerWidth - VIEWPORT_PADDING * 2)
    if (placement === 'left-top') {
      const top = Math.max(VIEWPORT_PADDING, Math.min(rect.top, window.innerHeight - VIEWPORT_PADDING - 160))
      setLayout({ top, left: Math.max(VIEWPORT_PADDING, rect.left - TRIGGER_GAP - panelWidth), maxHeight: Math.max(160, Math.min(maxHeight, window.innerHeight - top - VIEWPORT_PADDING)) })
      return
    }
    if (placement === 'right-top') {
      const top = Math.max(VIEWPORT_PADDING, Math.min(rect.top, window.innerHeight - VIEWPORT_PADDING - 160))
      setLayout({ top, left: Math.max(VIEWPORT_PADDING, Math.min(rect.right + TRIGGER_GAP, window.innerWidth - VIEWPORT_PADDING - panelWidth)), maxHeight: Math.max(160, Math.min(maxHeight, window.innerHeight - top - VIEWPORT_PADDING)) })
      return
    }
    const left = align === 'end' ? Math.max(VIEWPORT_PADDING, Math.min(rect.right - panelWidth, window.innerWidth - VIEWPORT_PADDING - panelWidth)) : Math.max(VIEWPORT_PADDING, Math.min(rect.left, window.innerWidth - VIEWPORT_PADDING - panelWidth))
    const top = rect.bottom + TRIGGER_GAP
    setLayout({ top, left, maxHeight: Math.max(160, Math.min(maxHeight, window.innerHeight - top - VIEWPORT_PADDING)) })
  }, [align, anchorRef, maxHeight, placement, width])

  useLayoutEffect(() => {
    if (!open) return
    updateLayout()
    window.addEventListener('resize', updateLayout)
    window.addEventListener('scroll', updateLayout, true)
    return () => {
      window.removeEventListener('resize', updateLayout)
      window.removeEventListener('scroll', updateLayout, true)
    }
  }, [open, updateLayout])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (canDismiss && !canDismiss()) return
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose, canDismiss])

  // 捕获阶段判外点：不拦任何事件，底下的按钮该收到的 click 一个不少。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      // 面板内控件（Select/菜单等）的浮层 portal 到 body 上，不在 panelRef 子树内；
      // 按全局浮层约定排除，否则点击选项会被当成外点，把整个卡片关掉。
      if (target instanceof Element && target.closest('[role="listbox"], [role="menu"], [data-floating-layer], [data-app-route-card-extension]')) return
      if (canDismiss && !canDismiss()) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open, onClose, canDismiss, anchorRef])

  if (!open) return null

  return createPortal(
    <div
      ref={panelRef}
      className="fixed flex flex-col overflow-hidden rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[var(--shadow-popover)] backdrop-blur-[22px]"
      style={{ top: layout.top, left: layout.left, width: Math.min(width, window.innerWidth - VIEWPORT_PADDING * 2), maxHeight: layout.maxHeight, zIndex }}
      // 锚点在头部悬浮卡里：面板是卡片的延伸，宿主卡片靠这个标记认它。
      data-app-route-card-extension=""
      role="dialog"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  )
}
