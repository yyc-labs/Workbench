import { ChevronLeft, ChevronRight } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useRef } from 'react'
import { useI18n } from '../../i18n'

type SidebarEdgeDividerProps = {
  /** 侧栏在窗口哪一侧：左栏收起箭头朝左，右栏收起箭头朝右。 */
  side?: 'left' | 'right'
  collapsed: boolean
  isResizing?: boolean
  onToggleCollapsed: () => void
  onStartResize: (event: ReactPointerEvent<HTMLElement>) => void
}

/** 按住折叠按钮多少像素后视为拖宽（低于阈值松开仍算点击折叠）。 */
const BUTTON_DRAG_THRESHOLD_PX = 8

/**
 * 紧靠式布局下侧栏与内容区之间的公共分隔线：悬浮提亮并可按住拖宽，
 * 悬浮时线正中浮出圆形折叠/展开按钮（按钮按住同样能拖宽）；折叠后按钮常驻。
 */
export function SidebarEdgeDivider({ side = 'left', collapsed, isResizing = false, onToggleCollapsed, onStartResize }: SidebarEdgeDividerProps) {
  const { t } = useI18n()
  const label = collapsed ? t('common.sidebar.expand') : t('common.sidebar.collapse')
  const Chevron = (side === 'left') !== collapsed ? ChevronLeft : ChevronRight
  const buttonDragRef = useRef<{ didDrag: boolean } | null>(null)

  const handleButtonPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (collapsed) return
    const startX = event.clientX
    const startY = event.clientY
    const state = { didDrag: false }
    buttonDragRef.current = state
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
    }
    function onMove(moveEvent: PointerEvent) {
      if (state.didDrag) return
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < BUTTON_DRAG_THRESHOLD_PX) return
      state.didDrag = true
      cleanup()
      onStartResize(event)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }

  const handleButtonClick = () => {
    if (buttonDragRef.current?.didDrag) return
    onToggleCollapsed()
  }

  const buttonStateClass = isResizing ? 'pointer-events-none opacity-0' : collapsed ? 'opacity-90' : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'

  return (
    <div className="group relative z-10 w-px shrink-0" role="separator" aria-orientation="vertical">
      <div
        className={`absolute inset-y-0 -left-1 -right-1 cursor-col-resize touch-none ${collapsed ? 'pointer-events-none' : ''}`}
        onPointerDown={(event) => {
          if (collapsed) return
          onStartResize(event)
        }}
      />
      <div className={`absolute inset-y-0 left-1/2 -translate-x-1/2 bg-[color:var(--color-border)] transition-[width,background-color] ${isResizing ? 'w-[3px] bg-[color:var(--color-primary)]/55' : 'w-px group-hover:w-[3px] group-hover:bg-[color:var(--color-primary)]/35'}`} />
      <button
        type="button"
        title={label}
        aria-label={label}
        className={`absolute left-1/2 top-1/2 inline-flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] text-[color:var(--color-muted-foreground)] shadow-[0_6px_18px_rgba(0,0,0,0.18)] transition-[opacity,color] hover:text-[color:var(--color-foreground)] ${buttonStateClass}`}
        onPointerDown={handleButtonPointerDown}
        onClick={handleButtonClick}
      >
        <Chevron className="h-3.5 w-3.5" strokeWidth={1.8} />
      </button>
    </div>
  )
}
