import { BrowserWindow, ipcMain } from 'electron'
import type { BrowserPanelViewport } from '../../../shared/browserPanel/geometry'
import type { BrowserPanelGuestDragState } from '../../../shared/browserPanel/guestDrag'
import type { BrowserPanelGuestGestureMessage, BrowserPanelGuestRect, BrowserPanelGuestShortcutMessage, BrowserPanelHost } from '../../../shared/browserPanel/types'
import type { BrowserPanelService } from '../browser-panel/browser-panel-service'
import { readPanelRect } from '../browser-panel/browser-panel-service'
import { IPC } from '../ipc'

function readString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readHost(value: unknown): BrowserPanelHost {
  if (value === 'rail') return 'rail'
  if (value === 'card') return 'card'
  return 'panel'
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 拖动快照宽松校验：字段缺失就放弃接管（renderer 自己的拖动仍然工作）。 */
function readGuestDragState(value: unknown): BrowserPanelGuestDragState | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const rect = readPanelRect(record.rect)
  const pressX = readNumber(record.pressX)
  const pressY = readNumber(record.pressY)
  const lastX = readNumber(record.lastX)
  const lastY = readNumber(record.lastY)
  if (!rect || pressX === null || pressY === null || lastX === null || lastY === null) return null
  return { pressX, pressY, lastX, lastY, active: record.active === true, rect, ended: false }
}

function readGuestDragViewport(value: unknown): BrowserPanelViewport | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const width = readNumber(record.width)
  const height = readNumber(record.height)
  if (width === null || height === null || width <= 0 || height <= 0) return null
  const viewport: BrowserPanelViewport = { width, height }
  const insetTop = readNumber(record.insetTop)
  const insetHeaderCard = readNumber(record.insetHeaderCard)
  if (insetTop !== null) viewport.insetTop = insetTop
  if (insetHeaderCard !== null) viewport.insetHeaderCard = insetHeaderCard
  return viewport
}

function broadcast(channel: string, payload: unknown): void {
  for (const view of BrowserWindow.getAllWindows()) {
    if (!view.isDestroyed()) view.webContents.send(channel, payload)
  }
}

export function registerBrowserPanelIpcHandlers(deps: { browserPanelService: BrowserPanelService; closeBrowserCard: (options?: { restoreVisible?: boolean }) => void; isBrowserCardOpen: () => boolean; setBrowserCardStoredBounds: (bounds: BrowserPanelGuestRect | null) => void }): void {
  const service = deps.browserPanelService

  ipcMain.handle(IPC.BROWSER_PANEL_ENSURE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return null
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    if (!tabId) return null
    const meta = record.meta && typeof record.meta === 'object' ? (record.meta as Record<string, unknown>) : undefined
    return service.ensureTab({
      tabId,
      url: readString(record.url),
      meta: meta
        ? {
            owner: meta.owner === 'agent' ? 'agent' : 'user',
            projectId: readString(meta.projectId) || undefined,
            scopeId: readString(meta.scopeId) || undefined,
            threadId: readString(meta.threadId) || undefined,
          }
        : undefined,
    })
  })

  ipcMain.handle(IPC.BROWSER_PANEL_NAVIGATE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const url = readString(record.url)
    if (!tabId || !url) return false
    service.navigate(tabId, url)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_RELOAD, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (!tabId) return false
    service.reload(tabId)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_BACK, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (!tabId) return false
    service.goBack(tabId)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_FORWARD, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (!tabId) return false
    service.goForward(tabId)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_SET_ACTIVE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (!tabId) return false
    service.setActive(tabId)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_SET_BOUNDS, (event, payload: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const rect = readPanelRect(record.rect)
    if (!tabId || !rect) return false
    service.setBounds(tabId, rect, record.visible === true, readHost(record.host), win)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_CLOSE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (!tabId) return false
    service.closeTab(tabId)
    return true
  })

  ipcMain.handle(IPC.BROWSER_PANEL_LIST_TABS, (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return []
    return service.listTabs()
  })

  // 卡片窗收起：关闭按钮、快捷键与应用内 Ctrl+B 共用；restoreVisible 表示顺手在主窗口展开面板。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_CLOSE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const restoreVisible = (payload as Record<string, unknown> | null)?.restoreVisible === true
    deps.closeBrowserCard({ restoreVisible })
    return true
  })

  // 渲染窗口重载后重新对齐卡片状态（HMR / 崩溃恢复时 store 是新的）。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_STATE_QUERY, (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    return deps.isBrowserCardOpen()
  })

  // 卡片窗矩形的持久化回灌：renderer 拥有 localStorage，主进程只接收并记住。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_SET_STORED_BOUNDS, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    deps.setBrowserCardStoredBounds(readPanelRect(payload))
    return true
  })

  // 访客视图 → 主进程：只接受受管视图，转交宿主 renderer 还原手势/快捷键。
  ipcMain.on(IPC.BROWSER_PANEL_GUEST_GESTURE, (event, message: BrowserPanelGuestGestureMessage) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId || !message || typeof message !== 'object') return
    // 悬浮面板的右键拖动会话：主进程先直接移动原生视图，再广播给 renderer 跟随 DOM 卡片。
    service.stepGuestDrag(tabId, message)
    // 手势只投递给「正在承载该视图」的窗口：卡片窗/面板/rail 之间的坐标基准各不相干，
    // 发给别的窗口只会用过期矩形误触发应用级导航。
    const hostWindow = service.getHostWindow(tabId)
    if (hostWindow) hostWindow.webContents.send(IPC.BROWSER_PANEL_GUEST_GESTURE, { tabId, message })
    else broadcast(IPC.BROWSER_PANEL_GUEST_GESTURE, { tabId, message })
  })

  // 拖动会话由 renderer 在越过起拖阀值后开启：带上当前矩形、视口与宿主，主进程接管后续消息。
  ipcMain.on(IPC.BROWSER_PANEL_GUEST_DRAG_BEGIN, (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const drag = readGuestDragState(record.drag)
    const viewport = readGuestDragViewport(record.viewport)
    if (!tabId || !drag || !viewport) return
    service.beginGuestDrag(tabId, drag, viewport, readHost(record.host), win)
  })

  ipcMain.on(IPC.BROWSER_PANEL_GUEST_DRAG_END, (_event, payload) => {
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (tabId) service.endGuestDrag(tabId)
  })

  ipcMain.on(IPC.BROWSER_PANEL_GUEST_SHORTCUT, (event, message: BrowserPanelGuestShortcutMessage) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId || !message || typeof message !== 'object') return
    broadcast(IPC.BROWSER_PANEL_GUEST_SHORTCUT, { tabId, message })
  })
}
