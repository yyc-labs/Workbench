/** 内置浏览器（WebContentsView）跨进程契约：renderer / preload / main 共用。 */

export type BrowserPanelTabOwner = 'user' | 'agent'

/** 宿主类型：全局面板 / Agent 右 rail / 系统级顶层卡片窗；同一时刻一个标签只有一个宿主可见。 */
export type BrowserPanelHost = 'panel' | 'rail' | 'card'

/** 卡片窗开关状态：主进程广播给所有渲染窗口（主窗口据此让位/恢复应用内面板）。 */
export interface BrowserPanelCardStateEvent {
  open: boolean
  /** 关闭卡片后直接在主窗口展开面板（应用内 Ctrl+B 的意图）。 */
  restoreVisible?: boolean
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
  /** 文档纪元：主框架导航一次 +1，快照据此判断是否失效。 */
  documentEpoch: number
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
}

export interface BrowserPanelTabAddedEvent {
  tab: BrowserPanelTabRecord
}

export interface BrowserPanelTabRemovedEvent {
  tabId: string
}

export interface BrowserPanelTabMetaInput {
  owner?: BrowserPanelTabOwner
  projectId?: string
  scopeId?: string
  threadId?: string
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
      download: { tabId: string; owner: BrowserPanelTabOwner; filename: string; path?: string; state: 'completed' | 'cancelled' | 'interrupted' | 'denied'; reason?: 'too_large' | 'user_denied' | 'failed'; bytes: number }
    }
