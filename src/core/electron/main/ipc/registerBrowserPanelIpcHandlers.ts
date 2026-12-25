import { dirname } from 'node:path'
import { BrowserWindow, ipcMain, shell } from 'electron'
import type { BrowserPanelAnnotationLabels } from '../../../shared/browserPanel/annotation'
import type { BrowserPanelViewport } from '../../../shared/browserPanel/geometry'
import type { BrowserPanelGuestDragState } from '../../../shared/browserPanel/guestDrag'
import type { BrowserPanelCardDisplayState, BrowserPanelGuestGestureMessage, BrowserPanelGuestRect, BrowserPanelGuestShortcutMessage, BrowserPanelGuestZoomMessage, BrowserPanelHost, BrowserZoomDirection } from '../../../shared/browserPanel/types'
import { BROWSER_ZOOM_DEFAULT } from '../../../shared/browserPanel/zoom'
import { fetchBrowserFaviconDataUrl } from '../browser-panel/browser-favicon-service'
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

export function registerBrowserPanelIpcHandlers(deps: {
  browserPanelService: BrowserPanelService
  openBrowserCard: (options?: { pinned?: boolean; width?: number; height?: number }) => void
  /** 网页视图在卡片窗真正可见：此时揭开窗口，避免露出空窗口再填页面。 */
  revealBrowserCard: () => void
  closeBrowserCard: (options?: { restoreVisible?: boolean }) => void
  isBrowserCardOpen: () => boolean
  isBrowserCardPinned: () => boolean
  setBrowserCardPinned: (pinned: boolean) => void
  setBrowserCardStoredPinned: (pinned: boolean) => void
  setBrowserCardStoredBounds: (bounds: BrowserPanelGuestRect | null) => void
  resetBrowserCardPosition: () => void
  setBrowserCardImmersive: (immersive: boolean) => void
  getBrowserCardViewState: () => { fullscreen: boolean; immersive: boolean }
  /** 卡片窗最大化/还原（全屏时只切「退出全屏后是否最大化」）。 */
  toggleBrowserCardMaximize: () => boolean
  /** 卡片窗逻辑最大化状态（全屏下反映退出全屏后的目标状态）。 */
  isBrowserCardMaximized: () => boolean
  /** 卡片窗显示状态持久化回灌（最大化 / 全屏 / 只看网页）。 */
  setBrowserCardStoredDisplayState: (state: BrowserPanelCardDisplayState) => void
}): void {
  const service = deps.browserPanelService

  const readViewMode = (value: unknown): 'webcontentsview' | 'webview' | undefined => (value === 'webview' || value === 'webcontentsview' ? value : undefined)

  ipcMain.handle(IPC.BROWSER_PANEL_ENSURE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return null
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    if (!tabId) return null
    const meta = record.meta && typeof record.meta === 'object' ? (record.meta as Record<string, unknown>) : undefined
    return service.ensureTab({
      tabId,
      url: readString(record.url),
      viewMode: readViewMode(record.viewMode),
      meta: meta
        ? {
            owner: meta.owner === 'agent' ? 'agent' : 'user',
            projectId: readString(meta.projectId) || undefined,
            scopeId: readString(meta.scopeId) || undefined,
            threadId: readString(meta.threadId) || undefined,
            viewMode: readViewMode(meta.viewMode),
          }
        : undefined,
    })
  })

  ipcMain.handle(IPC.BROWSER_PANEL_SET_VIEW_MODE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return null
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const viewMode = readViewMode(record.viewMode)
    if (!tabId || !viewMode) return null
    return service.setViewMode(tabId, viewMode)
  })

  // renderer 挂载 <webview> 前预登记归属：will-attach-webview 只放行已登记窗口与地址。
  ipcMain.handle(IPC.BROWSER_PANEL_WEBVIEW_PREPARE, (event, payload: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const url = readString(record.url)
    if (!tabId || !url) return false
    return service.prepareWebviewGuest(tabId, url, win)
  })

  // renderer 的 <webview> 就绪上报：只认受管 tabId 与 did-attach-webview 记录；
  // guest 销毁由主进程 destroyed 事件清理，不接受渲染层传 null 清空归属（防止跨窗竞态）。
  ipcMain.handle(IPC.BROWSER_PANEL_WEBVIEW_GUEST, (event, payload: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const webContentsId = readNumber(record.webContentsId)
    if (!tabId || webContentsId === null) return false
    return service.registerWebviewGuest(tabId, webContentsId, win)
  })

  ipcMain.handle(IPC.BROWSER_PANEL_NAVIGATE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const url = readString(record.url)
    if (!tabId || !url) return false
    service.navigate(tabId, url, readViewMode(record.viewMode))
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
    const host = readHost(record.host)
    const visible = record.visible === true
    service.setBounds(tabId, rect, visible, host, win)
    // 网页视图在卡片窗真正可见后揭开窗口：让视图先合成一帧，避免露出空窗口再填页面。
    if (host === 'card' && visible) setTimeout(() => deps.revealBrowserCard(), 0)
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

  ipcMain.handle(IPC.BROWSER_PANEL_FAVICON, async (event, url: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return null
    return fetchBrowserFaviconDataUrl(readString(url))
  })

  ipcMain.handle(IPC.BROWSER_PANEL_DOWNLOADS_LIST, (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return []
    return service.listDownloads()
  })

  ipcMain.handle(IPC.BROWSER_PANEL_DOWNLOAD_REVEAL, async (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const id = readString((payload as Record<string, unknown> | null)?.id)
    if (!id) return false
    const target = service.getDownloadRevealTarget(id)
    if (!target) return false
    // 文件已落盘：在文件管理器中定位；进行中/已取消（文件不存在）：直接打开所在目录。
    if (target.exists) {
      shell.showItemInFolder(target.path)
      return true
    }
    const error = await shell.openPath(dirname(target.path))
    return !error
  })

  ipcMain.handle(IPC.BROWSER_PANEL_DOWNLOAD_PAUSE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const id = readString((payload as Record<string, unknown> | null)?.id)
    return id ? service.pauseDownload(id) : false
  })

  ipcMain.handle(IPC.BROWSER_PANEL_DOWNLOAD_RESUME, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const id = readString((payload as Record<string, unknown> | null)?.id)
    return id ? service.resumeDownload(id) : false
  })

  ipcMain.handle(IPC.BROWSER_PANEL_DOWNLOAD_CANCEL, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const id = readString((payload as Record<string, unknown> | null)?.id)
    return id ? service.cancelDownload(id) : false
  })

  // ── 网页标注：渲染层发起进入/退出/定位，页面脚本来回传采集结果 ──
  const readAnnotationLabels = (value: unknown): BrowserPanelAnnotationLabels => {
    const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    const read = (key: keyof BrowserPanelAnnotationLabels, fallback: string) => readString(record[key]).slice(0, 160) || fallback
    return {
      hint: read('hint', 'Hover to outline an element · Click to annotate · Esc to exit'),
      noteTitle: read('noteTitle', 'Annotation'),
      notePlaceholder: read('notePlaceholder', 'What should the agent know about this element?'),
      saveLabel: read('saveLabel', 'Save'),
      cancelLabel: read('cancelLabel', 'Cancel'),
    }
  }

  ipcMain.handle(IPC.BROWSER_PANEL_ANNOTATION_START, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    if (!tabId) return false
    return service.startAnnotation(tabId, readAnnotationLabels(record.labels))
  })

  ipcMain.handle(IPC.BROWSER_PANEL_ANNOTATION_STOP, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const tabId = readString((payload as Record<string, unknown> | null)?.tabId)
    if (!tabId) return false
    return service.stopAnnotation(tabId, 'user')
  })

  ipcMain.handle(IPC.BROWSER_PANEL_ANNOTATION_FOCUS, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const annotationId = readString(record.annotationId)
    const selector = readString(record.selector).slice(0, 300)
    const tag = readString(record.tag).slice(0, 40)
    const text = readString(record.text).slice(0, 240)
    const rect = readPanelRect(record.rect) ?? { x: 0, y: 0, width: 0, height: 0 }
    if (!tabId || (!annotationId && !selector)) return false
    return service.focusAnnotation(tabId, { annotationId, selector, tag, text, rect })
  })

  ipcMain.handle(IPC.BROWSER_PANEL_ANNOTATION_REMOVE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const annotationId = readString(record.annotationId)
    if (!tabId || !annotationId) return false
    return service.removeAnnotation(tabId, annotationId)
  })

  // 访客页面（标注浮层）→ 主进程：只认受管视图，载荷在 service 里做长度/类型校验。
  ipcMain.on(IPC.BROWSER_PANEL_ANNOTATION_SUBMIT, (event, payload: unknown) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId) return
    service.submitAnnotation(tabId, payload)
  })

  // 访客页面（标注浮层）→ 主进程：改已有标注的备注（编号气泡里直接编辑）。
  ipcMain.on(IPC.BROWSER_PANEL_ANNOTATION_UPDATE, (event, payload: unknown) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId) return
    service.updateAnnotationNote(tabId, payload)
  })

  ipcMain.on(IPC.BROWSER_PANEL_ANNOTATION_CANCEL, (event) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId) return
    void service.stopAnnotation(tabId, 'user')
  })

  // 访客页面（页内右键卡片）→ 主进程：只认受管视图与复制/粘贴两种动作，页面拿不到通用 IPC。
  ipcMain.on(IPC.BROWSER_PANEL_CONTEXT_MENU_ACTION, (event, payload: unknown) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId) return
    const kind = (payload as Record<string, unknown> | null)?.kind
    if (kind !== 'copy' && kind !== 'paste') return
    service.runPageContextMenuAction(tabId, kind)
  })

  // 卡片窗打开：提示卡 / 「聚焦」入口用。带 tabId + chromeHeight 时按标签运行视口 1:1 定窗口大小。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_OPEN, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const tabId = readString(record.tabId)
    const chromeHeight = readNumber(record.chromeHeight)
    const viewport = tabId ? service.getRecord(tabId)?.viewport : undefined
    const sized = viewport && chromeHeight !== null && chromeHeight > 0 ? { width: viewport.width, height: viewport.height + chromeHeight } : {}
    deps.openBrowserCard({
      ...(record.pinned === true || record.pinned === false ? { pinned: record.pinned } : {}),
      ...sized,
    })
    return true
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
    if (!BrowserWindow.fromWebContents(event.sender)) return { open: false, pinned: true }
    const view = deps.getBrowserCardViewState()
    return { open: deps.isBrowserCardOpen(), pinned: deps.isBrowserCardPinned(), fullscreen: view.fullscreen, immersive: view.immersive }
  })

  // 卡片窗「只看网页」档上报：主进程只在会话内记住，收起后下次唤起按记忆恢复。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_SET_IMMERSIVE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    deps.setBrowserCardImmersive((payload as Record<string, unknown> | null)?.immersive === true)
    return true
  })

  // 卡片窗头部最大化/还原：全屏下不能真调 maximize()（Windows 会直接退出全屏），
  // 由控制器只翻逻辑状态，退出全屏时再落地。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_TOGGLE_MAXIMIZE, (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    return deps.toggleBrowserCardMaximize()
  })

  ipcMain.handle(IPC.BROWSER_PANEL_CARD_IS_MAXIMIZED, (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    return deps.isBrowserCardMaximized()
  })

  // 卡片窗置顶档切换：头部图钉与全局快捷键共用同一个入口，主进程改完广播回所有渲染窗口。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_SET_PINNED, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    deps.setBrowserCardPinned((payload as Record<string, unknown> | null)?.pinned === true)
    return true
  })

  // 置顶档的持久化回灌：renderer 拥有 localStorage，主进程只接收并记住（窗口创建前就能拿到）。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_SET_STORED_PINNED, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    deps.setBrowserCardStoredPinned((payload as Record<string, unknown> | null)?.pinned === true)
    return true
  })

  // 卡片窗矩形的持久化回灌：renderer 拥有 localStorage，主进程只接收并记住。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_SET_STORED_BOUNDS, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    deps.setBrowserCardStoredBounds(readPanelRect(payload))
    return true
  })

  // 卡片窗显示状态的持久化回灌（最大化 / 全屏查看 / 只看网页）：同样由 renderer 落盘。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_SET_STORED_DISPLAY_STATE, (event, payload: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    deps.setBrowserCardStoredDisplayState({
      maximized: record.maximized === true,
      fullscreen: record.fullscreen === true,
      immersive: record.fullscreen === true && record.immersive === true,
    })
    return true
  })

  // 卡片窗复位：头部按钮、全局快捷键与右键下滑手势共用同一个入口。
  ipcMain.handle(IPC.BROWSER_PANEL_CARD_RESET_POSITION, (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return false
    deps.resetBrowserCardPosition()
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

  // 访客页 Ctrl/Cmd+0 复位缩放：只接受受管视图，由主进程改该站点缩放并落盘。
  ipcMain.on(IPC.BROWSER_PANEL_GUEST_ZOOM, (event, message: BrowserPanelGuestZoomMessage) => {
    const tabId = service.findTabIdByWebContents(event.sender.id)
    if (!tabId || !message || typeof message !== 'object') return
    if (message.direction !== 'in' && message.direction !== 'out' && message.direction !== 'reset') return
    service.applyZoomStep(tabId, message.direction)
  })

  // HTML 预览 webview 与主进程共用同一份按站点缩放：无 direction 时只读，带 direction 时步进并落盘。
  ipcMain.handle(IPC.BROWSER_PANEL_ZOOM, (_event, url: unknown, direction?: BrowserZoomDirection) => {
    if (typeof url !== 'string' || !url) return BROWSER_ZOOM_DEFAULT
    if (direction === undefined) return service.zoomFactorForUrl(url)
    if (direction !== 'in' && direction !== 'out' && direction !== 'reset') return BROWSER_ZOOM_DEFAULT
    return service.stepZoomForUrl(url, direction)
  })
}
