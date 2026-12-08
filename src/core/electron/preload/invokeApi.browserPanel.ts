import { ipcRenderer } from 'electron'
import type { BrowserPanelViewport } from '../../shared/browserPanel/geometry'
import type { BrowserPanelGuestDragState } from '../../shared/browserPanel/guestDrag'
import type { BrowserPanelGuestRect, BrowserPanelHost, BrowserPanelTabMetaInput, BrowserPanelTabRecord } from '../../shared/browserPanel/types'
import { IPC } from '../main/ipc'

export function createBrowserPanelInvokeApi() {
  return {
    ensureBrowserPanelTab: (input: { tabId: string; url?: string; meta?: BrowserPanelTabMetaInput }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_ENSURE, input) as Promise<BrowserPanelTabRecord | null>,
    navigateBrowserPanel: (tabId: string, url: string) => ipcRenderer.invoke(IPC.BROWSER_PANEL_NAVIGATE, { tabId, url }) as Promise<boolean>,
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
    closeBrowserPanelCard: (options?: { restoreVisible?: boolean }) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_CLOSE, options ?? {}) as Promise<boolean>,
    getBrowserPanelCardState: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_STATE_QUERY) as Promise<boolean>,
    /** 渲染窗口把 localStorage 里的卡片窗矩形回灌给主进程（下次创建窗口时还原）。 */
    setBrowserCardStoredBounds: (bounds: BrowserPanelGuestRect | null) => ipcRenderer.invoke(IPC.BROWSER_PANEL_CARD_SET_STORED_BOUNDS, bounds) as Promise<boolean>,
    listBrowserPanelTabs: () => ipcRenderer.invoke(IPC.BROWSER_PANEL_LIST_TABS) as Promise<BrowserPanelTabRecord[]>,
  }
}
