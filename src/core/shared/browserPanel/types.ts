/** 内置浏览器（WebContentsView）跨进程契约：renderer / preload / main 共用。 */

export type BrowserPanelTabOwner = 'user' | 'agent'

/** 宿主类型：全局面板 vs Agent 右 rail；同一时刻一个标签只有一个宿主可见。 */
export type BrowserPanelHost = 'panel' | 'rail'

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
