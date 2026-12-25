import type { BrowserPanelAnnotation } from './annotation'

/** 内置浏览器（WebContentsView）跨进程契约：renderer / preload / main 共用。 */

export type BrowserPanelTabOwner = 'user' | 'agent'

/** 用户标签的视图引擎：默认 WebContentsView，反自动化站点可切到 <webview> guest。Agent 标签恒为 webcontentsview。 */
export type BrowserPanelViewMode = 'webcontentsview' | 'webview'

/** 宿主类型：全局面板 / Agent 右 rail / 系统级顶层卡片窗；同一时刻一个标签只有一个宿主可见。 */
export type BrowserPanelHost = 'panel' | 'rail' | 'card'

/** 卡片窗开关状态：主进程广播给所有渲染窗口（主窗口据此让位/恢复应用内面板）。 */
export interface BrowserPanelCardStateEvent {
  open: boolean
  /** 置顶档：true = 顶层卡片（常驻最前、不进任务栏、跨虚拟桌面）；false = 普通窗口（可被盖住、进任务栏）。 */
  pinned: boolean
  /** 关闭卡片后直接在主窗口展开面板（应用内 Ctrl+B 的意图）。 */
  restoreVisible?: boolean
  /** 本次唤起是否沿用会话内记住的窗口全屏（全屏查看 / 只看网页）。 */
  fullscreen?: boolean
  /** 是否处于「只看网页」档（仅 fullscreen 为 true 时有意义）。 */
  immersive?: boolean
}

/** 卡片窗显示状态（最大化 / 全屏查看 / 只看网页）：主进程维护并广播给渲染层落盘，重启后复用。 */
export interface BrowserPanelCardDisplayState {
  maximized: boolean
  fullscreen: boolean
  immersive: boolean
}

export interface BrowserPanelGuestRect {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserPanelViewState {
  tabId: string
  url?: string
  title?: string
  canGoBack?: boolean
  canGoForward?: boolean
  status?: 'loading' | 'ready' | 'error' | 'crashed'
  /** did-fail-load 的错误描述，仅用于错误卡展示。 */
  error?: string
  /** SPA 路由（pushState/锚点）变化：只更新地址，不写「最近访问」。 */
  inPage?: boolean
  /** 当前页面缩放比例（1 = 100%）。 */
  zoomFactor?: number
}

/** 主进程持有的标签记录（含归属，供 Agent 跨 scope 判定）。 */
export interface BrowserPanelTabRecord {
  id: string
  url: string
  title: string
  owner: BrowserPanelTabOwner
  projectId?: string
  /** Agent 标签的 scope（主 Agent=会话 id，子 Agent=独立 scope）。 */
  scopeId?: string
  threadId?: string
  /** 视图引擎（仅 owner === 'user' 生效；缺省按域名规则解析，Agent 标签恒为 webcontentsview）。 */
  viewMode?: BrowserPanelViewMode
  /** 文档纪元：主框架导航一次 +1，快照据此判断是否失效。 */
  documentEpoch: number
  /**
   * Agent 标签自己的运行视口（CSS px）。页面布局始终按它渲染，
   * 用户面板/rail 只做等比缩放展示；缺省沿用全局设置。
   */
  viewport?: { width: number; height: number }
}

export interface BrowserPanelGuestGestureMessage {
  type: 'browser-panel:mouse-gesture'
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  clientX: number
  clientY: number
  screenX: number
  screenY: number
  button: number
  buttons: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export interface BrowserPanelGuestShortcutMessage {
  type: 'browser-panel:host-shortcut'
  key: string
  code?: string
  shiftKey?: boolean
  altKey?: boolean
  repeat?: boolean
}

export type BrowserZoomDirection = 'in' | 'out' | 'reset'

export interface BrowserPanelGuestZoomMessage {
  type: 'browser-panel:guest-zoom'
  direction: BrowserZoomDirection
}

export interface BrowserPanelTabAddedEvent {
  tab: BrowserPanelTabRecord
}

/** Agent 在某个标签上执行操作（工具调用 / 显式切换）：供「聚焦」模式跟随当前标签。 */
export interface BrowserPanelAgentActivityEvent {
  tabId: string
  owner: BrowserPanelTabOwner
  projectId?: string
  scopeId?: string
  threadId?: string
}

export interface BrowserPanelTabRemovedEvent {
  tabId: string
}

export type BrowserPanelDownloadState = 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted' | 'denied'

export type BrowserPanelDownloadReason = 'too_large' | 'user_denied' | 'failed'

/** 浏览器下载状态（主进程权威）：进行中按节流推送，终态再推一次。 */
export interface BrowserPanelDownloadEvent {
  id: string
  tabId: string
  owner: BrowserPanelTabOwner
  filename: string
  path?: string
  state: BrowserPanelDownloadState
  reason?: BrowserPanelDownloadReason
  receivedBytes: number
  totalBytes: number
}

export interface BrowserPanelTabMetaInput {
  owner?: BrowserPanelTabOwner
  projectId?: string
  scopeId?: string
  threadId?: string
  viewMode?: BrowserPanelViewMode
}

/** renderer 的 <webview> guest 就绪后向主进程上报，供主进程复用 hookWebContents。 */
export interface BrowserPanelGuestReadyEvent {
  tabId: string
  webContentsId: number
}

/** 主进程 → renderer：<webview> 模式标签的导航/刷新指令（DOM 元素归 renderer 持有）。 */
export interface BrowserPanelWebviewCommandEvent {
  tabId: string
  action: 'loadURL' | 'reload' | 'back' | 'forward'
  url?: string
}

/** 面板 → Agent 服务的事件扇出（Tracker / 样式注入 / 等待条件都消费这一份）。 */
export type BrowserPanelTabEvent =
  | { type: 'agent-tab-created'; tabId: string; url: string }
  | { type: 'tab-navigated'; tabId: string; url: string; owner: BrowserPanelTabOwner }
  | { type: 'tab-closed'; tabId: string }
  | {
      type: 'popup-attempt'
      attempt: { status: 'created' | 'suppressed'; openerTabId: string; scopeId: string; tabId?: string; url?: string; reason?: 'scope_limit' }
    }
  | {
      type: 'download'
      download: { tabId: string; owner: BrowserPanelTabOwner; filename: string; path?: string; state: Exclude<BrowserPanelDownloadState, 'progressing' | 'paused'>; reason?: BrowserPanelDownloadReason; bytes: number }
    }

/**
 * 网页标注事件：主进程把页面内采集到的标注、「修改 / 删除」与「标注模式结束」转发给渲染层。
 * 只带结构化数据，页面脚本无法借这条通道下发任何指令。
 */
export type BrowserPanelAnnotationEvent =
  | { type: 'created'; tabId: string; annotation: BrowserPanelAnnotation }
  | { type: 'updated'; tabId: string; annotation: BrowserPanelAnnotation }
  | { type: 'removed'; tabId: string; annotationId: string }
  | { type: 'exited'; tabId: string; reason: 'user' | 'navigated' | 'unavailable' }
