import { type PointerEvent as ReactPointerEvent, useRef } from 'react'

type SidebarEdgeDividerProps = {
  isResizing?: boolean
  /** 传入后支持双击折叠；省略时仅保留拖宽。 */
  onToggleCollapsed?: () => void
  onStartResize: (event: ReactPointerEvent<HTMLElement>) => void
}

/** 位移超过该距离视为拖宽，这一下不参与双击折叠判定。 */
const DRAG_THRESHOLD_PX = 8
/** 拖宽结束后的屏蔽窗口：连续两次拖宽各自的 click 也会凑成 dblclick。 */
const DRAG_GUARD_MS = 600
/**
 * 分隔线两侧的命中范围：没有折叠按钮后，拖宽与双击折叠全靠这条带子。
 * 滚动条永远贴在滚动容器右缘，也就是分隔线左侧；左侧只留 2px（只够盖住滚动条轨道的透明边），
 * 否则 20px 命中带会连滚动条滑块一起吞掉，鼠标按上去变成拖宽。
 * 右侧是另一个容器的左缘，不会有滚动条，保持 20px 方便抓分隔线。
 */
const HIT_SLOP_CLASS = '-left-0.5 -right-5'

/**
 * 紧靠式布局下侧栏与内容区之间的公共分隔线：整条带子按住可拖宽、双击折叠。
 * 悬浮时线提亮作为可交互提示；提示线本身不拦截指针，事件统一落在命中带上。
 */
export function SidebarEdgeDivider({ isResizing = false, onToggleCollapsed, onStartResize }: SidebarEdgeDividerProps) {
  const dragGuardUntilRef = useRef(0)

  const handleStripPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    onStartResize(event)
    const startX = event.clientX
    const startY = event.clientY
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
    }
    function onMove(moveEvent: PointerEvent) {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) return
      dragGuardUntilRef.current = Date.now() + DRAG_GUARD_MS
      cleanup()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
  }

  const handleStripDoubleClick = () => {
    if (!onToggleCollapsed || Date.now() < dragGuardUntilRef.current) return
    onToggleCollapsed()
  }

  return (
    <div className="group relative z-10 w-px shrink-0" role="separator" aria-orientation="vertical">
      <div className={`absolute inset-y-0 ${HIT_SLOP_CLASS} cursor-col-resize touch-none`} onPointerDown={handleStripPointerDown} onDoubleClick={handleStripDoubleClick} />
      <div className={`pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 bg-[color:var(--color-border)] transition-[width,background-color] ${isResizing ? 'w-[3px] bg-[color:var(--color-primary)]/55' : 'w-px group-hover:w-[3px] group-hover:bg-[color:var(--color-primary)]/35'}`} />
    </div>
  )
}
