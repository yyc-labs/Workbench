import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Children, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingAnchorRect } from '../../hooks/useFloatingAnchorRect'
import { useI18n } from '../../i18n'
import { Tooltip } from '../ui/tooltip'

type CollapsedSidebarRailProps = {
  expandLabel: string
  onExpand: () => void
  /** 轨道在窗口哪一侧：右栏折叠时展开按钮的箭头方向要翻，tooltip 也要往左翻。 */
  side?: 'left' | 'right'
  /** flex 布局下需自带宽度（与 PROJECT_SIDEBAR_RAIL_WIDTH 一致）；grid 布局可由轨道决定 */
  className?: string
  /** 轻量状态位（SidebarRailItem 列表），均分在展开按钮上下，超出高度在卡片内自动滚动 */
  children?: ReactNode
  /** 宿主容器被隐藏但组件仍挂载时（如 Detail 的非激活 pane），悬浮卡必须退出 portal，否则会盖在其他内容上。 */
  visible?: boolean
  /** 悬浮到内容区上：占位列不参与布局时由外层定位；卡片本身仍可点，空白处放行底层滚动/点击。 */
  overlay?: boolean
}

/**
 * 折叠态侧栏：三个独立悬浮卡片自上而下排列（上条目卡 / 展开按钮卡 / 下条目卡），卡间留 gap，与会话页操作轨同款质感。
 * 展开按钮卡恒在轨道列绝对垂直中线（上下行等高 1fr）；条目均分两卡，奇数时下方多一个，无条目的卡不渲染。
 * 卡片本体 portal 到 body 按占位列矩形做 fixed 渲染，阴影不再被 overflow-hidden / contain 祖先链截断。
 */
export function CollapsedSidebarRail({ expandLabel, onExpand, side = 'left', className, children, visible = true, overlay = false }: CollapsedSidebarRailProps) {
  const { t } = useI18n()
  const ExpandIcon = side === 'left' ? ChevronRight : ChevronLeft
  const items = Children.toArray(children).filter(Boolean)
  const splitIndex = Math.floor(items.length / 2)
  const cardClass = `flex min-h-0 flex-col items-center gap-1 rounded-[22px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] px-1.5 py-2 shadow-[var(--shadow-popover)] backdrop-blur-md ${overlay ? 'pointer-events-auto' : ''}`
  const itemsCardClass = `${cardClass} max-h-full overflow-x-hidden overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`
  const topItems = items.slice(0, splitIndex)
  const bottomItems = items.slice(splitIndex)
  const { ref, rect } = useFloatingAnchorRect<HTMLDivElement>()
  return (
    <>
      {/* 布局占位列保持宽度与位置；卡片本体 portal 到 body，阴影不被容器边缘截断。 */}
      <div ref={ref} className={`h-full min-h-0 ${className ?? ''}`} aria-hidden="true" />
      {visible && rect
        ? createPortal(
            <div className={`fixed ${overlay ? 'pointer-events-none' : ''}`} style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height, zIndex: 40 }}>
              <div className={`relative grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] justify-items-center gap-2 ${overlay ? 'pointer-events-none' : ''}`}>
                <div className="flex min-h-0 w-full items-end justify-center">{topItems.length > 0 ? <div className={itemsCardClass}>{topItems}</div> : null}</div>
                <div role="group" aria-label={expandLabel} className={cardClass}>
                  <Tooltip content={expandLabel} side={side === 'left' ? 'right' : 'left'}>
                    <button
                      type="button"
                      onClick={onExpand}
                      aria-label={expandLabel}
                      className="inline-flex w-12 shrink-0 flex-col items-center gap-0.5 rounded-t-[14px] rounded-b-[12px] px-1 py-1.5 text-[10px] leading-none text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]"
                    >
                      <ExpandIcon className="h-4 w-4" strokeWidth={1.8} />
                      <span className="max-w-full truncate">{t('common.sidebar.expandShort')}</span>
                    </button>
                  </Tooltip>
                </div>
                <div className="flex min-h-0 w-full items-start justify-center">{bottomItems.length > 0 ? <div className={itemsCardClass}>{bottomItems}</div> : null}</div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

type SidebarRailItemProps = {
  label: string
  /** 透传点击事件：需要按按钮矩形给悬浮卡定位/做 toggle 的条目（如代码页文件树卡）会用到 currentTarget。 */
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void
  active?: boolean
  /** 附加样式（如状态着色 class） */
  className?: string
  /** 窄轨在右栏时 tooltip 要往左翻。 */
  tooltipSide?: 'left' | 'right'
  children: ReactNode
}

/** 折叠轨条目：与会话操作轨同款「图标 + 短文字」竖排按钮，文字超长截断、悬停 tooltip 看全名。 */
export function SidebarRailItem({ label, onClick, active = false, className, tooltipSide = 'right', children }: SidebarRailItemProps) {
  return (
    <Tooltip content={label} side={tooltipSide}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className={`inline-flex w-12 shrink-0 flex-col items-center gap-0.5 rounded-t-[14px] rounded-b-[12px] px-1 py-1.5 text-[10px] leading-none transition-colors ${active ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'} ${className ?? ''}`}
      >
        <span className="inline-flex h-4 w-full items-center justify-center text-[11px] font-semibold">{children}</span>
        <span className="max-w-full truncate">{label}</span>
      </button>
    </Tooltip>
  )
}
