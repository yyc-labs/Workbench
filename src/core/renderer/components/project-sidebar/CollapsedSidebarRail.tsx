import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Children, type CSSProperties, cloneElement, isValidElement, type ReactElement, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingAnchorRect } from '../../hooks/useFloatingAnchorRect'
import { Tooltip } from '../ui/tooltip'

type CollapsedSidebarRailProps = {
  expandLabel: string
  onExpand: () => void
  /** 轨道在窗口哪一侧：决定贴边方向、展开箭头方向与 tooltip 翻转。 */
  side?: 'left' | 'right'
  /** flex 布局下需自带宽度（与 PROJECT_SIDEBAR_RAIL_WIDTH 一致）；grid 布局可由轨道决定 */
  className?: string
  /** 布局占位列的附加样式（贴边外扩时由宿主按实测边距设置负 margin，别写死页面内边距）。 */
  placeholderStyle?: CSSProperties
  /** 轻量状态位（SidebarRailItem 列表），均分在展开按钮上下，超出高度在列内自动滚动 */
  children?: ReactNode
  /** 宿主容器被隐藏但组件仍挂载时（如 Detail 的非激活 pane），轨迹必须退出 portal，否则会盖在其他内容上。 */
  visible?: boolean
  /** 悬浮到内容区上：占位列不参与布局时由外层定位；轨道本身可点，空白处放行底层滚动/点击。 */
  overlay?: boolean
  /** 作为文件树拖拽的「保存为工作集」落点（仅代码页文件树折叠轨使用）。 */
  dropZone?: boolean
}

type RailChipPosition = 'single' | 'top' | 'middle' | 'bottom'

/** 贴边侧永远直角；只有整列最上/最下的外端在远离贴边侧做圆角，接缝处保持直角。 */
const RAIL_CHIP_ROUNDING = {
  left: {
    single: 'rounded-r-[10px]',
    top: 'rounded-tr-[10px]',
    middle: '',
    bottom: 'rounded-br-[10px]',
  },
  right: {
    single: 'rounded-l-[10px]',
    top: 'rounded-tl-[10px]',
    middle: '',
    bottom: 'rounded-bl-[10px]',
  },
} as const

function railChipRounding(edgeSide: 'left' | 'right', position: RailChipPosition): string {
  return RAIL_CHIP_ROUNDING[edgeSide][position]
}

/** 给折叠轨里的条目注入它在整列中的位置；非 SidebarRailItem 子节点原样放行。 */
function withRailPosition(child: ReactNode, edgePosition: RailChipPosition): ReactNode {
  if (!isValidElement(child)) return child
  return cloneElement(child as ReactElement<{ edgePosition?: RailChipPosition }>, { edgePosition })
}

/**
 * 折叠态侧栏：贴边轨。按钮沿轨道外缘（窗口侧）排布的 40×40 纯图标块，
 * 默认透明、悬停中性底、选中软蓝；名称与完整路径全部走悬停 tooltip。
 * 展开按钮恒在轨道垂直中线，条目均分上下、超高各自滚动。
 * 轨道本体无卡片、无边框、无阴影；仍 portal 到 body 按占位列矩形 fixed 渲染，保持 overlay 与可见性语义。
 */
export function CollapsedSidebarRail({ expandLabel, onExpand, side = 'left', className, placeholderStyle, children, visible = true, overlay = false, dropZone = false }: CollapsedSidebarRailProps) {
  const ExpandIcon = side === 'left' ? ChevronRight : ChevronLeft
  const items = Children.toArray(children).filter(Boolean)
  const splitIndex = Math.floor(items.length / 2)
  const topItems = items.slice(0, splitIndex).map((child, index) => withRailPosition(child, index === 0 ? 'top' : 'middle'))
  const bottomItems = items.slice(splitIndex).map((child, index, array) => withRailPosition(child, index === array.length - 1 ? 'bottom' : 'middle'))
  // 展开块夹在上下两组之间：只有它处于整列最上/最下时才保留外端圆角。
  const expandPosition: RailChipPosition = topItems.length === 0 ? (bottomItems.length === 0 ? 'single' : 'top') : bottomItems.length === 0 ? 'bottom' : 'middle'
  const expandRounding = railChipRounding(side, expandPosition)
  const alignRow = side === 'left' ? 'justify-start' : 'justify-end'
  const pointerClass = overlay ? 'pointer-events-auto' : ''
  const groupClass = `flex min-h-0 max-h-full flex-col gap-1 overflow-x-hidden overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${pointerClass}`
  const chipClass = `inline-flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] ${expandRounding}`
  const { ref, rect } = useFloatingAnchorRect<HTMLDivElement>()
  return (
    <>
      {/* 布局占位列保持宽度与位置；轨道本体 portal 到 body。 */}
      <div ref={ref} style={placeholderStyle} className={`h-full min-h-0 ${className ?? ''}`} aria-hidden="true" />
      {visible && rect
        ? createPortal(
            <div data-working-set-drop-zone={dropZone ? '' : undefined} className={`fixed ${overlay ? 'pointer-events-none' : ''}`} style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height, zIndex: 40 }}>
              <div className={`grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] ${overlay ? 'pointer-events-none' : ''}`}>
                <div className={`flex min-h-0 w-full items-end ${alignRow}`}>{topItems.length > 0 ? <div className={groupClass}>{topItems}</div> : null}</div>
                <div role="group" aria-label={expandLabel} className={`flex ${alignRow} ${pointerClass}`}>
                  <Tooltip content={expandLabel} side={side === 'left' ? 'right' : 'left'} className="block">
                    <button type="button" onClick={onExpand} aria-label={expandLabel} className={chipClass}>
                      <ExpandIcon className="h-[18px] w-[18px]" strokeWidth={1.8} />
                    </button>
                  </Tooltip>
                </div>
                <div className={`flex min-h-0 w-full items-start ${alignRow}`}>{bottomItems.length > 0 ? <div className={groupClass}>{bottomItems}</div> : null}</div>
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
  /** 窄轨在右栏时 tooltip 要往左翻；同时决定贴边侧（圆角只出现在远离贴边侧）。 */
  tooltipSide?: 'left' | 'right'
  /** 整列中的位置：接缝处不圆角，只有最上/最下的外端保留外侧圆角。 */
  edgePosition?: RailChipPosition
  children: ReactNode
}

/** 折叠轨条目：40×40 纯图标块，透明底、悬停中性底、选中软蓝；名称走 tooltip。 */
export function SidebarRailItem({ label, onClick, active = false, className, tooltipSide = 'right', edgePosition = 'single', children }: SidebarRailItemProps) {
  const edgeSide = tooltipSide === 'right' ? 'left' : 'right'
  const rounding = railChipRounding(edgeSide, edgePosition)
  return (
    <Tooltip content={label} side={tooltipSide}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden text-[12px] font-semibold leading-none transition-colors [&_svg]:h-4 [&_svg]:w-4 ${rounding} ${active ? 'bg-[color:var(--color-primary)]/15 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'} ${className ?? ''}`}
      >
        {children}
      </button>
    </Tooltip>
  )
}
