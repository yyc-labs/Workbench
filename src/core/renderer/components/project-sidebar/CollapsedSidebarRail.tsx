import type { ReactNode } from 'react'
import { Tooltip } from '../ui/tooltip'
import { SidebarRailButton } from './SidebarRailButton'

type CollapsedSidebarRailProps = {
  expandLabel: string
  onExpand: () => void
  /** 轨道在窗口哪一侧：右栏折叠时展开按钮的箭头方向要翻。 */
  side?: 'left' | 'right'
  /** flex 布局下需自带宽度（如 w-11）；grid 布局可由轨道决定 */
  className?: string
  /** 轻量状态位（SidebarRailItem 列表），超出高度自动滚动 */
  children?: ReactNode
}

/** 折叠态侧栏：保留一条窄轨，展开按钮悬浮在轨中线（与展开态同一位置），状态点沿轨上下铺。 */
export function CollapsedSidebarRail({ expandLabel, onExpand, side = 'left', className, children }: CollapsedSidebarRailProps) {
  return (
    <div className={`relative flex h-full min-h-0 flex-col items-center py-2 ${className ?? ''}`}>
      {children ? <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{children}</div> : null}
      <SidebarRailButton side={side} collapsed onClick={onExpand} className="absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2" ariaLabel={expandLabel} />
    </div>
  )
}

type SidebarRailItemProps = {
  label: string
  onClick: () => void
  active?: boolean
  /** 附加样式（如状态着色 class） */
  className?: string
  /** 窄轨在右栏时 tooltip 要往左翻。 */
  tooltipSide?: 'left' | 'right'
  children: ReactNode
}

export function SidebarRailItem({ label, onClick, active = false, className, tooltipSide = 'right', children }: SidebarRailItemProps) {
  return (
    <Tooltip content={label} side={tooltipSide}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] text-[11px] font-semibold transition-colors ${active ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'} ${className ?? ''}`}
      >
        {children}
      </button>
    </Tooltip>
  )
}
