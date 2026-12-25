import { ArrowLeft, ArrowRight, Copy, Fullscreen, Globe, GripVertical, Highlighter, Layers, Loader2, LocateFixed, Maximize2, Minimize2, Minus, PanelRight, PictureInPicture2, Pin, PinOff, Plus, RotateCw, Square, X } from 'lucide-react'
import { type CSSProperties, Fragment, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BrowserPanelAnnotation } from '../../../shared/browserPanel/annotation'
import { BROWSER_PANEL_HEADER_HEIGHT } from '../../../shared/browserPanel/geometry'
import { resolveProjectAccentKey } from '../../../shared/types/project'
import { useWindowDrag } from '../../app/useWindowDrag'
import { useAgentBrowserStatus } from '../../hooks/useAgentBrowserStatus'
import { useI18n } from '../../i18n'
import { isAgentThreadBusy } from '../../lib/agentRuntimeState'
import { APP_HOST_SHORTCUT_EVENT } from '../../lib/appHostShortcut'
import { annotationToContextNote, requestAgentContextNotes } from '../../lib/browserAnnotationContext'
import { registerBrowserPanelGestureHandler, setBrowserPanelGuestRect } from '../../lib/browserPanelGuestBridge'
import {
  type BrowserPanelGroup,
  type BrowserPanelGuestDragState,
  type BrowserPanelMode,
  type BrowserPanelRect,
  type BrowserPanelResizeEdge,
  type BrowserPanelTab,
  type BrowserTabDropSide,
  browserPanelTabGroup,
  browserPanelTabViewMode,
  browserTabLabel,
  clampBrowserPanelDockWidth,
  clampBrowserPanelFloatRect,
  matchesBrowserFullscreenShortcut,
  matchesBrowserImmersiveShortcut,
  resizeBrowserPanelFloatRect,
  resolveBrowserPanelFullscreenLevel,
  shouldCloseBrowserAnnotation,
  stepBrowserPanelGuestDrag,
} from '../../lib/browserPanelModel'
import { BROWSER_SEARCH_ENGINES, type BrowserSearchEngine, buildBrowserSearchUrl, resolveBrowserAddressInput } from '../../lib/browserPanelSearch'
import { readBrowserPanelExpandedGroups, writeBrowserPanelExpandedGroups } from '../../lib/browserPanelStorage'
import { readBrowserPanelViewport } from '../../lib/browserPanelViewport'
import { beginBrowserTabDrag, endBrowserTabDrag, isBrowserTabDragActive, readBrowserTabDrag, writeBrowserTabDrag } from '../../lib/browserTabDrag'
import type { PreviewMouseGestureMessage } from '../../lib/previewMouseGesture'
import { useAppStore } from '../../stores/appStore'
import { ContextCascader } from '../ui/ContextCascader'
import { toast } from '../ui/toast'
import { BrowserPanelAnnotationTray } from './BrowserPanelAnnotationTray'
import { BrowserPanelBusyState } from './BrowserPanelBusyState'
import { BrowserPanelDownloads } from './BrowserPanelDownloads'
import { BrowserPanelGuest } from './BrowserPanelGuest'
import { BrowserPanelNewTabCards } from './BrowserPanelNewTabCards'
import { browserFaviconOrigin, useBrowserPanelFavicons } from './useBrowserPanelFavicons'

/**
 * 内置浏览器面板。
 *
 * 页面本体在主进程 WebContentsView 里，盖在宿主 DOM 之上；这里的 DOM 只有头部/工具栏/
 * 占位与错误卡。所有导航走 IPC，地址/标题/前进后退/加载态由主进程事件回填。
 *
 * 三种形态共用一个 DOM 节点：
 * - docked：贴住页面第三列槽位；
 * - floating：悬浮，可拖动标题区、四边拉伸；上边界停在应用窗口头部下方；
 * - embedded：内嵌在 Agent 页右栏的浏览器 tab 里（随 rail 排版，不渲染关闭/悬浮/拖宽等面板级控件）。
 *
 * 全屏查看（`is-fullscreen`，头部按钮 / F11）与「只看网页」（`is-immersive`，Shift+F11）不属于形态：
 * 三种宿主都有这两档 —— 全屏的是承载面板的窗口（主窗口或卡片窗），面板改成铺满窗口，
 * 无头部档再把面板自己的头部/工具栏一起隐去。
 */

export interface BrowserPanelProps {
  /** 内嵌在 Agent 右栏：随 rail 排版，不渲染关闭/悬浮/拖宽等面板级控件（全屏两档仍有）。 */
  embedded?: boolean
  /** 顶层卡片窗（独立置顶 BrowserWindow）：铺满窗口、无面板级拖动/缩放，关闭 = 收起窗口。 */
  detached?: boolean
  projectId: string
  /** 右栏当前会话 id：「+」在项目经理组里新建标签时优先归到这个会话，和 Agent 双向可操作。 */
  agentThreadId?: string | null
  visible?: boolean
  mode?: BrowserPanelMode
  dockWidth?: number
  floatRect?: BrowserPanelRect
  /** 停靠槽位的视口矩形；只有停靠形态才会用到。 */
  dockRect?: BrowserPanelRect | null
  /** 当前页面能不能停靠（无槽位时只能悬浮）。 */
  canDock?: boolean
  /** 停靠槽位处于零间距布局：只保留外侧圆角。 */
  dockFlush?: boolean
  onSetMode?: (mode: BrowserPanelMode) => void
  onSetDockWidth?: (width: number) => void
  onSetFloatRect?: (rect: BrowserPanelRect) => void
  /** 顶层卡片窗当前是否置顶档（仅 detached 用）。 */
  cardPinned?: boolean
  /** 顶层卡片窗切置顶档/普通窗口档（仅 detached 用）。 */
  onToggleCardPinned?: () => void
  /** 顶层卡片窗当前是否最大化（仅 detached 用）。 */
  cardMaximized?: boolean
  /** 顶层卡片窗最大化/还原（仅 detached 用）。 */
  onToggleCardMaximized?: () => void
  /** 收起面板（Ctrl+B / 关闭按钮）。 */
  onClose?: () => void
}

const RESIZE_STRIP = 8
/** 标签总数上限；空间不足时标签等比压缩，不因宽度禁止新建。 */
const MAX_BROWSER_TABS = 15
/** 关闭标签后宽度收回的过渡时长，与 browser-panel.css 保持一致。 */
const RELAX_TABS_MS = 220
const ZERO_RECT = { x: 0, y: 0, width: 0, height: 0 }
const EMPTY_ANNOTATIONS: BrowserPanelAnnotation[] = []
/** 压在内置浏览器之上的应用浮层（DOM 浮层永远盖不过原生视图，相交时视图让位）。 */
const BROWSER_PANEL_OVERLAY_SELECTOR = '.app-route-card, [data-app-route-card-extension], [role="menu"], [role="listbox"], [role="dialog"]'
/**
 * 全屏时的让位名单：面板铺满整个窗口，页面级浮层（路由操作卡、文件快捷卡）本来就压在
 * 面板下面，用户也点不到它们，再让位只会把整屏网页变成空白。只保留真正盖在最上层的
 * 菜单/弹窗：它们是 body 级 portal，全屏时也得能看得见。
 */
const BROWSER_PANEL_FULLSCREEN_OVERLAY_SELECTOR = '[role="menu"], [role="listbox"], [role="dialog"]'

type DragState = { pointerX: number; pointerY: number; startRect: BrowserPanelRect; frameId: number }

const FLOAT_RESIZE_EDGES: BrowserPanelResizeEdge[] = ['left', 'right', 'top', 'bottom']

function edgeStyle(edge: BrowserPanelResizeEdge): CSSProperties {
  // 命中区必须落在面板内部：面板 overflow: hidden，负偏移会被裁掉。
  switch (edge) {
    case 'left':
      return { left: 0, top: 0, bottom: 0, width: RESIZE_STRIP, cursor: 'col-resize' }
    case 'right':
      return { right: 0, top: 0, bottom: 0, width: RESIZE_STRIP, cursor: 'col-resize' }
    case 'top':
      return { top: 0, left: 0, right: 0, height: RESIZE_STRIP, cursor: 'row-resize' }
    case 'bottom':
      return { bottom: 0, left: 0, right: 0, height: RESIZE_STRIP, cursor: 'row-resize' }
  }
}

interface BrowserPanelGroupSection {
  id: BrowserPanelGroup
  label: string
  tabs: BrowserPanelTab[]
  /** 项目组的强调色；用户组与未知项目为空。 */
  accent?: string
}

/** 内嵌标签条的分组药丸：胶囊更方、项目组带强调色圆点，点击展开/收起该组标签。 */
function BrowserPanelGroupCapsule({
  groupId,
  label,
  count,
  accent,
  active = false,
  expanded = false,
  onClick,
  onContextMenu,
}: {
  groupId?: string
  label: string
  count: number
  accent?: string
  active?: boolean
  expanded?: boolean
  onClick?: () => void
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <button
      type="button"
      className={`browser-panel-group-tab${active ? ' is-active' : ''}${expanded ? ' is-expanded' : ''}${accent ? ' has-accent' : ''}`}
      style={accent ? ({ '--group-accent': accent } as CSSProperties) : undefined}
      data-browser-group-id={groupId}
      onClick={onClick}
      onContextMenu={onContextMenu}
      tabIndex={onClick ? undefined : -1}
      title={label}
      aria-label={label}
    >
      {accent ? <span className="browser-panel-group-dot" aria-hidden="true" /> : null}
      <span className="browser-panel-group-tab-label">{label}</span>
      <span className="browser-panel-group-tab-count">{count}</span>
    </button>
  )
}

