import { ipcRenderer } from 'electron'
import type { BrowserPanelAnnotationLabels } from '../../shared/browserPanel/annotation'
import type { BrowserPanelViewport } from '../../shared/browserPanel/geometry'
import type { BrowserPanelGuestDragState } from '../../shared/browserPanel/guestDrag'
import type { BrowserPanelCardDisplayState, BrowserPanelCardStateEvent, BrowserPanelDownloadEvent, BrowserPanelGuestRect, BrowserPanelHost, BrowserPanelTabMetaInput, BrowserPanelTabRecord, BrowserPanelViewMode, BrowserZoomDirection } from '../../shared/browserPanel/types'
import { IPC } from '../main/ipc'

export function createBrowserPanelInvokeApi() {
  return {
    ensureBrowserPanelTab: (input: { tabId: string; url?: string; meta?: BrowserPanelTabMetaInput; viewMode?: BrowserPanelViewMode }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ENSURE, input) as Promise<BrowserPanelTabRecord | null>,
    setBrowserPanelViewMode: (tabId: string, viewMode: BrowserPanelViewMode) => ipcRenderer.invoke(IPC.BROWSER_PANEL_SET_VIEW_MODE, { tabId, viewMode }) as Promise<BrowserPanelTabRecord | null>,
    prepareBrowserPanelWebview: (tabId: string, url: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_WEBVIEW_PREPARE, { tabId, url }) as Promise<boolean>,
    reportBrowserPanelWebviewGuest: (tabId: string, webContentsId: number) => ipcRenderer.invoke(IPC.BROWSER_PANEL_WEBVIEW_GUEST, { tabId, webContentsId }) as Promise<boolean>,
    navigateBrowserPanel: (tabId: string, url: string, viewMode?: BrowserPanelViewMode) => ipcRenderer.invoke(IPC.BROWSER_PANEL_NAVIGATE, { tabId, url, viewMode }) as Promise<boolean>,
    reloadBrowserPanel: (tabId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_RELOAD, { tabId }) as Promise<boolean>,
    backBrowserPanel: (tabId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_BACK, { tabId }) as Promise<boolean>,
    forwardBrowserPanel: (tabId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_FORWARD, { tabId }) as Promise<boolean>,
    setActiveBrowserPanelTabView: (tabId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_SET_ACTIVE, { tabId }) as Promise<boolean>,
    setBrowserPanelViewBounds: (input: { tabId: string; rect: BrowserPanelGuestRect; visible: boolean; host: BrowserPanelHost }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_SET_BOUNDS, input) as Promise<boolean>,
    /** 访客右键拖动会话：主进程接管后每条鼠标消息直接 setBounds，不必每帧派发；用 send 不等回执。 */
    beginBrowserPanelGuestDrag: (input: { tabId: string; drag: BrowserPanelGuestDragState; viewport: BrowserPanelViewport; host: BrowserPanelHost }) => {
      ipcRenderer.send(IPC.BROWSER_PANEL_GUEST_DRAG_BEGIN, input)
    },
    endBrowserPanelGuestDrag: (tabId: string) => {
      ipcRenderer.send(IPC.BROWSER_PANEL_GUEST_DRAG_END, { tabId })
    },
    closeBrowserPanelView: (tabId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CLOSE, { tabId }) as Promise<boolean>,
    /** HTML 预览 webview 复用内置浏览器按站点缩放：无 direction 时查询，带 direction 时步进并落盘。 */
    browserPanelZoom: (url: string, direction?: BrowserZoomDirection) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ZOOM, url, direction) as Promise<number>,
    openBrowserPanelCard: (options?: { pinned?: boolean; tabId?: string; chromeHeight?: number }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_OPEN, options ?? {}) as Promise<boolean>,
    closeBrowserPanelCard: (options?: { restoreVisible?: boolean }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_CLOSE, options ?? {}) as Promise<boolean>,
    getBrowserPanelCardState: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_STATE_QUERY) as Promise<BrowserPanelCardStateEvent>,
    /** 顶层卡片窗切置顶档/普通窗口档。 */
    setBrowserCardPinned: (pinned: boolean) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_SET_PINNED, { pinned }) as Promise<boolean>,
    /** 渲染窗口把 localStorage 里的置顶档回灌给主进程（窗口创建前就能拿到）。 */
    setBrowserCardStoredPinned: (pinned: boolean) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_SET_STORED_PINNED, { pinned }) as Promise<boolean>,
    /** 渲染窗口把 localStorage 里的卡片窗矩形回灌给主进程（下次创建窗口时还原）。 */
    setBrowserCardStoredBounds: (bounds: BrowserPanelGuestRect | null) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_SET_STORED_BOUNDS, bounds) as Promise<boolean>,
    /** 渲染窗口把 localStorage 里的卡片窗显示状态（最大化 / 全屏 / 只看网页）回灌给主进程。 */
    setBrowserCardStoredDisplayState: (state: BrowserPanelCardDisplayState) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_SET_STORED_DISPLAY_STATE, state) as Promise<boolean>,
    /** 顶层卡片窗回到鼠标所在显示器的默认居中位置（保留窗口大小）。 */
    resetBrowserCardPosition: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_RESET_POSITION) as Promise<boolean>,
    /** 上报卡片窗「只看网页」档切换（主进程会话内记忆，下次唤起恢复）。 */
    setBrowserCardImmersive: (immersive: boolean) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_SET_IMMERSIVE, { immersive }) as Promise<boolean>,
    /** 卡片窗最大化/还原：全屏时只切「退出全屏后是否最大化」，不离开全屏。 */
    toggleBrowserCardMaximize: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_TOGGLE_MAXIMIZE) as Promise<boolean>,
    /** 卡片窗逻辑最大化状态（全屏下反映退出全屏后的目标状态）。 */
    isBrowserCardMaximized: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_IS_MAXIMIZED) as Promise<boolean>,
    listBrowserPanelTabs: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_LIST_TABS) as Promise<BrowserPanelTabRecord[]>,
    getBrowserPanelFavicon: (url: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_FAVICON, url) as Promise<string | null>,
    listBrowserPanelDownloads: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_DOWNLOADS_LIST) as Promise<BrowserPanelDownloadEvent[]>,
    revealBrowserPanelDownload: (id: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_DOWNLOAD_REVEAL, { id }) as Promise<boolean>,
    pauseBrowserPanelDownload: (id: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_DOWNLOAD_PAUSE, { id }) as Promise<boolean>,
    resumeBrowserPanelDownload: (id: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_DOWNLOAD_RESUME, { id }) as Promise<boolean>,
    cancelBrowserPanelDownload: (id: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_DOWNLOAD_CANCEL, { id }) as Promise<boolean>,
    /** 进入网页标注模式：labels 由渲染层按当前语言提供，主进程注入页内浮层用。 */
    startBrowserAnnotation: (tabId: string, labels: BrowserPanelAnnotationLabels) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ANNOTATION_START, { tabId, labels }) as Promise<boolean>,
    stopBrowserAnnotation: (tabId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ANNOTATION_STOP, { tabId }) as Promise<boolean>,
    focusBrowserAnnotation: (tabId: string, target: { annotationId: string; selector: string; tag: string; text: string; rect: BrowserPanelGuestRect }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ANNOTATION_FOCUS, { tabId, ...target }) as Promise<boolean>,
    removeBrowserAnnotation: (tabId: string, annotationId: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ANNOTATION_REMOVE, { tabId, annotationId }) as Promise<boolean>,
  }
}
