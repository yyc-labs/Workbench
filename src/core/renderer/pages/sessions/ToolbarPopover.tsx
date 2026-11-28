import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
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
  children: ReactNode
}

/** 工具栏「紧凑按钮 + portal 浮层」通用面板：pointerdown 判外点关闭，Esc 关闭。 */
export function ToolbarPopover({ open, onClose, anchorRef, width = 360, maxHeight = 460, align = 'end', children }: ToolbarPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [layout, setLayout] = useState({ top: 0, left: 0, maxHeight })

  const updateLayout = () => {
    const rect = anchorRef.current?.getBoundingClientRect()
    if (!rect) return
    const panelWidth = Math.min(width, window.innerWidth - VIEWPORT_PADDING * 2)
    const left = align === 'end' ? Math.max(VIEWPORT_PADDING, Math.min(rect.right - panelWidth, window.innerWidth - VIEWPORT_PADDING - panelWidth)) : Math.max(VIEWPORT_PADDING, Math.min(rect.left, window.innerWidth - VIEWPORT_PADDING - panelWidth))
    const top = rect.bottom + TRIGGER_GAP
    setLayout({ top, left, maxHeight: Math.max(160, Math.min(maxHeight, window.innerHeight - top - VIEWPORT_PADDING)) })
  }

  useLayoutEffect(() => {
    if (!open) return
    updateLayout()
    window.addEventListener('resize', updateLayout)
    window.addEventListener('scroll', updateLayout, true)
    return () => {
      window.removeEventListener('resize', updateLayout)
      window.removeEventListener('scroll', updateLayout, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 overflow-hidden"
      style={{ zIndex: POPOVER_Z_INDEX }}
      // 锚点在头部悬浮卡里：面板是卡片的延伸，拦截 pointerdown 避免宿主卡片把这次点击判成外部点击后卸载。
      data-app-route-card-extension=""
      onPointerDown={(event) => {
        event.stopPropagation()
        if (panelRef.current?.contains(event.target as Node) || anchorRef.current?.contains(event.target as Node)) return
        onClose()
      }}
    >
      <div
        ref={panelRef}
        className="fixed flex flex-col overflow-hidden rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[var(--shadow-popover)] backdrop-blur-[22px]"
        style={{ top: layout.top, left: layout.left, width: Math.min(width, window.innerWidth - VIEWPORT_PADDING * 2), maxHeight: layout.maxHeight }}
        role="dialog"
      >
        {children}
      </div>
    </div>,
    document.body,
  )
}
