import { PanelLeft } from 'lucide-react'
import { Children, Fragment, isValidElement, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CollapsedSidebarCard } from '../../components/project-sidebar/CollapsedSidebarCard'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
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
  /**
   * 与侧栏共享剩余空间的内容区（左栏时是右侧主内容，右栏时是对话区）。
   * 传入后 minRestWidth 按「侧栏 + 该内容区」的实际宽度计算，避免连左栏/应用外框一起算导致内容区被压窄。
   */
  restRef?: RefObject<HTMLElement | null>
  /** 折叠态卡片标题：传入后轨道多一个入口按钮，点开用浮层卡片展示展开态侧栏内容（children）。 */
  cardTitle?: string
  children: ReactNode
}

/**
 * Agent 工作区侧栏外壳：项目页与全局页共用同一套折叠/拖宽逻辑。
 * 展开时与内容区之间是悬浮分隔线（按住可拖宽，双击折叠），折叠时换成 40px 裸图标贴边轨。
 */
export function AgentWorkspaceSidebarFrame({ pane, side = 'left', defaultWidth, minWidth, maxWidth, minRestWidth, expandToken = 0, collapseToken = 0, onCollapsedChange, restRef, collapsedItems, cardTitle, children }: AgentWorkspaceSidebarFrameProps) {
  const { t } = useI18n()
  const containerRef = useRef<HTMLDivElement | null>(null)
  // 折叠轨卡片锚点：轨道按钮自己负责 toggle（与 code 页文件树卡同款）。
  const [cardAnchor, setCardAnchor] = useState<HTMLElement | null>(null)
  const toggleCard = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setCardAnchor((current) => (current === anchor ? null : anchor))
  }, [])
  // 侧栏与内容区共享的总宽：两边一起量，minRestWidth 才能落在内容区本身，而不是连左侧栏一起算。
  // 折叠态侧栏不占布局，内容区宽度本身就是总可用宽度，同样能测。
  const measureAvailable = useCallback((): number | null => {
    const rest = restRef?.current?.getBoundingClientRect().width ?? 0
    if (rest <= 0) return null
    const rail = containerRef.current?.getBoundingClientRect().width ?? 0
    // 取整避免过渡期间两端亚像素抖动引发重复测量。
    return Math.round(rail + rest)
  }, [restRef])
  const sidebar = useProjectSidebar({ pane, side, defaultWidth, minWidth, maxWidth, minRestWidth, getAvailableWidth: measureAvailable })
  const resizeTargetRef = useRef({
    measure: () => containerRef.current?.getBoundingClientRect().width ?? 0,
    apply: (widthPx: number) => {
      if (containerRef.current) containerRef.current.style.width = `${widthPx}px`
    },
    measureAvailable: () => measureAvailable() ?? window.innerWidth,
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

  // 展开后卡片已无意义（同一内容已在布局里），顺手关掉避免悬空。
  useEffect(() => {
    if (!sidebar.collapsed) setCardAnchor(null)
  }, [sidebar.collapsed])

  // 展开后重新测量：折叠时容器不在 DOM 里，量不到内容区宽度，需要按真实布局再钳制一次。
  useEffect(() => {
    if (!sidebar.collapsed) sidebar.syncToAvailable()
  }, [sidebar.collapsed, sidebar.syncToAvailable])

  // 左栏展开/收起或窗口缩放会改变对话区宽度：重新测量可用空间，让 minRestWidth 继续生效。
  useEffect(() => {
    const rest = restRef?.current
    if (!rest || typeof ResizeObserver === 'undefined') return
    let frame: number | null = null
    const observer = new ResizeObserver(() => {
      // 拖右 rail 时对话区每帧都在变，交给拖拽自身的钳制；折叠态也要跟踪，否则展开时用的是旧可用宽度。
      if (sidebar.isResizing) return
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        sidebar.syncToAvailable()
      })
    })
    observer.observe(rest)
    return () => {
      observer.disconnect()
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [restRef, sidebar.isResizing, sidebar.syncToAvailable])

  // 首帧不开启宽度过渡：页面进入时的自动校正直接落位，避免看到一次“重算位移”。
  const [transitionReady, setTransitionReady] = useState(false)
  useEffect(() => {
    const id = window.requestAnimationFrame(() => setTransitionReady(true))
    return () => window.cancelAnimationFrame(id)
  }, [])

  // 右下侧栏随对话区宽度重算时平滑过渡；拖拽期间关闭过渡，避免和指针实时宽度打架。
  const widthTransition = restRef && transitionReady && !sidebar.isResizing ? 'transition-[width] duration-200 ease-out' : ''

  // 右侧折叠轨要贴住窗口右缘：宿主页面（项目页外层 / 全局页）的左右内边距不一致，
  // 写死负边距会在某一侧内缩或被窗口裁掉，这里按工作区到视口的实测间距外扩。
  const rightRailRef = useRef<HTMLDivElement | null>(null)
  const [rightEdgeOffset, setRightEdgeOffset] = useState(0)
  useLayoutEffect(() => {
    if (side !== 'right' || !sidebar.collapsed) return
    const update = () => {
      const host = rightRailRef.current?.parentElement
      if (!host) return
      const gap = document.documentElement.clientWidth - host.getBoundingClientRect().right
      setRightEdgeOffset(Math.max(0, Math.round(gap)))
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [side, sidebar.collapsed])

  // 左侧同理：项目页外壳自带左右内边距，Agents 独立窗口没有；写死 -24/-32 会把轨道和标题行一起推出窗口。
  const leftRailHostRef = useRef<HTMLDivElement | null>(null)
  const [leftEdgeOffset, setLeftEdgeOffset] = useState(0)
  useLayoutEffect(() => {
    if (side !== 'left' || !sidebar.collapsed) return
    const update = () => {
      const host = leftRailHostRef.current?.parentElement
      if (!host) return
      setLeftEdgeOffset(Math.max(0, Math.round(host.getBoundingClientRect().left)))
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [side, sidebar.collapsed])

  if (sidebar.collapsed) {
    // 没有可列出的条目时 CollapsedSidebarRail 自身只会渲染中间的展开按钮，样式与正常折叠态一致。
    const rail = (
      <>
        <CollapsedSidebarRail side={side} expandLabel={t('common.sidebar.expand')} onExpand={expand} overlay={side === 'right'} className={side === 'right' ? 'h-full w-full' : 'w-10 shrink-0'} placeholderStyle={side === 'left' ? { marginLeft: -leftEdgeOffset } : undefined}>
          {cardTitle ? (
            <SidebarRailItem label={cardTitle} active={cardAnchor !== null} tooltipSide={side === 'right' ? 'left' : 'right'} onClick={toggleCard}>
              <PanelLeft className="h-3.5 w-3.5" strokeWidth={1.8} />
            </SidebarRailItem>
          ) : null}
          {flattenCollapsedItems(collapsedItems(expand))}
        </CollapsedSidebarRail>
        {cardTitle && cardAnchor ? (
          <CollapsedSidebarCard
            anchorElement={cardAnchor}
            railWidth={sidebar.railWidth}
            side={side}
            title={cardTitle}
            width={side === 'right' ? 380 : 320}
            maxHeight={560}
            expandLabel={t('common.sidebar.expand')}
            onExpand={() => {
              expand()
              setCardAnchor(null)
            }}
            onClose={() => setCardAnchor(null)}
          >
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px]">{children}</div>
          </CollapsedSidebarCard>
        ) : null}
      </>
    )
    // 右栏折叠后悬浮在内容区上，不占布局；整条轨道贴住窗口右缘。
    if (side === 'right')
      return (
        <div ref={rightRailRef} className="pointer-events-none absolute inset-y-0 z-30 w-10" style={{ right: -rightEdgeOffset }}>
          {rail}
        </div>
      )
    // display: contents 只做宿主测量（取父级工作区的左缘），不生成盒子，不影响 flex 布局。
    return (
      <div ref={leftRailHostRef} className="contents">
        {rail}
      </div>
    )
  }

  const divider = <SidebarEdgeDivider isResizing={sidebar.isResizing} onToggleCollapsed={() => sidebar.setCollapsed(true)} onStartResize={(event) => sidebar.startResize(event, resizeTargetRef.current)} />

  return (
    <>
      {side === 'right' ? divider : null}
      <div ref={containerRef} className={`flex min-h-0 shrink-0 ${widthTransition}`} style={{ width: sidebar.resolvedWidth }}>
        {children}
      </div>
      {side === 'left' ? divider : null}
    </>
  )
}