export function BrowserPanel({
  embedded = false,
  detached = false,
  projectId,
  agentThreadId = null,
  visible = true,
  mode = 'docked',
  dockWidth = 0,
  floatRect = ZERO_RECT,
  dockRect = null,
  canDock = false,
  dockFlush = false,
  onSetMode,
  onSetDockWidth,
  onSetFloatRect,
  cardPinned = true,
  onToggleCardPinned,
  cardMaximized = false,
  onToggleCardMaximized,
  onClose,
}: BrowserPanelProps) {
  const { t } = useI18n()
  // 宿主标记：内嵌在 rail 时由 rail 版式发布，卡片窗是独立顶层宿主。
  const viewHost = detached ? 'card' : embedded ? 'rail' : 'panel'
  // 面板全屏（状态来自主进程的窗口事件）：全屏时卡片窗拖动、悬浮拖动与拉伸都要停用，
  // 面板也会改成铺满窗口的布局。
  const fullscreen = useAppStore((s) => s.browserPanelFullscreen)
  const immersive = useAppStore((s) => s.browserPanelImmersive)
  const setFullscreen = useAppStore((s) => s.setBrowserPanelFullscreen)
  const setImmersive = useAppStore((s) => s.setBrowserPanelImmersive)
  // 三档：off 普通面板 / chrome 窗口全屏（保留头部）/ immersive 全屏且只剩网页。
  // 三个宿主（悬浮/停靠、Agent 右 rail、卡片窗）都能进这两档：全屏的全是承载面板的窗口。
  const fullscreenLevel = resolveBrowserPanelFullscreenLevel(fullscreen, immersive)
  const activeFullscreen = fullscreenLevel !== 'off'
  const activeImmersive = fullscreenLevel === 'immersive'
  // 卡片窗没有系统标题栏：header 兼作窗口拖动区。这里走渲染层拖动（按屏幕坐标移动
  // 窗口），不用 -webkit-app-region：系统拖拽区在卡片窗上命中不稳定，抓手/空白处
  // 时常按下去拖不动。标签、按钮等 data-no-drag 目标照常可点。
  const cardWindowDrag = useWindowDrag({ enabled: detached && !activeFullscreen, ignoreSelector: '[data-no-drag="true"]', doubleClickMaximize: false })
  const tabs = useAppStore((s) => s.browserPanelTabs)
  const tabIconUrls = useMemo(() => tabs.map((tab) => tab.url), [tabs])
  const tabIcons = useBrowserPanelFavicons(tabIconUrls)
  const activeTabId = useAppStore((s) => s.browserPanelActiveTabId)
  const history = useAppStore((s) => s.browserPanelHistory)
  const favorites = useAppStore((s) => s.browserPanelFavorites)
  const addFavorite = useAppStore((s) => s.addBrowserPanelFavorite)
  const removeFavoriteLink = useAppStore((s) => s.removeBrowserPanelFavorite)
  const searchEngine = useAppStore((s) => s.browserPanelSearchEngine)
  const setSearchEngine = useAppStore((s) => s.setBrowserPanelSearchEngine)
  const viewModeRules = useAppStore((s) => s.browserPanelViewModeRules)
  const switchingViewModeTabId = useAppStore((s) => s.browserPanelSwitchingViewModeTabId)
  const setTabViewMode = useAppStore((s) => s.setBrowserPanelTabViewMode)
  const group = useAppStore((s) => s.browserPanelGroup)
  const projects = useAppStore((s) => s.projects)
  const viewStates = useAppStore((s) => s.browserPanelViewStates)
  const setGroup = useAppStore((s) => s.setBrowserPanelGroup)
  const removeHistoryEntry = useAppStore((s) => s.removeBrowserPanelHistoryEntry)
  const setActiveTab = useAppStore((s) => s.setActiveBrowserPanelTab)
  const openAgentTabInBrowserCard = useAppStore((s) => s.openAgentTabInBrowserCard)
  const stopFocus = useAppStore((s) => s.stopBrowserPanelFocus)
  const closeTab = useAppStore((s) => s.closeBrowserPanelTab)
  const reorderTab = useAppStore((s) => s.reorderBrowserPanelTab)
  const closeGroupTabs = useAppStore((s) => s.closeBrowserPanelGroupTabs)
  const openTab = useAppStore((s) => s.openBrowserPanelTab)
  const openUrl = useAppStore((s) => s.openBrowserUrlInPanel)
  const updateTab = useAppStore((s) => s.updateBrowserPanelTab)
  const annotationsByTab = useAppStore((s) => s.browserPanelAnnotations)
  const annotatingTabId = useAppStore((s) => s.browserPanelAnnotatingTabId)
  const setAnnotatingTabId = useAppStore((s) => s.setBrowserPanelAnnotatingTabId)
  const removeAnnotation = useAppStore((s) => s.removeBrowserPanelAnnotation)

  const runtimeSessions = useAppStore((s) => s.agentRuntimeSessions)
  const browserStatus = useAgentBrowserStatus()
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
  const groupTabs = useMemo(() => tabs.filter((tab) => browserPanelTabGroup(tab) === group), [tabs, group])
  const activeState = activeTab ? viewStates[activeTab.id] : undefined
  // 视图重建瞬间 state.url 可能为空串，不能盖掉标签自身已记录的地址。
  const activeUrl = activeState?.url || activeTab?.url || ''
  // 「AI 正在用的标签」：所属会话有进行中的运行（含排队/等待审批）。
  // 应用内面板/rail 不展示这种页面（展示会按面板尺寸挤变形），只给提示；独立卡片窗照常展示。
  const agentBusy = !detached && activeTab?.owner === 'agent' && Boolean(activeTab.threadId) && isAgentThreadBusy(runtimeSessions, activeTab.threadId as string)
  const busyTabViewport = agentBusy && activeTab ? (browserStatus?.tabs.find((tab) => tab.id === activeTab.id)?.viewport ?? null) : null
  const viewTabId = activeTab?.url && !agentBusy ? activeTab.id : null
  const activeViewMode = activeTab ? browserPanelTabViewMode(activeTab, viewModeRules) : 'webcontentsview'

  const panelRef = useRef<HTMLDivElement | null>(null)
  const publishedTabRef = useRef<string | null>(null)
  const focusedTabRef = useRef<string | null>(null)
  const boundsFrameRef = useRef<number | null>(null)
  const overlapHiddenRef = useRef(false)
  const lastBoundsLogRef = useRef(0)

  /** 「AI 正在用的标签」：在独立浏览器窗按运行视口 1:1 打开（非置顶）；运行结束会自动取回。 */
  const openAgentTabInCard = useCallback(
    (tabId: string) => {
      const header = panelRef.current?.querySelector<HTMLElement>('.browser-panel-header')
      openAgentTabInBrowserCard(tabId, { chromeHeight: header?.offsetHeight ?? BROWSER_PANEL_HEADER_HEIGHT })
    },
    [openAgentTabInBrowserCard],
  )
  const [addressDraft, setAddressDraft] = useState('')
  const [addressFocused, setAddressFocused] = useState(false)
  /** 手动输入的网址加载失败时，自动回退到所选引擎搜索该输入。 */
  const pendingSearchFallbackRef = useRef<{ url: string; query: string; engine: BrowserSearchEngine } | null>(null)
  // 内嵌右栏时标签条按「用户 / 各项目」分组：点击分组药丸就地展开/收起该组标签。
  // 展开记忆落 localStorage；标签条够宽、能一次放下全部标签时直接全展开。
  const [expandedGroups, setExpandedGroups] = useState<string[]>(() => readBrowserPanelExpandedGroups())
  const expandedGroupSet = useMemo(() => new Set(expandedGroups), [expandedGroups])
  const [stripFitsAll, setStripFitsAll] = useState(false)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const measureRef = useRef<HTMLDivElement | null>(null)
  // 标签条两端渐隐：滚轮纵向量在这里被转成横向滚动（lib/wheelAxisScroll），
  // 用渐隐告诉用户「两侧还有标签」，否则标签条看起来就是被截断了。
  const [stripEdges, setStripEdges] = useState({ start: false, end: false })
  // 关标签后短暂锁定标签宽度：关末尾时均分拉长、关其它时保持原宽，关闭按钮都停在原坐标；
  // 鼠标离开 header 后平滑收回统一宽度。
  const [stretchTabWidth, setStretchTabWidth] = useState<number | null>(null)
  const [relaxingTabs, setRelaxingTabs] = useState(false)
  const relaxTimerRef = useRef<number | null>(null)
  // 标签条内拖拽排序：拖到哪张标签的前/后，插入线就地提示。
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ tabId: string; side: BrowserTabDropSide } | null>(null)
  // 右键胶囊的关闭全部标签卡片：第一下只改文案，第二下才真正关闭。
  const [groupMenu, setGroupMenu] = useState<{ group: BrowserPanelGroup; label: string; x: number; y: number } | null>(null)
  const [groupMenuArmed, setGroupMenuArmed] = useState(false)
  /** 标签右键菜单：提供「切换视图引擎」（仅用户标签）。 */
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number } | null>(null)
  /** 标注列表卡片的锚点：按钮矩形，卡片按它向下展开（避开原生视图）。 */
  const [annotationTray, setAnnotationTray] = useState<{ left: number; right: number; top: number; bottom: number } | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const resizeRef = useRef<{ pointerX: number; pointerY: number; startRect: BrowserPanelRect; edge: BrowserPanelResizeEdge; frameId: number } | null>(null)
  const dockResizeRef = useRef<{ pointerX: number; startWidth: number; frameId: number } | null>(null)
  const guestDragRef = useRef<BrowserPanelGuestDragState | null>(null)
  /** 停靠形态下正在进行的 Ctrl/⌘+右键序列：这一轮整体交回应用级手势，只吞掉收尾的 contextmenu。 */
  const dockedGuestGestureRef = useRef(false)
  // 主进程是否已接管本轮访客拖动：接管期间原生视图由主进程直接 setBounds，
  // renderer 再出版会用滞后一帧的矩形把视图拉回去，所以这里必须抑制出版。
  const guestDragMainRef = useRef(false)
  const guestDragTabRef = useRef<string | null>(null)
  const guestDragFrameRef = useRef<number | null>(null)
  const guestDragRectRef = useRef<BrowserPanelRect | null>(null)
  const floatRectRef = useRef(floatRect)
  // 有效形态（无停靠槽位时自动悬浮）只在 prop 上；store 里的 geometry.mode 可能是过期的 docked。
  const modeRef = useRef(mode)
  modeRef.current = mode
  // 全局层的 visible 可能被 Agent 页压制；发布/隐藏只认实际传入的可见性。
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  /**
   * 标注模式是不是「本宿主」点开的。
   * 同一窗口里 rail 内嵌面板与全局悬浮面板会同时挂载、共用 store：被压制的那份
   * 若也执行「不可见就退出标注」，会把另一份刚打开的页内浮层立刻关掉（点了就闪没）。
   */
  const annotatingOwnerRef = useRef(false)

  useEffect(() => {
    floatRectRef.current = floatRect
  }, [floatRect])

  useEffect(() => {
    if (!visible) setAddressDraft('')
  }, [visible])

  useEffect(() => {
    if (!visible) {
      setGroupMenu(null)
      setTabMenu(null)
    }
  }, [visible])

  useEffect(() => {
    setAddressDraft('')
  }, [projectId])

  useEffect(() => {
    if (addressFocused) return
    setAddressDraft(activeUrl)
  }, [activeUrl, addressFocused])

  useEffect(() => {
    return () => {
      if (dragRef.current) window.cancelAnimationFrame(dragRef.current.frameId)
      if (resizeRef.current) window.cancelAnimationFrame(resizeRef.current.frameId)
      if (dockResizeRef.current) window.cancelAnimationFrame(dockResizeRef.current.frameId)
      if (guestDragFrameRef.current !== null) window.cancelAnimationFrame(guestDragFrameRef.current)
      if (boundsFrameRef.current !== null) {
        window.cancelAnimationFrame(boundsFrameRef.current)
        // 必须清空句柄：StrictMode / HMR 的 effect 清理会取消尚未执行的帧，
        // 句柄留着会让 schedulePublish 永远认为“已排队”，视图从此不再更新也不再隐藏。
        boundsFrameRef.current = null
      }
      guestDragFrameRef.current = null
      guestDragRectRef.current = null
      guestDragRef.current = null
      if (guestDragMainRef.current && guestDragTabRef.current) void window.electronAPI.endBrowserPanelGuestDrag(guestDragTabRef.current)
      guestDragMainRef.current = false
      guestDragTabRef.current = null
      // 卸载（rail 切走、窗口关闭）时把正在显示的视图收回，避免原生视图留在旧位置。
      const publishedTabId = publishedTabRef.current
      publishedTabRef.current = null
      if (publishedTabId) {
        void window.electronAPI.setBrowserPanelViewBounds({ tabId: publishedTabId, rect: ZERO_RECT, visible: false, host: viewHost }).catch(() => undefined)
      }
    }
  }, [viewHost])

  // ── 视图生命周期：面板打开后为每个有地址的标签补齐视图（跨重启/窗口重建时按 URL 恢复） ──
  const tabsKey = useMemo(() => tabs.map((tab) => `${tab.id}:${tab.url}:${browserPanelTabViewMode(tab, viewModeRules)}`).join('|'), [tabs, viewModeRules])
  useEffect(() => {
    if (!visible) return
    const rules = useAppStore.getState().browserPanelViewModeRules
    for (const tab of useAppStore.getState().browserPanelTabs) {
      if (!tab.url) continue
      void window.electronAPI.ensureBrowserPanelTab({ tabId: tab.id, url: tab.url, viewMode: browserPanelTabViewMode(tab, rules), meta: { owner: tab.owner, projectId: tab.projectId, scopeId: tab.scopeId, threadId: tab.threadId } }).catch(() => undefined)
    }
    // 依赖 tabsKey 而不是 tabs：视图运行态回填也会改 tabs 引用，但地址/引擎没变时不该重复 ensure。
  }, [visible, tabsKey])

  // 状态 / 新建 / 删除标签的事件回填在 AppGlobalEffects 里统一订阅（面板尚未打开也要收 Agent 标签）。

  // ── 矩形出版：一帧最多一次 setBounds；拖动/停靠/窗口缩放都走这里 ──
  const publishBoundsNow = useCallback(() => {
    // 主进程拖动接管期间位置由主进程按最新鼠标消息直接写入；renderer 的出版链天然慢一帧，
    // 放行会把视图拉回旧位置（拖动时来回抖）。隐藏/让位仍然要放行，避免视图留在屏幕上。
    if (guestDragMainRef.current && visibleRef.current) return
    const tabId = publishedTabRef.current
    if (!tabId) return
    const isVisible = visibleRef.current
    const panel = panelRef.current
    // 只要激活标签真的有访客位，就按“面板 body 减去外框”出版；不要再依赖访客 div 自身的测量，
    // 避免任何布局/层级异常把视图带到面板外面。
    const activeGuest = panel?.querySelector('.browser-panel-guest.is-active')
    const body = panel?.querySelector('.browser-panel-body') as HTMLElement | null
    // 应用项目头部悬浮卡是 DOM 浮层，压不过原生视图；相交时把视图藏起来，卡片关掉再放回。
    if (!isVisible || !panel || !activeGuest || !body || overlapHiddenRef.current) {
      // 隐藏/让位不重置焦点记录：恢复时不要反复抢键盘（尤其是地址栏正在输入时）。
      void window.electronAPI.setBrowserPanelViewBounds({ tabId, rect: ZERO_RECT, visible: false, host: viewHost }).catch(() => undefined)
      return
    }
    const bodyRect = body.getBoundingClientRect()
    const style = window.getComputedStyle(panel)
    const frame = (name: string) => {
      const value = Number.parseFloat(style.getPropertyValue(name))
      return Number.isFinite(value) ? value : 0
    }
    const rect = {
      x: bodyRect.left + frame('--browser-panel-frame-left'),
      y: bodyRect.top + frame('--browser-panel-frame-top'),
      width: Math.max(0, bodyRect.width - frame('--browser-panel-frame-left') - frame('--browser-panel-frame-right')),
      height: Math.max(0, bodyRect.height - frame('--browser-panel-frame-top') - frame('--browser-panel-frame-bottom')),
    }
    // 原生视图绝不允许越出面板卡片：测量异常（布局/宿主错位）时宁可先藏起来。
    const panelRect = panel.getBoundingClientRect()
    const inside = rect.x >= panelRect.left - 1 && rect.y >= panelRect.top - 1 && rect.x + rect.width <= panelRect.right + 1 && rect.y + rect.height <= panelRect.bottom + 1
    if (!inside) {
      console.warn('[browser-panel] measured rect is outside the panel card', { tabId, rect, panelRect: { x: panelRect.x, y: panelRect.y, width: panelRect.width, height: panelRect.height }, mode: modeRef.current })
      void window.electronAPI.setBrowserPanelViewBounds({ tabId, rect: ZERO_RECT, visible: false, host: viewHost }).catch(() => undefined)
      return
    }
    setBrowserPanelGuestRect(tabId, new DOMRect(rect.x, rect.y, rect.width, rect.height))
    if (Date.now() - lastBoundsLogRef.current > 400) {
      lastBoundsLogRef.current = Date.now()
      console.debug('[browser-panel] publish bounds', {
        tabId,
        mode: modeRef.current,
        panel: { x: panelRect.x, y: panelRect.y, width: panelRect.width, height: panelRect.height },
        body: { x: bodyRect.x, y: bodyRect.y, width: bodyRect.width, height: bodyRect.height },
        sent: rect,
        viewport: [window.innerWidth, window.innerHeight],
        dpr: window.devicePixelRatio,
      })
    }
    if (rect.width < 2 || rect.height < 2) {
      void window.electronAPI.setBrowserPanelViewBounds({ tabId, rect: ZERO_RECT, visible: false, host: viewHost }).catch(() => undefined)
      return
    }
    void window.electronAPI.setBrowserPanelViewBounds({ tabId, rect, visible: true, host: viewHost }).catch(() => undefined)
    // 只在活动标签切换时交一次焦点：拖动/缩放每帧重发 bounds，不能反复抢键盘。
    if (focusedTabRef.current !== tabId) {
      focusedTabRef.current = tabId
      void window.electronAPI.setActiveBrowserPanelTabView(tabId).catch(() => undefined)
    }
  }, [viewHost])

  const schedulePublish = useCallback(() => {
    if (boundsFrameRef.current !== null) return
    boundsFrameRef.current = window.requestAnimationFrame(() => {
      boundsFrameRef.current = null
      publishBoundsNow()
    })
  }, [publishBoundsNow])

  /**
   * 拖动/缩放中的几何提交：在同一个 rAF 里先写面板样式，再立刻量取并出版 bounds。
   * 不能只靠 state → effect → rAF 那条链：React 对 rAF 里的 setState 走调度任务提交，
   * bounds 要晚一帧以上才发出，原生视图就会一直落后卡片一步（拖起来“甩尾”）。
   */
  const writeFloatRectStyle = useCallback((rect: BrowserPanelRect) => {
    const next = clampBrowserPanelFloatRect(rect, readBrowserPanelViewport())
    const panel = panelRef.current
    if (panel) {
      panel.style.left = `${next.x}px`
      panel.style.top = `${next.y}px`
      panel.style.width = `${next.width}px`
      panel.style.height = `${next.height}px`
    }
    return next
  }, [])

  const applyLiveFloatRect = useCallback(
    (rect: BrowserPanelRect) => {
      const next = writeFloatRectStyle(rect)
      publishBoundsNow()
      onSetFloatRect?.(next)
    },
    [onSetFloatRect, publishBoundsNow, writeFloatRectStyle],
  )

  const applyLiveDockWidth = useCallback(
    (width: number) => {
      const next = clampBrowserPanelDockWidth(width)
      const panel = panelRef.current
      if (panel) panel.style.width = `${next}px`
      publishBoundsNow()
      onSetDockWidth?.(next)
    },
    [onSetDockWidth, publishBoundsNow],
  )

  // 切标签：旧标签先隐藏，新标签接管；同时把焦点交给新视图。
  useEffect(() => {
    const previous = publishedTabRef.current
    if (previous && previous !== viewTabId) {
      void window.electronAPI.setBrowserPanelViewBounds({ tabId: previous, rect: ZERO_RECT, visible: false, host: viewHost }).catch(() => undefined)
      publishedTabRef.current = null
    }
    if (viewTabId) publishedTabRef.current = viewTabId
    schedulePublish()
  }, [viewTabId, schedulePublish])

  const hidden = !visible
  // 打开前宿主里聚焦的元素：关闭时键盘焦点若在面板/网页里，要把它还回去。
  const preOpenFocusRef = useRef<HTMLElement | null>(null)
  const wasVisibleRef = useRef(false)
  useEffect(() => {
    const wasVisible = wasVisibleRef.current
    wasVisibleRef.current = visible
    if (hidden) {
      // 收起时顺手结束主进程拖动会话：拖到一半用快捷键关面板，后续鼠标消息不能再把视图放出来。
      if (guestDragMainRef.current && guestDragTabRef.current) void window.electronAPI.endBrowserPanelGuestDrag(guestDragTabRef.current)
      guestDragMainRef.current = false
      guestDragTabRef.current = null
      const lastTabId = publishedTabRef.current
      publishedTabRef.current = viewTabId
      // 再次打开要重新把焦点交给网页视图（即使还是同一个标签）。
      focusedTabRef.current = null
      const active = document.activeElement
      const focusInPanelDom = active instanceof HTMLElement && Boolean(panelRef.current?.contains(active))
      const focusInGuest = !document.hasFocus()
      const focusLostToBody = !active || active === document.body || active === document.documentElement
      const restoreTarget = wasVisible && preOpenFocusRef.current && (focusInPanelDom || focusInGuest || focusLostToBody) ? preOpenFocusRef.current : null
      preOpenFocusRef.current = null
      // 收起立即隐藏原生视图，不等下一帧：帧被取消/节流时关闭按钮看起来会“没反应”。
      const hidePromise: Promise<unknown> = lastTabId ? window.electronAPI.setBrowserPanelViewBounds({ tabId: lastTabId, rect: ZERO_RECT, visible: false, host: viewHost }).catch(() => undefined) : Promise.resolve()
      if (restoreTarget) {
        const target = restoreTarget
        // 等主进程把原生焦点交还宿主 webContents 后，再把光标落回打开前的元素。
        void hidePromise.then(() => {
          if (!target.isConnected) return
          try {
            target.focus({ preventScroll: true })
          } catch {
            target.focus()
          }
        })
      }
    } else if (!wasVisible) {
      const active = document.activeElement
      preOpenFocusRef.current = active instanceof HTMLElement && active !== document.body && active !== document.documentElement ? active : null
    }
    schedulePublish()
    // activeFullscreen：进/出全屏时面板盒子从槽位/悬浮矩形变成整窗，立即重出一次 bounds，不等 ResizeObserver。
  }, [activeFullscreen, hidden, viewTabId, schedulePublish, mode, dockWidth, dockRect?.x, dockRect?.y, dockRect?.width, dockRect?.height, floatRect.x, floatRect.y, floatRect.width, floatRect.height])

  // 失败后重试/重新导航会把状态切回 loading：重新出版一次，把主进程刚隐藏的视图放回来。
  const activeStatus = activeState?.status
  useEffect(() => {
    if (activeStatus === 'loading') schedulePublish()
  }, [activeStatus, schedulePublish])

  // 应用级浮层（路由操作卡、文件快捷卡、菜单/弹窗）是 DOM，压不过原生视图；
  // 任一浮层与网页矩形相交时先把视图藏起来，浮层关掉再放回。
  useEffect(() => {
    if (!visible) return
    const check = () => {
      const panel = panelRef.current
      const body = panel?.querySelector('.browser-panel-body') as HTMLElement | null
      let intersects = false
      if (panel && body) {
        const a = body.getBoundingClientRect()
        if (a.width > 1 && a.height > 1) {
          for (const overlay of document.querySelectorAll(activeFullscreen ? BROWSER_PANEL_FULLSCREEN_OVERLAY_SELECTOR : BROWSER_PANEL_OVERLAY_SELECTOR)) {
            if (panel.contains(overlay)) continue
            const b = overlay.getBoundingClientRect()
            if (b.width <= 1 || b.height <= 1) continue
            if (!(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)) {
              intersects = true
              break
            }
          }
        }
      }
      if (intersects !== overlapHiddenRef.current) {
        overlapHiddenRef.current = intersects
        schedulePublish()
      }
    }
    check()
    const observer = new MutationObserver(check)
    // 浮层都是 body 的直接 portal 子节点；不开 subtree，避免页面内高频变更把 check 打成重活。
    observer.observe(document.body, { childList: true })
    window.addEventListener('resize', check)
    // 周期性自愈：外部布局/宿主异常时，重新按当前面板 body 出版一次，避免视图永久漂在错误位置。
    const timer = window.setInterval(() => {
      check()
      schedulePublish()
    }, 700)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', check)
      window.clearInterval(timer)
    }
  }, [activeFullscreen, schedulePublish, visible])

  // 尺寸/布局变化（侧栏折叠、槽位调整、窗口缩放）也重发一次；位置变化由几何依赖覆盖。
  // ResizeObserver 在布局之后、绘制之前触发：这里直接出版（不再等下一帧 rAF），
  // 拖侧栏/rail 宽度时原生视图才不会被布局甩下一帧。
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const observer = new ResizeObserver(() => publishBoundsNow())
    observer.observe(panel)
    window.addEventListener('resize', schedulePublish)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', schedulePublish)
    }
  }, [publishBoundsNow, schedulePublish])

  // ── 访客手势：面板只接管「本面板活动标签」的 ctrl/⌘+右键拖动，其余交回全局派发 ──
  // 内嵌在 rail 时没有拖动面板的概念；卡片窗由窗口系统接管拖动，同样交回应用级派发。
  useEffect(() => {
    if (embedded || detached) return
    registerBrowserPanelGestureHandler((tabId, message) => {
      const state = useAppStore.getState()
      if (!visibleRef.current || state.browserPanelActiveTabId !== tabId) return false
      // 全屏时面板铺满窗口：Ctrl/Cmd+右键拖动没有意义，直接吃掉，别把全屏面板拖去屏外/触发面导航。
      if (useAppStore.getState().browserPanelFullscreen) return true
      // 停靠形态没有「拖动面板」这回事：Ctrl/⌘+右键序列交回应用级手势，在网页里左滑即可折叠/展开右侧面板；
      // 这一轮的 contextmenu 仍要吞掉，否则在网页里 Ctrl+右键轻点会弹出全局右键卡片。
      if (modeRef.current === 'docked') {
        if (message.eventType === 'mousedown') {
          const rightButton = message.button === 2 || (message.buttons & 2) !== 0
          dockedGuestGestureRef.current = rightButton && Boolean(message.ctrlKey || message.metaKey)
        }
        if (dockedGuestGestureRef.current) {
          if (message.eventType === 'contextmenu') dockedGuestGestureRef.current = false
          return message.eventType === 'contextmenu'
        }
      }
      // 访客坐标随页面缩放缩小/放大，换算回宿主 CSS 像素后再算拖动增量。
      const zoomFactor = state.browserPanelViewStates[tabId]?.zoomFactor ?? 1
      const gesture = { ...message, type: 'preview:mouse-gesture', clientX: message.clientX * zoomFactor, clientY: message.clientY * zoomFactor } as PreviewMouseGestureMessage
      const step = stepBrowserPanelGuestDrag(guestDragRef.current, gesture, floatRectRef.current, readBrowserPanelViewport(), modeRef.current)
      guestDragRef.current = step.drag
      // 越过起拖阀值后把快照交给主进程接管：之后每条鼠标消息由主进程直接 setBounds，
      // 省掉「广播回 renderer → 下一帧 → invoke 回主进程」这两跳，原生视图才真正跟手。
      if (step.drag?.active && !step.drag.ended && modeRef.current === 'floating') {
        if (!guestDragMainRef.current) {
          guestDragMainRef.current = true
          guestDragTabRef.current = tabId
          window.electronAPI.beginBrowserPanelGuestDrag({ tabId, drag: { ...step.drag }, viewport: readBrowserPanelViewport(), host: viewHost })
        }
      } else if (guestDragMainRef.current && (!step.drag || step.drag.ended)) {
        guestDragMainRef.current = false
        guestDragTabRef.current = null
        window.electronAPI.endBrowserPanelGuestDrag(tabId)
      }
      if (!step.rect) return step.handled
      guestDragRectRef.current = step.rect
      // 主进程接管时原生视图已经即时移动；DOM 卡片也别等下一帧，样式立刻跟上（store 回填仍走 rAF 合并）。
      if (guestDragMainRef.current) writeFloatRectStyle(step.rect)
      if (guestDragFrameRef.current === null) {
        guestDragFrameRef.current = window.requestAnimationFrame(() => {
          guestDragFrameRef.current = null
          const rect = guestDragRectRef.current
          guestDragRectRef.current = null
          if (rect) applyLiveFloatRect(rect)
        })
      }
      return step.handled
    })
    return () => registerBrowserPanelGestureHandler(null)
  }, [applyLiveFloatRect, detached, embedded, viewHost, writeFloatRectStyle])

  const republishAfterRetry = useCallback(() => {
    window.requestAnimationFrame(() => publishBoundsNow())
  }, [publishBoundsNow])

  // ── 全屏查看：「带头部全屏」与「只看网页（无头部全屏）」两档共用窗口全屏 ──
  /**
   * 全屏是不是本宿主开的。同一窗口里会同时挂载两份面板（全局层 + Agent 右 rail），
   * 收起/卸载不能随手把别人的全屏收掉 —— 只有开它的那份宿主负责收尾。
   */
  const fullscreenOwnerRef = useRef(false)
  const enterChromeFullscreen = useCallback(() => {
    const state = useAppStore.getState()
    fullscreenOwnerRef.current = true
    state.setBrowserPanelImmersive(false)
    if (!state.browserPanelFullscreen) setFullscreen(true)
  }, [setFullscreen])

  /** 「只看网页」切换：没全屏就先进全屏，已经无头部就退回普通面板。 */
  const toggleImmersive = useCallback(() => {
    const state = useAppStore.getState()
    if (state.browserPanelImmersive) {
      fullscreenOwnerRef.current = false
      state.setBrowserPanelImmersive(false)
      // 无头部是全屏的一层：退出这一档直接回到普通面板（浏览器里 Esc 就是这个语义）。
      setFullscreen(false)
      return
    }
    // 空白标签没有页面可看：无头部后就只能对着空屏，根本没地方输入地址，直接不许进。
    const activeUrl = state.browserPanelTabs.find((tab) => tab.id === state.browserPanelActiveTabId)?.url
    if (!activeUrl) return
    fullscreenOwnerRef.current = true
    if (!state.browserPanelFullscreen) setFullscreen(true)
    state.setBrowserPanelImmersive(true)
  }, [setFullscreen])

  /** 退出任何一档全屏：窗口回普通大小，头部自然回来。 */
  const exitFullscreen = useCallback(() => {
    const state = useAppStore.getState()
    fullscreenOwnerRef.current = false
    state.setBrowserPanelImmersive(false)
    if (state.browserPanelFullscreen) setFullscreen(false)
  }, [setFullscreen])

  // 挂载时对齐一次真实窗口状态：renderer 重载 / HMR 后 store 是新的，而窗口可能还在全屏里，
  // 只靠事件会错过那次切换，面板就会带着“假全屏”状态丢掉铺满布局。
  // 三个宿主（悬浮/停靠、Agent 右 rail、卡片窗）都要对：窗口全屏只有本面板会触发，
  // rail 版漏掉一次对齐，就会出现「窗口已全屏、面板还在右栏」且再点全屏按钮没反应。
  useEffect(() => {
    void window.electronAPI
      .isWindowFullscreen()
      .then((isFullscreen) => useAppStore.getState().syncBrowserPanelFullscreen(isFullscreen))
      .catch(() => undefined)
  }, [])

  /**
   * 键盘入口（悬浮/停靠、Agent 右 rail、卡片窗都适用）：
   * - F11 / ⌃⌘F：带头部全屏开合；已经在全屏（含无头部）时按它就是退出；
   * - Shift+F11 / ⌃⌘⇧F：直接进「只看网页」，再按一次退回普通布局；
   * - Esc：退出任何一档全屏。
   * 访客页（网页本体）拥有键盘焦点时拿不到宿主 keydown，这三个键由访客预加载回传后
   * 走 `app:host-shortcut`；两条路共用同一套匹配函数。
   */
  useEffect(() => {
    if (!visible) return
    /** 三条快捷键的统一处理：返回值只用于宿主 keydown 判定要不要 preventDefault。 */
    const applyShortcut = (input: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean }): boolean => {
      const state = useAppStore.getState()
      if (matchesBrowserImmersiveShortcut(input)) {
        toggleImmersive()
        return true
      }
      if (matchesBrowserFullscreenShortcut(input)) {
        // 已经全屏（含无头部）时 F11 就是“退出全屏”，不再一层层往下退，和浏览器手感一致。
        if (state.browserPanelFullscreen) exitFullscreen()
        else enterChromeFullscreen()
        return true
      }
      if (input.key.toLowerCase() === 'escape') {
        if (!state.browserPanelFullscreen) return false
        exitFullscreen()
        return true
      }
      return false
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
      // 地址栏/输入框里的 Esc 是「放弃编辑」，页内标注的 Esc 归页面自己，都不抢。
      if (event.key === 'Escape') {
        const target = event.target as HTMLElement | null
        if (target?.closest('input, textarea, [contenteditable="true"]')) return
        if (useAppStore.getState().browserPanelAnnotatingTabId) return
      }
      if (!applyShortcut(event)) return
      event.preventDefault()
      event.stopPropagation()
    }
    const onHostShortcut = (event: Event) => {
      const detail = (event as CustomEvent<{ key?: string; shiftKey?: boolean; altKey?: boolean; repeat?: boolean }>).detail
      if (!detail?.key || detail.repeat) return
      // 访客只回传主键与 Shift/Alt（F11/Esc 都不带 Ctrl），所以不能像开合键那样补 ctrlKey。
      applyShortcut({ key: detail.key, shiftKey: Boolean(detail.shiftKey), altKey: Boolean(detail.altKey) })
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener(APP_HOST_SHORTCUT_EVENT, onHostShortcut)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener(APP_HOST_SHORTCUT_EVENT, onHostShortcut)
    }
  }, [enterChromeFullscreen, exitFullscreen, toggleImmersive, visible])

  // 「只看网页」时面板头部/工具栏不渲染：靠它们打开的 DOM 浮层（标注列表、分组菜单）
  // 这时既点不到也看不见（DOM 永远在原生视图下面），进无头部时直接收掉。
  useEffect(() => {
    if (!activeImmersive) return
    setAnnotationTray(null)
    setGroupMenu(null)
  }, [activeImmersive])

  // 面板收起 / 切到卡片窗 / 本宿主被压制（rail 切走 tab、下架）时退出全屏（连同无头部态）。
  // 只收自己开的那一份：同窗口里另一份面板的全屏不受影响。
  // 卡片窗的系统全屏由主进程在收起时统一退出并按会话记忆恢复，这里不再重复发退出请求，
  // 避免快速开合时残留的退出请求把刚恢复的全屏又关掉。
  useEffect(() => {
    if (visible) return
    if (!fullscreenOwnerRef.current) return
    const state = useAppStore.getState()
    fullscreenOwnerRef.current = false
    if (state.browserPanelImmersive) state.setBrowserPanelImmersive(false)
    if (state.browserPanelFullscreen && !detached) setFullscreen(false)
  }, [detached, setFullscreen, visible])

  // 宿主卸载（rail 切走 tab、卡片窗销毁、窗口关闭）时把窗口从全屏里放出来。
  useEffect(() => {
    return () => {
      if (!fullscreenOwnerRef.current) return
      const state = useAppStore.getState()
      fullscreenOwnerRef.current = false
      if (state.browserPanelImmersive) state.setBrowserPanelImmersive(false)
      if (state.browserPanelFullscreen && !detached) setFullscreen(false)
    }
  }, [detached, setFullscreen])

  const submitAddress = useCallback(() => {
    // 地址栏也接受本地文件：file://、Windows 盘符路径与 UNC 路径都直接打开；
    // 搜索词（含中文/空格/单段词）走 header 上选中的搜索引擎。
    const resolved = resolveBrowserAddressInput(addressDraft, searchEngine, { allowFile: true })
    if (!resolved) return
    // 用户在地址栏手动导航 = 接管浏览器，退出聚焦跟随。
    stopFocus()
    pendingSearchFallbackRef.current = resolved.isSearch ? null : { url: resolved.url, query: resolved.query, engine: searchEngine }
    if (!activeTab) {
      if (canAddTab) openUrl(resolved.url, { allowFile: true })
      return
    }
    // 同一个地址再次回车 = 刷新；地址变化交给 ensure effect 导航，避免同一地址加载两次。
    if (activeTab.url === resolved.url) {
      pendingSearchFallbackRef.current = null
      if (activeState?.status === 'error' && !resolved.isSearch) {
        updateTab(activeTab.id, { url: buildBrowserSearchUrl(resolved.query, searchEngine) })
        return
      }
      void window.electronAPI.reloadBrowserPanel(activeTab.id).catch(() => undefined)
      republishAfterRetry()
      return
    }
    updateTab(activeTab.id, { url: resolved.url })
  }, [activeState?.status, activeTab, addressDraft, openUrl, republishAfterRetry, searchEngine, stopFocus, updateTab])

  // 网址找不到（主进程 did-fail-load 回填 status='error'）时，回退成所选引擎的搜索结果。
  useEffect(() => {
    const pending = pendingSearchFallbackRef.current
    if (!pending) return
    for (const [tabId, state] of Object.entries(viewStates)) {
      if (state.status !== 'error' || state.url !== pending.url) continue
      pendingSearchFallbackRef.current = null
      updateTab(tabId, { url: buildBrowserSearchUrl(pending.query, pending.engine) })
      return
    }
  }, [updateTab, viewStates])

  const handleRetry = useCallback(
    (tabId: string) => {
      const tab = tabs.find((item) => item.id === tabId)
      if (!tab) return
      if (!tab.url) return
      void window.electronAPI.navigateBrowserPanel(tabId, tab.url, browserPanelTabViewMode(tab, viewModeRules)).catch(() => undefined)
      republishAfterRetry()
    },
    [republishAfterRetry, tabs, viewModeRules],
  )

  const handleToggleViewMode = useCallback(
    (tabId: string) => {
      const tab = tabs.find((item) => item.id === tabId)
      if (!tab || tab.owner !== 'user' || !tab.url) return
      const next = browserPanelTabViewMode(tab, viewModeRules) === 'webview' ? 'webcontentsview' : 'webview'
      setTabMenu(null)
      void setTabViewMode(tabId, next).then((ok) => {
        if (ok) republishAfterRetry()
        else toast.info(t('codeWorkspace.browserPanelSwitchViewModeFailed'))
      })
    },
    [republishAfterRetry, setTabViewMode, tabs, t, viewModeRules],
  )

  const handleReload = useCallback(() => {
    if (!activeTab) return
    if (!activeTab.url) return
    void window.electronAPI.reloadBrowserPanel(activeTab.id).catch(() => undefined)
    republishAfterRetry()
  }, [activeTab, republishAfterRetry])

  const handleBack = useCallback(() => {
    if (!activeTab) return
    // 用户手动前进/后退 = 切换页面，退出聚焦跟随。
    stopFocus()
    void window.electronAPI.backBrowserPanel(activeTab.id).catch(() => undefined)
  }, [activeTab, stopFocus])

  const handleForward = useCallback(() => {
    if (!activeTab) return
    stopFocus()
    void window.electronAPI.forwardBrowserPanel(activeTab.id).catch(() => undefined)
  }, [activeTab, stopFocus])

  const canGoBack = Boolean(activeState?.canGoBack)
  const canGoForward = Boolean(activeState?.canGoForward)
  const loading = activeState?.status === 'loading'

  // 内嵌标签条的分组：用户组恒在首位，其后按标签出现顺序排列项目组。
  const groupSections = useMemo<BrowserPanelGroupSection[]>(() => {
    const sections: BrowserPanelGroupSection[] = [{ id: 'user', label: t('codeWorkspace.browserPanelGroupUser'), tabs: [] }]
    const projectSections = new Map<string, BrowserPanelGroupSection>()
    for (const tab of tabs) {
      const groupId = browserPanelTabGroup(tab)
      if (groupId === 'user') {
        sections[0].tabs.push(tab)
        continue
      }
      let section = projectSections.get(groupId)
      if (!section) {
        const project = projects.find((item) => item.id === groupId)
        section = {
          id: groupId,
          label: project?.name || project?.path || groupId,
          tabs: [],
          accent: project ? `var(--project-accent-${resolveProjectAccentKey(project)})` : undefined,
        }
        projectSections.set(groupId, section)
        sections.push(section)
      }
      section.tabs.push(tab)
    }
    return sections
  }, [projects, tabs, t])

  // 存在多个分组（用户 / 各项目）时，标签条按分组呈现：点击药丸展开/收起该组标签。
  const groupedTabs = groupSections.length > 1

  // 全展开所需宽度用隐藏量尺测（量尺始终渲染全部组的全部标签）：
  // 够宽时不做折叠交互，直接全部展开。
  const remeasureStrip = useCallback(() => {
    const strip = stripRef.current
    const measure = measureRef.current
    const slot = strip?.parentElement
    if (!strip || !measure || !slot) return
    // 加号固定在滚动区外：用槽位总宽作可用宽度，并计入加号占位。
    const newTab = slot.querySelector<HTMLElement>('.browser-panel-new-tab')
    const newTabWidth = newTab ? newTab.offsetWidth + 10 : 38
    const fits = measure.scrollWidth + newTabWidth <= slot.clientWidth
    setStripFitsAll((current) => (current === fits ? current : fits))
  }, [])

  /** 重算「两端还有没有内容」：滚轮横向滚到哪儿决定哪一侧渐隐。 */
  const syncStripEdges = useCallback(() => {
    const strip = stripRef.current
    if (!strip) return
    const max = strip.scrollWidth - strip.clientWidth
    const start = strip.scrollLeft > 1
    const end = max > 1 && strip.scrollLeft < max - 1
    setStripEdges((current) => (current.start === start && current.end === end ? current : { start, end }))
  }, [])

  useLayoutEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const sync = () => syncStripEdges()
    sync()
    // 滚动位置、容器宽度、标签增删都会改变两端渐隐的得失。
    strip.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    const resizeObserver = new ResizeObserver(sync)
    resizeObserver.observe(strip)
    const mutationObserver = new MutationObserver(sync)
    mutationObserver.observe(strip, { childList: true, subtree: true, characterData: true })
    return () => {
      strip.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
    // 无头部全屏会真的不渲染 tab 条，退出后元素是新的：用 activeImmersive 把监听重新绑上去。
  }, [activeImmersive, syncStripEdges, visible])

  useLayoutEffect(() => {
    if (!groupedTabs) {
      setStripFitsAll(false)
      return
    }
    remeasureStrip()
    const observer = new ResizeObserver(remeasureStrip)
    if (stripRef.current?.parentElement) observer.observe(stripRef.current.parentElement)
    if (measureRef.current) observer.observe(measureRef.current)
    window.addEventListener('resize', remeasureStrip)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', remeasureStrip)
    }
  }, [activeImmersive, groupSections, groupedTabs, remeasureStrip, visible])

  const canAddTab = tabs.length < MAX_BROWSER_TABS

  const handleGroupCapsuleClick = (id: BrowserPanelGroup, expanded: boolean) => {
    // 用户手动切分组/展开标签 = 接管浏览器：退出「聚焦」跟随。
    stopFocus()
    // 够宽时所有组都已展开，药丸只承担「切到该分组」。
    if (stripFitsAll) {
      setGroup(id)
      return
    }
    const next = expanded ? expandedGroups.filter((entry) => entry !== id) : [...expandedGroups, id]
    setExpandedGroups(next)
    writeBrowserPanelExpandedGroups(next)
    if (!expanded) setGroup(id)
  }

  /**
   * 「+」跟随当前所在胶囊：用户组开用户标签；项目经理组开同项目、同 Agent scope 的标签，
   * 这样 Agent（同一会话）能直接看到并操作它，用户也能照常浏览，实现双向互通。
   */
  const openTabInCurrentGroup = useCallback(() => {
    if (!canAddTab) return
    // 用户自己新开标签：接管浏览器，退出聚焦跟随。
    stopFocus()
    if (group === 'user') {
      openTab()
    } else {
      const scopeTabs = tabs.filter((tab) => browserPanelTabGroup(tab) === group)
      const anchor = scopeTabs.find((tab) => tab.id === activeTabId) ?? scopeTabs[scopeTabs.length - 1]
      // 右栏内、且当前分组就是本页项目时，优先归到右栏正在看的会话。
      const railThreadId = embedded && agentThreadId && group === projectId ? agentThreadId : null
      const scopeId = railThreadId ?? anchor?.scopeId
      const threadId = railThreadId ?? anchor?.threadId
      openTab('', {
        owner: 'agent',
        projectId: group,
        ...(scopeId ? { scopeId } : {}),
        ...(threadId ? { threadId } : {}),
      })
    }
    // 新标签落在当前胶囊：顺手展开该组，避免建好却看不到它。
    if (!stripFitsAll && !expandedGroupSet.has(group)) {
      const next = [...expandedGroups, group]
      setExpandedGroups(next)
      writeBrowserPanelExpandedGroups(next)
    }
  }, [activeTabId, agentThreadId, canAddTab, embedded, expandedGroupSet, expandedGroups, group, openTab, projectId, stripFitsAll, stopFocus, tabs])

  /**
   * 网页标注：进入/退出页内标注浮层。
   * 退出时先清本地状态：主进程注入是异步的，按钮不该继续显得“已开启”。
   */
  const activeAnnotations = activeTab ? (annotationsByTab[activeTab.id] ?? EMPTY_ANNOTATIONS) : EMPTY_ANNOTATIONS
  const annotating = Boolean(activeTab && annotatingTabId === activeTab.id)

  // 标注只对当前可见标签有效：切标签/收起面板都先退出，避免浮层留在后台页面上。
  // 只收本宿主开的标注：别的宿主开着的时候（本份不可见）动它就是误关别人。
  useEffect(() => {
    if (!annotatingTabId) {
      annotatingOwnerRef.current = false
      return
    }
    if (!shouldCloseBrowserAnnotation({ owned: annotatingOwnerRef.current, annotatingTabId, visible, activeTabId: activeTab?.id ?? null })) return
    annotatingOwnerRef.current = false
    setAnnotatingTabId(null)
    void window.electronAPI.stopBrowserAnnotation(annotatingTabId).catch(() => undefined)
  }, [activeTab?.id, annotatingTabId, setAnnotatingTabId, visible])

  // 卸载（rail 切走、卡片窗关闭）时把本宿主开着的标注浮层收掉；别宿主的不动。
  useEffect(
    () => () => {
      if (!annotatingOwnerRef.current) return
      annotatingOwnerRef.current = false
      const tabId = useAppStore.getState().browserPanelAnnotatingTabId
      if (tabId) void window.electronAPI.stopBrowserAnnotation(tabId).catch(() => undefined)
    },
    [],
  )

  const toggleAnnotation = useCallback(async () => {
    if (!activeTab?.id || !activeTab.url) return
    if (annotatingTabId === activeTab.id) {
      annotatingOwnerRef.current = false
      setAnnotatingTabId(null)
      await window.electronAPI.stopBrowserAnnotation(activeTab.id).catch(() => undefined)
      return
    }
    if (annotatingTabId) {
      annotatingOwnerRef.current = false
      void window.electronAPI.stopBrowserAnnotation(annotatingTabId).catch(() => undefined)
      setAnnotatingTabId(null)
    }
    const started = await window.electronAPI
      .startBrowserAnnotation(activeTab.id, {
        hint: t('codeWorkspace.browserAnnotationHint'),
        noteTitle: t('codeWorkspace.browserAnnotationNoteTitle'),
        notePlaceholder: t('codeWorkspace.browserAnnotationPlaceholder'),
        saveLabel: t('codeWorkspace.browserAnnotationSave'),
        cancelLabel: t('common.cancel'),
      })
      .catch(() => false)
    if (started) {
      // 先认领再写 store：effect 会在同一次提交里看到新值，认领晚了就会被自己判为「不可见」关掉。
      annotatingOwnerRef.current = true
      setAnnotatingTabId(activeTab.id)
    }
  }, [activeTab?.id, activeTab?.url, annotatingTabId, setAnnotatingTabId, t])

  const openAnnotationTray = useCallback((element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    setAnnotationTray({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })
  }, [])

  const sendAnnotationsToAgent = useCallback(
    (items: BrowserPanelAnnotation[]) => {
      if (items.length === 0) return
      const delivered = requestAgentContextNotes(items.map(annotationToContextNote))
      setAnnotationTray(null)
      if (delivered) toast.success(t('codeWorkspace.browserAnnotationSent', { count: String(items.length) }))
      else toast.info(t('codeWorkspace.browserAnnotationQueued'))
    },
    [t],
  )

  /**
   * 标注列表是 DOM 浮层，原生视图在它下面会让位（否则卡片根本看不见）；
   * 所以「定位」先收卡片，等视图重新出版（MutationObserver → 下一帧）再滚到元素并脉冲高亮，
   * 否则闪的是当前隐藏的页面，用户什么都看不到。
   */
  const focusAnnotationOnPage = useCallback(async (annotation: BrowserPanelAnnotation) => {
    setAnnotationTray(null)
    await new Promise((resolve) => window.setTimeout(resolve, 180))
    await window.electronAPI.focusBrowserAnnotation(annotation.tabId, { annotationId: annotation.id, selector: annotation.selector, tag: annotation.tag, text: annotation.text, rect: annotation.rect }).catch(() => undefined)
  }, [])

  // 切标签时收起标注列表：它列的是上一个页面的标注。
  useEffect(() => {
    setAnnotationTray(null)
  }, [activeTabId])

  // 激活标签 / 分组变化后把标签条滚到它可见的位置；分组折叠时滚到该组药丸。
  const activeGroupId = activeTab ? browserPanelTabGroup(activeTab) : null
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const frame = window.requestAnimationFrame(() => {
      const tabEl = activeTabId ? (strip.querySelector(`[data-browser-tab-id="${CSS.escape(activeTabId)}"]`) as HTMLElement | null) : null
      const groupEl = !tabEl && activeGroupId ? (strip.querySelector(`[data-browser-group-id="${CSS.escape(activeGroupId)}"]`) as HTMLElement | null) : null
      const target = tabEl ?? groupEl
      if (!target) return
      const stripRect = strip.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const margin = 8
      if (targetRect.left < stripRect.left) {
        strip.scrollTo({ left: strip.scrollLeft - (stripRect.left - targetRect.left) - margin, behavior: 'smooth' })
      } else if (targetRect.right > stripRect.right) {
        strip.scrollTo({ left: strip.scrollLeft + (targetRect.right - stripRect.right) + margin, behavior: 'smooth' })
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeGroupId, activeImmersive, activeTabId, groupedTabs, stripFitsAll, tabsKey, visible])

  const resolveStripDropPlacement = (event: ReactDragEvent<HTMLDivElement>): { tabId: string; side: BrowserTabDropSide } | null => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-browser-tab-id]')
    const tabId = target?.dataset.browserTabId
    if (!target || !tabId) return null
    const rect = target.getBoundingClientRect()
    return { tabId, side: event.clientX < rect.left + rect.width / 2 ? 'before' : 'after' }
  }

  const handleStripDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isBrowserTabDragActive()) return
    const placement = resolveStripDropPlacement(event)
    if (!placement) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropTarget((current) => (current?.tabId === placement.tabId && current.side === placement.side ? current : placement))
  }

  const handleStripDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const payload = readBrowserTabDrag(event.dataTransfer)
    // 不依赖 dragover 的 state：同一 tick 内 state 可能还没提交。
    const placement = resolveStripDropPlacement(event)
    if (!payload || !placement) return
    event.preventDefault()
    event.stopPropagation()
    reorderTab(payload.tabId, placement.tabId, placement.side)
    setDropTarget(null)
    setDraggingTabId(null)
  }

  const handleStripDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDropTarget(null)
  }

  const renderNewTabCards = () => (
    <BrowserPanelNewTabCards
      entries={history}
      favorites={favorites}
      openTabs={tabs}
      onOpen={(entry) => {
        if (!canAddTab) return
        stopFocus()
        openUrl(entry, { allowFile: true })
      }}
      onRemove={removeHistoryEntry}
      onAddFavorite={addFavorite}
      onRemoveFavorite={removeFavoriteLink}
    />
  )

  const finishRelax = useCallback(() => {
    if (relaxTimerRef.current !== null) {
      window.clearTimeout(relaxTimerRef.current)
      relaxTimerRef.current = null
    }
    setStretchTabWidth(null)
    setRelaxingTabs(false)
    syncStripEdges()
  }, [syncStripEdges])

  const relaxTabStretch = useCallback(() => {
    if (stretchTabWidth === null && !relaxingTabs) return
    setStretchTabWidth(null)
    setRelaxingTabs(true)
    if (relaxTimerRef.current !== null) window.clearTimeout(relaxTimerRef.current)
    // 与 CSS 220ms 过渡同步，无额外收尾延迟。
    relaxTimerRef.current = window.setTimeout(finishRelax, RELAX_TABS_MS)
  }, [finishRelax, relaxingTabs, stretchTabWidth])

  useEffect(
    () => () => {
      if (relaxTimerRef.current !== null) window.clearTimeout(relaxTimerRef.current)
    },
    [],
  )

  const handleCloseTabClick = (tab: BrowserPanelTab) => {
    stopFocus()
    // 分组模式有药丸占位，只对平铺标签条做宽度衔接。
    if (!groupedTabs && groupTabs.length > 1) {
      if (relaxTimerRef.current !== null) {
        window.clearTimeout(relaxTimerRef.current)
        relaxTimerRef.current = null
      }
      const currentWidth = stripRef.current?.querySelector<HTMLElement>('[data-browser-tab-id]')?.getBoundingClientRect().width ?? 180
      const isLast = groupTabs[groupTabs.length - 1].id === tab.id
      // 关最后一个：被关的那份宽度均分给前面标签，新的最后一个关闭按钮停在原坐标；
      // 关其它位置：标签宽度保持不变，后面的标签整体左移一份宽度，关闭按钮同样停在原坐标。
      // 两种情况都在用户停留 header 期间锁定宽度，离开后再平滑收回统一宽度。
      setStretchTabWidth(isLast ? (currentWidth * groupTabs.length) / (groupTabs.length - 1) : currentWidth)
      setRelaxingTabs(false)
    }
    closeTab(tab.id)
  }

  const renderTabItem = (tab: BrowserPanelTab) => {
    const isActive = tab.id === activeTab?.id
    const icon = tab.url ? tabIcons[browserFaviconOrigin(tab.url) ?? ''] : null
    return (
      <div
        key={tab.id}
        className={`browser-panel-tab group/tab${isActive ? ' is-active' : ''}${draggingTabId === tab.id ? ' is-dragging' : ''}${dropTarget?.tabId === tab.id && draggingTabId !== tab.id ? ` is-drop-${dropTarget.side}` : ''}`}
        data-browser-tab-id={tab.id}
        data-no-drag="true"
        onContextMenu={(event) => {
          if (tab.owner !== 'user' || !tab.url) return
          event.preventDefault()
          event.stopPropagation()
          setGroupMenu(null)
          setTabMenu({ tabId: tab.id, x: event.clientX, y: event.clientY })
        }}
        onTransitionEnd={(event) => {
          if (event.propertyName === 'flex-basis' && relaxingTabs) finishRelax()
        }}
        draggable
        onDragStart={(event) => {
          // 同一套载荷：拖到标签条内 = 排序，拖到 Agent 输入框 = 作为上下文交给 Agent。
          beginBrowserTabDrag()
          setDraggingTabId(tab.id)
          if (!writeBrowserTabDrag(event.dataTransfer, { id: tab.id, url: tab.url, title: browserTabLabel(tab) || tab.title })) event.preventDefault()
        }}
        onDragEnd={() => {
          endBrowserTabDrag()
          setDraggingTabId(null)
          setDropTarget(null)
        }}
      >
        <button
          type="button"
          className="browser-panel-tab-main"
          onClick={() => {
            // 手动点标签 = 切换页面：退出聚焦跟随。
            stopFocus()
            setActiveTab(tab.id)
          }}
          title={tab.url || t('codeWorkspace.browserPanelNewTab')}
        >
          {icon ? <img src={icon} alt="" className="browser-panel-tab-favicon" draggable={false} /> : <Globe className={`h-3 w-3 shrink-0 ${tab.owner === 'agent' ? 'text-[color:var(--color-primary)]' : 'opacity-70'}`} />}
          <span className="min-w-0 flex-1 truncate text-[11px]">{browserTabLabel(tab) || t('codeWorkspace.browserPanelUntitledTab')}</span>
        </button>
        <button
          type="button"
          className="browser-panel-tab-close"
          onClick={(event) => {
            event.stopPropagation()
            handleCloseTabClick(tab)
          }}
          title={t('codeWorkspace.browserPanelCloseTab')}
          aria-label={t('codeWorkspace.browserPanelCloseTab')}
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    )
  }

  // ── 悬浮拖动：固定手柄或标题区空白处按下即进入自由拖动，按视口钳制（由调用方 model 保证）。 ──
  const startFloatDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      // 全屏时面板铺满窗口，拖动没有意义（也不应该把全屏面板拖到屏外）。
      if (mode !== 'floating' || fullscreen || event.button !== 0) return
      event.preventDefault()
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      const state: DragState = { pointerX: event.clientX, pointerY: event.clientY, startRect: floatRect, frameId: 0 }
      dragRef.current = state

      const onMove = (moveEvent: PointerEvent) => {
        const drag = dragRef.current
        if (!drag || drag.frameId) return
        drag.frameId = window.requestAnimationFrame(() => {
          const current = dragRef.current
          if (!current) return
          current.frameId = 0
          applyLiveFloatRect({
            ...current.startRect,
            x: current.startRect.x + (moveEvent.clientX - current.pointerX),
            y: current.startRect.y + (moveEvent.clientY - current.pointerY),
          })
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        const drag = dragRef.current
        dragRef.current = null
        if (drag?.frameId) window.cancelAnimationFrame(drag.frameId)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [applyLiveFloatRect, floatRect, fullscreen, mode],
  )

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (mode !== 'floating' || event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest('button, input, a, [data-no-drag="true"]')) return
      startFloatDrag(event)
    },
    [mode, startFloatDrag],
  )

  const startFloatResize = useCallback(
    (edge: BrowserPanelResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      const state = { pointerX: event.clientX, pointerY: event.clientY, startRect: floatRect, edge, frameId: 0 }
      resizeRef.current = state

      const onMove = (moveEvent: PointerEvent) => {
        const resize = resizeRef.current
        if (!resize || resize.frameId) return
        resize.frameId = window.requestAnimationFrame(() => {
          const current = resizeRef.current
          if (!current) return
          current.frameId = 0
          applyLiveFloatRect(resizeBrowserPanelFloatRect(current.startRect, current.edge, moveEvent.clientX - current.pointerX, moveEvent.clientY - current.pointerY, readBrowserPanelViewport()))
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        const resize = resizeRef.current
        resizeRef.current = null
        if (resize?.frameId) window.cancelAnimationFrame(resize.frameId)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [applyLiveFloatRect, floatRect],
  )

  const startDockResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      const state = { pointerX: event.clientX, startWidth: dockWidth, frameId: 0 }
      dockResizeRef.current = state

      const onMove = (moveEvent: PointerEvent) => {
        const resize = dockResizeRef.current
        if (!resize || resize.frameId) return
        resize.frameId = window.requestAnimationFrame(() => {
          const current = dockResizeRef.current
          if (!current) return
          current.frameId = 0
          // 第三列在右侧：向左拖变宽。
          applyLiveDockWidth(current.startWidth - (moveEvent.clientX - current.pointerX))
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        const resize = dockResizeRef.current
        dockResizeRef.current = null
        if (resize?.frameId) window.cancelAnimationFrame(resize.frameId)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [applyLiveDockWidth, dockWidth],
  )

  // 层级走 CSS（`.browser-panel` 的 z-index）：面板压在页面内容之上，但恒在应用 chrome 之下。
  // 内嵌在 rail 时随排版走；卡片窗铺满自己的窗口，都不用 fixed 几何。
  // 全屏时几何必须走内联：拖动/resize 会直接把 left/top/width/height 写进 DOM，
  // 内联样式优先级高于 `.is-fullscreen{inset:0}`，不清掉就会把全屏面板顶偏。
  // 内嵌在 rail 的面板也一样：全屏那一档要脱离 rail 那一列，铺满整个窗口。
  const fullscreenPanelStyle: CSSProperties = { left: 0, top: 0, width: '100%', height: '100%' }
  const panelStyle: CSSProperties | undefined = embedded
    ? activeFullscreen
      ? fullscreenPanelStyle
      : undefined
    : detached
      ? undefined
      : activeFullscreen
        ? fullscreenPanelStyle
        : mode === 'docked' && dockRect
          ? {
              left: dockRect.x,
              top: dockRect.y,
              width: dockWidth,
              height: dockRect.height,
            }
          : {
              left: floatRect.x,
              top: floatRect.y,
              width: floatRect.width,
              height: floatRect.height,
            }

  const newTabButton = (
    <button type="button" className="browser-panel-new-tab shrink-0" onClick={openTabInCurrentGroup} disabled={!canAddTab} title={t('codeWorkspace.browserPanelNewTab')} aria-label={t('codeWorkspace.browserPanelNewTab')}>
      <Plus className="h-4 w-4" strokeWidth={1.8} />
    </button>
  )

  const groupMenuTabCount = groupMenu ? tabs.filter((tab) => browserPanelTabGroup(tab) === groupMenu.group).length : 0

  return (
    <div
      ref={panelRef}
      className={
        detached
          ? `browser-panel is-card${activeFullscreen ? ' is-fullscreen' : ''}${activeImmersive ? ' is-immersive' : ''}${visible ? '' : ' is-hidden'}`
          : embedded
            ? `browser-panel nodrag is-embedded${activeFullscreen ? ' is-fullscreen' : ''}${activeImmersive ? ' is-immersive' : ''}${visible ? '' : ' is-hidden'}`
            : `browser-panel surface-card nodrag ${activeFullscreen ? 'is-fullscreen' : `is-${mode}${mode === 'docked' && dockFlush ? ' is-flush-adjacent' : ''}`}${activeImmersive ? ' is-immersive' : ''}${visible ? '' : ' is-hidden'}`
      }
      style={panelStyle}
      aria-hidden={!visible}
    >
      {activeImmersive ? null : (
        <>
          <div className="browser-panel-header app-chrome" onPointerDown={detached ? cardWindowDrag.onPointerDown : embedded ? undefined : handleHeaderPointerDown} onPointerLeave={relaxTabStretch} title={embedded || detached ? undefined : t('codeWorkspace.browserPanelDragHint')}>
            {detached ? (
              // 卡片窗：拖动抓手（真移动 OS 窗口，由 header 的渲染层拖动接管），不是移动面板 DOM。
              <div className="browser-panel-drag-handle browser-panel-card-drag" title={t('codeWorkspace.browserPanelDragHandle')} aria-hidden="true">
                <GripVertical className="h-3.5 w-3.5" />
              </div>
            ) : !embedded && mode === 'floating' ? (
              <button type="button" className="browser-panel-drag-handle" onPointerDown={startFloatDrag} title={t('codeWorkspace.browserPanelDragHandle')} aria-label={t('codeWorkspace.browserPanelDragHandle')}>
                <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
            <div className="browser-panel-tabs-slot">
              <div
                ref={stripRef}
                className={`browser-panel-tab-strip${stretchTabWidth !== null ? ' is-close-stretch' : relaxingTabs ? ' is-relaxing' : ''}${stripEdges.start ? ' is-scroll-start' : ''}${stripEdges.end ? ' is-scroll-end' : ''}`}
                style={stretchTabWidth !== null ? ({ '--browser-panel-tab-stretch': `${stretchTabWidth}px` } as CSSProperties) : undefined}
                onDragOver={handleStripDragOver}
                onDrop={handleStripDrop}
                onDragLeave={handleStripDragLeave}
              >
                {groupedTabs
                  ? groupSections.map((section) => {
                      const expanded = stripFitsAll || expandedGroupSet.has(section.id)
                      return (
                        <Fragment key={section.id}>
                          <BrowserPanelGroupCapsule
                            groupId={section.id}
                            label={section.label}
                            count={section.tabs.length}
                            accent={section.accent}
                            active={section.id === group}
                            expanded={!stripFitsAll && expandedGroupSet.has(section.id)}
                            onClick={() => handleGroupCapsuleClick(section.id, expanded)}
                            onContextMenu={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              const rect = event.currentTarget.getBoundingClientRect()
                              setGroupMenu({ group: section.id, label: section.label, x: rect.left, y: rect.top })
                              setGroupMenuArmed(false)
                            }}
                          />
                          {expanded ? section.tabs.length === 0 ? stripFitsAll ? null : <span className="browser-panel-group-empty">{t('codeWorkspace.browserPanelGroupEmpty')}</span> : section.tabs.map((tab) => renderTabItem(tab)) : null}
                        </Fragment>
                      )
                    })
                  : groupTabs.map((tab) => renderTabItem(tab))}
              </div>
              {newTabButton}
            </div>
            {groupedTabs ? (
              <div ref={measureRef} className="browser-panel-group-measure" aria-hidden="true">
                {groupSections.map((section) => (
                  <Fragment key={section.id}>
                    <BrowserPanelGroupCapsule label={section.label} count={section.tabs.length} accent={section.accent} />
                    {section.tabs.map((tab) => renderTabItem(tab))}
                  </Fragment>
                ))}
              </div>
            ) : null}
            <div className="browser-panel-header-actions">
              {/* 地址栏兜底搜索引擎：输入非网址或网址找不到时自动切到所选引擎搜索。 */}
              <div className="browser-panel-search-switch" data-no-drag="true" aria-label={t('codeWorkspace.browserPanelSearchEngine')}>
                {BROWSER_SEARCH_ENGINES.map((engine) => {
                  const label = t(engine === 'baidu' ? 'codeWorkspace.browserPanelSearchBaidu' : 'codeWorkspace.browserPanelSearchGoogle')
                  return (
                    <button key={engine} type="button" className={`browser-panel-search-switch-btn${searchEngine === engine ? ' is-active' : ''}`} onClick={() => setSearchEngine(engine)} title={label} aria-pressed={searchEngine === engine}>
                      {label}
                    </button>
                  )
                })}
              </div>
              {/* 网页标注：所有宿主（含 Agent 右栏内嵌）都有，内嵌时不提供面板级控件。 */}
              <button
                type="button"
                className={`browser-panel-icon-btn browser-panel-annotate-btn${annotating ? ' is-annotating' : ''}`}
                data-no-drag="true"
                disabled={!activeTab?.url}
                onClick={() => void toggleAnnotation()}
                title={annotating ? t('codeWorkspace.browserAnnotationStop') : t('codeWorkspace.browserAnnotationStart')}
                aria-label={annotating ? t('codeWorkspace.browserAnnotationStop') : t('codeWorkspace.browserAnnotationStart')}
                aria-pressed={annotating}
              >
                <Highlighter className="h-3.5 w-3.5" strokeWidth={1.9} />
              </button>
              {activeAnnotations.length > 0 ? (
                <button
                  type="button"
                  className={`browser-panel-annotation-pill${annotationTray ? ' is-open' : ''}`}
                  data-no-drag="true"
                  onClick={(event) => (annotationTray ? setAnnotationTray(null) : openAnnotationTray(event.currentTarget))}
                  title={t('codeWorkspace.browserAnnotationTrayTitle')}
                  aria-label={t('codeWorkspace.browserAnnotationTrayTitle')}
                >
                  <span className="browser-panel-annotation-pill-count">{activeAnnotations.length}</span>
                  <span className="browser-panel-annotation-pill-label">{t('codeWorkspace.browserAnnotationPill')}</span>
                </button>
              ) : null}
              {/* 全屏两档：三个宿主（悬浮/停靠、Agent 右 rail、卡片窗）都有，rail 里也能整屏看网页。 */}
              <button
                type="button"
                className="browser-panel-icon-btn"
                onClick={fullscreen ? exitFullscreen : enterChromeFullscreen}
                title={fullscreen ? t('codeWorkspace.browserPanelExitFullscreen') : t('codeWorkspace.browserPanelFullscreen')}
                aria-label={fullscreen ? t('codeWorkspace.browserPanelExitFullscreen') : t('codeWorkspace.browserPanelFullscreen')}
                aria-pressed={fullscreen}
              >
                {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>
              {/* 只看网页：连面板自己的头部/工具栏一起隐去，整屏只剩网页（Shift+F11 同效）。 */}
              <button type="button" className="browser-panel-icon-btn" disabled={!activeTab?.url} onClick={toggleImmersive} title={t('codeWorkspace.browserPanelImmersive')} aria-label={t('codeWorkspace.browserPanelImmersive')} aria-pressed={activeImmersive}>
                <Fullscreen className="h-3.5 w-3.5" />
              </button>
              {embedded ? null : (
                <>
                  {detached ? null : (
                    <button
                      type="button"
                      className="browser-panel-icon-btn"
                      disabled={mode !== 'docked' && !canDock}
                      onClick={() => onSetMode?.(mode === 'docked' ? 'floating' : 'docked')}
                      title={mode === 'docked' ? t('codeWorkspace.browserPanelFloat') : canDock ? t('codeWorkspace.browserPanelDock') : t('codeWorkspace.browserPanelDockUnavailable')}
                      aria-label={mode === 'docked' ? t('codeWorkspace.browserPanelFloat') : t('codeWorkspace.browserPanelDock')}
                    >
                      {mode === 'docked' ? <PictureInPicture2 className="h-3.5 w-3.5" /> : <PanelRight className="h-3.5 w-3.5" />}
                    </button>
                  )}
                  {detached ? (
                    <>
                      {/* 顶层卡片窗专用：置顶档 ⇄ 普通窗口档（可被盖住、进任务栏）。 */}
                      <button
                        type="button"
                        className={`browser-panel-icon-btn browser-panel-pin-btn${cardPinned ? ' is-pinned' : ''}`}
                        onClick={onToggleCardPinned}
                        title={cardPinned ? t('codeWorkspace.browserPanelUnpin') : t('codeWorkspace.browserPanelPin')}
                        aria-label={cardPinned ? t('codeWorkspace.browserPanelUnpin') : t('codeWorkspace.browserPanelPin')}
                        aria-pressed={cardPinned}
                      >
                        {cardPinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
                      </button>
                      {/* 顶层卡片窗专用：窗口被拖丢（屏幕边缘 / 多屏切换）后一键回位。 */}
                      <button type="button" className="browser-panel-icon-btn" onClick={() => void window.electronAPI.resetBrowserCardPosition().catch(() => undefined)} title={t('codeWorkspace.browserPanelResetPosition')} aria-label={t('codeWorkspace.browserPanelResetPosition')}>
                        <LocateFixed className="h-3.5 w-3.5" />
                      </button>
                      {/* 顶层卡片窗专用：最小化到系统（置顶档不进任务栏，用全局快捷键唤回）。 */}
                      <button type="button" className="browser-panel-icon-btn" onClick={() => void window.electronAPI.minimizeWindow().catch(() => undefined)} title={t('common.minimize')} aria-label={t('common.minimize')}>
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      {/* 顶层卡片窗专用：窗口最大化/还原（区别于上面的系统全屏）。 */}
                      <button type="button" className="browser-panel-icon-btn" onClick={onToggleCardMaximized} title={cardMaximized ? t('common.restore') : t('common.maximize')} aria-label={cardMaximized ? t('common.restore') : t('common.maximize')} aria-pressed={cardMaximized}>
                        {cardMaximized ? <Copy className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
                      </button>
                    </>
                  ) : null}
                  <button type="button" className="browser-panel-icon-btn" onClick={onClose} title={t('codeWorkspace.browserPanelClose')} aria-label={t('codeWorkspace.browserPanelClose')}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="browser-panel-toolbar" data-no-drag="true">
            <button type="button" className="browser-panel-icon-btn" onClick={handleBack} disabled={!canGoBack} title={t('codeWorkspace.htmlPreviewBack')} aria-label={t('codeWorkspace.htmlPreviewBack')}>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <button type="button" className="browser-panel-icon-btn" onClick={handleForward} disabled={!canGoForward} title={t('codeWorkspace.htmlPreviewForward')} aria-label={t('codeWorkspace.htmlPreviewForward')}>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button type="button" className="browser-panel-icon-btn" onClick={handleReload} disabled={!activeTab?.url} title={t('codeWorkspace.htmlRefresh')} aria-label={t('codeWorkspace.htmlRefresh')}>
              <RotateCw className="h-3.5 w-3.5" />
            </button>
            {activeTab && activeTab.owner === 'user' && activeTab.url ? (
              <button
                type="button"
                className={`browser-panel-icon-btn browser-panel-view-mode-btn${activeViewMode === 'webview' ? ' is-webview' : ''}`}
                disabled={switchingViewModeTabId === activeTab.id}
                onClick={() => handleToggleViewMode(activeTab.id)}
                title={t('codeWorkspace.browserPanelSwitchViewModeTip', { mode: t(activeViewMode === 'webview' ? 'codeWorkspace.browserPanelViewModeWebview' : 'codeWorkspace.browserPanelViewModeWebContentsView') })}
                aria-label={t('codeWorkspace.browserPanelSwitchViewMode')}
                aria-pressed={activeViewMode === 'webview'}
              >
                <Layers className="h-3.5 w-3.5" />
              </button>
            ) : null}
            <div className="browser-panel-address">
              {loading ? <Loader2 className="browser-panel-address-spinner h-3 w-3 animate-spin" aria-hidden="true" /> : null}
              <input
                type="text"
                className="browser-panel-address-input"
                value={addressDraft}
                spellCheck={false}
                placeholder={t('codeWorkspace.browserPanelAddressHint', { engine: t(searchEngine === 'baidu' ? 'codeWorkspace.browserPanelSearchBaidu' : 'codeWorkspace.browserPanelSearchGoogle') })}
                onChange={(event) => setAddressDraft(event.target.value)}
                onFocus={(event) => {
                  setAddressFocused(true)
                  event.currentTarget.select()
                }}
                onBlur={() => {
                  setAddressFocused(false)
                  setAddressDraft(activeUrl)
                }}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submitAddress()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setAddressDraft(activeUrl)
                    event.currentTarget.blur()
                  }
                }}
              />
            </div>
            <BrowserPanelDownloads active={visible && !activeImmersive} />
          </div>
        </>
      )}

      <div className="browser-panel-body">
        {tabs.length === 0 ? (
          <div className="browser-panel-empty browser-panel-empty-cards">{renderNewTabCards()}</div>
        ) : groupTabs.length === 0 ? (
          <div className="browser-panel-empty">
            <Globe className="h-5 w-5" aria-hidden="true" />
            <p className="browser-panel-empty-title">{t('codeWorkspace.browserPanelGroupEmpty')}</p>
            <button
              type="button"
              className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
              onClick={() => {
                stopFocus()
                setGroup('user')
              }}
            >
              {t('codeWorkspace.browserPanelGroupUser')}
            </button>
          </div>
        ) : (
          groupTabs.map((tab) =>
            tab.url ? (
              agentBusy && tab.id === activeTab?.id ? (
                <BrowserPanelBusyState key={tab.id} viewport={busyTabViewport} onOpenExternal={() => openAgentTabInCard(tab.id)} />
              ) : (
                <BrowserPanelGuest key={tab.id} tabId={tab.id} active={tab.id === activeTab?.id} visible={visible} viewMode={browserPanelTabViewMode(tab, viewModeRules)} url={tab.url} viewState={viewStates[tab.id]} onRetry={handleRetry} />
              )
            ) : (
              <div key={tab.id} className={`browser-panel-guest${tab.id === activeTab?.id ? ' is-active' : ' is-inactive'}`}>
                <div className="browser-panel-empty browser-panel-empty-cards">{renderNewTabCards()}</div>
              </div>
            ),
          )
        )}
      </div>

      {embedded || detached || activeFullscreen ? null : mode === 'docked' ? (
        <div className="browser-panel-dock-resize" onPointerDown={startDockResize}>
          <div className="browser-panel-dock-resize-line" />
        </div>
      ) : (
        FLOAT_RESIZE_EDGES.map((edge) => <div key={edge} className="browser-panel-float-resize" style={edgeStyle(edge)} onPointerDown={startFloatResize(edge)} />)
      )}

      {annotationTray && activeTab ? <BrowserPanelAnnotationTray annotations={activeAnnotations} anchor={annotationTray} onClose={() => setAnnotationTray(null)} onSend={sendAnnotationsToAgent} onFocus={focusAnnotationOnPage} onRemove={(annotation) => removeAnnotation(annotation.tabId, annotation.id)} /> : null}

      {groupMenu ? (
        <ContextCascader
          x={groupMenu.x}
          y={groupMenu.y}
          layout="grouped"
          fitHeight
          onClose={() => setGroupMenu(null)}
          sections={[
            {
              id: 'browser-panel-group',
              label: groupMenu.label,
              items: [
                {
                  id: 'close-all-tabs',
                  label: groupMenuArmed ? t('codeWorkspace.browserPanelCloseAllTabsConfirm') : t('codeWorkspace.browserPanelCloseAllTabs'),
                  icon: <X className="h-3.5 w-3.5" />,
                  count: String(groupMenuTabCount),
                  danger: groupMenuArmed,
                  keepOpenOnSelect: !groupMenuArmed,
                  disabled: groupMenuTabCount === 0,
                  onSelect: () => {
                    if (!groupMenuArmed) {
                      setGroupMenuArmed(true)
                      return
                    }
                    stopFocus()
                    closeGroupTabs(groupMenu.group)
                    setGroupMenu(null)
                  },
                },
              ],
            },
          ]}
        />
      ) : null}

      {tabMenu
        ? (() => {
            const tab = tabs.find((item) => item.id === tabMenu.tabId)
            if (!tab) return null
            const mode = browserPanelTabViewMode(tab, viewModeRules)
            return (
              <ContextCascader
                x={tabMenu.x}
                y={tabMenu.y}
                layout="grouped"
                fitHeight
                onClose={() => setTabMenu(null)}
                sections={[
                  {
                    id: 'browser-panel-tab',
                    label: browserTabLabel(tab) || t('codeWorkspace.browserPanelUntitledTab'),
                    items: [
                      {
                        id: 'switch-view-mode',
                        label: t('codeWorkspace.browserPanelSwitchViewMode'),
                        icon: <Layers className="h-3.5 w-3.5" />,
                        description: t('codeWorkspace.browserPanelSwitchViewModeHint'),
                        disabled: switchingViewModeTabId === tab.id,
                        onSelect: () => handleToggleViewMode(tab.id),
                      },
                    ],
                  },
                ]}
              />
            )
          })()
        : null}
    </div>
  )
}
