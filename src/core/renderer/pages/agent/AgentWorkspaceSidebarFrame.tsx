import { Children, Fragment, isValidElement, type ReactNode, useEffect, useRef } from 'react'
import { CollapsedSidebarRail } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { type ProjectSidebarPane, useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { useI18n } from '../../i18n'

/** 折叠轨条目允许页面用 fragment 包一层；这里摊平成数组，交给 CollapsedSidebarRail 分上下两卡。 */
function flattenCollapsedItems(node: ReactNode): ReactNode[] {
  return Children.toArray(node).flatMap((child) => {
    if (isValidElement(child) && child.type === Fragment) return Children.toArray((child.props as { children?: ReactNode }).children)
    return child
  })
}

type AgentWorkspaceSidebarFrameProps = {
  /** 持久化键：项目页左栏、全局页左栏、需求右栏各自独立记住折叠与宽度。 */
  pane: ProjectSidebarPane
  side?: 'left' | 'right'
  defaultWidth: number
  minWidth?: number
  maxWidth?: number
  minRestWidth?: number
  /** 折叠轨内容；列表项可调用 expand 让整栏展开。 */
  collapsedItems: (expand: () => void) => ReactNode
  /** 递增 token：外部动作（如点输入框附件）要求展开侧栏，例如在折叠态下打开右 rail 查看文件。 */
  expandToken?: number
  /** 递增 token：外部动作要求收起侧栏（如再点一次已经展开的改动卡片）。 */
  collapseToken?: number
  /** 折叠态变化回调：页面用它把折叠轨宽度让给覆盖在其下的内容（如对话轮次时间线）。 */
  onCollapsedChange?: (collapsed: boolean) => void
  children: ReactNode
}

/**
 * Agent 工作区侧栏外壳：项目页与全局页共用同一套折叠/拖宽逻辑。
 * 展开时与内容区之间是悬浮分隔线（hover 浮出折叠钮，按住可拖），折叠时换成 72px 悬浮轨。
 */
export function AgentWorkspaceSidebarFrame({ pane, side = 'left', defaultWidth, minWidth, maxWidth, minRestWidth, expandToken = 0, collapseToken = 0, onCollapsedChange, collapsedItems, children }: AgentWorkspaceSidebarFrameProps) {
  const { t } = useI18n()
  const sidebar = useProjectSidebar({ pane, side, defaultWidth, minWidth, maxWidth, minRestWidth })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const resizeTargetRef = useRef({
    measure: () => containerRef.current?.getBoundingClientRect().width ?? 0,
    apply: (widthPx: number) => {
      if (containerRef.current) containerRef.current.style.width = `${widthPx}px`
    },
  })
  const expand = () => sidebar.setCollapsed(false)

  useEffect(() => {
    if (!expandToken) return
    sidebar.setCollapsed(false)
  }, [expandToken, sidebar.setCollapsed])

  useEffect(() => {
    if (!collapseToken) return
    sidebar.setCollapsed(true)
  }, [collapseToken, sidebar.setCollapsed])

  useEffect(() => {
    onCollapsedChange?.(sidebar.collapsed)
  }, [onCollapsedChange, sidebar.collapsed])

  if (sidebar.collapsed) {
    // 没有可列出的条目时 CollapsedSidebarRail 自身只会渲染中间的展开按钮卡，样式与正常折叠态一致。
    const rail = (
      <CollapsedSidebarRail side={side} expandLabel={t('common.sidebar.expand')} onExpand={expand} overlay={side === 'right'} className={side === 'right' ? 'h-full w-full' : 'w-[72px] shrink-0'}>
        {flattenCollapsedItems(collapsedItems(expand))}
      </CollapsedSidebarRail>
    )
    // 右栏折叠后悬浮在内容区上，不占布局；留出滚动条宽度，让主内容滚动条停在最外侧。
    if (side === 'right') return <div className="pointer-events-none absolute inset-y-0 right-[var(--scrollbar-size)] z-30 w-[72px]">{rail}</div>
    return rail
  }

  const divider = <SidebarEdgeDivider side={side} collapsed={false} isResizing={sidebar.isResizing} onToggleCollapsed={() => sidebar.setCollapsed(true)} onStartResize={(event) => sidebar.startResize(event, resizeTargetRef.current)} />

  return (
    <>
      {side === 'right' ? divider : null}
      <div ref={containerRef} className="flex min-h-0 shrink-0" style={{ width: sidebar.resolvedWidth }}>
        {children}
      </div>
      {side === 'left' ? divider : null}
    </>
  )
}
