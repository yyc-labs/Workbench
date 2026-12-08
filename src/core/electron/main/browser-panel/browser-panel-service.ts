import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, nativeTheme, session, WebContentsView } from 'electron'
import type { BrowserPanelViewport } from '../../../shared/browserPanel/geometry'
import { type BrowserPanelGuestDragState, stepBrowserPanelGuestDrag } from '../../../shared/browserPanel/guestDrag'
import type { BrowserPanelGuestRect, BrowserPanelHost, BrowserPanelTabMetaInput, BrowserPanelTabRecord, BrowserPanelViewState } from '../../../shared/browserPanel/types'
import { APP_BROWSER_PARTITION } from '../../../shared/types'
import { IPC } from '../ipc'
import { clampRectToContent, isUsableRect, toViewBounds } from './geometry'

/**
 * 内置浏览器视图服务：全应用唯一的主人。
 *
 * - 每个标签一个 WebContentsView，统一挂在 `persist:app-browser` 会话里（登录态延续）；
 * - 面板 / Agent 右 rail 只负责出版矩形与可见性，不能自己建页；
 * - Agent 的工具经本服务建/销标签，再通过 CDP 桥映射到 Playwright Page。
 *
 * 坐标：renderer 出版 CSS px，这里按宿主页面 zoomFactor 换算 DIP 后 setBounds。
 */

export interface BrowserPanelServiceOptions {
  getMainWindow: () => BrowserWindow | null
  /** 状态/标签事件扇出到所有渲染窗口（主窗口 + 独立 Agents 窗口）。 */
  emitToRenderers: (channel: string, payload: unknown) => void
}

interface ManagedTab {
  record: BrowserPanelTabRecord
  view: WebContentsView | null
  hostWindow: BrowserWindow | null
  host: BrowserPanelHost | null
  visible: boolean
  status: 'loading' | 'ready' | 'error' | 'crashed'
  error?: string
  lastActiveAt: number
}

const VIEW_BORDER_RADIUS = 12
const MAX_AGENT_TABS_PER_SCOPE = 20

let agentTabSeq = 0

/** 面板地址栏只放行 http(s)/内置预览协议；Agent 额外允许项目内 file 页面。 */
export function isNavigablePanelUrl(url: string, owner: 'user' | 'agent' = 'user'): boolean {
  const value = url.trim()
  if (!value) return false
  if (value === 'about:blank') return true
  if (/^(https?|yyc-workbench):\/\//i.test(value)) return true
  return owner === 'agent' && /^file:\/\//i.test(value)
}

/**
 * 宿主（面板 UI / 最近访问 / 已恢复标签）发起的导航：额外放行本地 file 页面。
 * 访客页面自身发起的跳转仍走 isNavigablePanelUrl，避免网页把面板导到本地文件。
 *
 * 信任边界：这里不校验 file 路径是否在项目内，等同于信任 renderer 传来的地址；
 * 新增宿主入口前应先在主进程复用 isPathInsideProject（browser-agent/file-path）校验。
 */
export function isHostNavigablePanelUrl(url: string): boolean {
  const value = url.trim()
  if (!value) return false
  if (value === 'about:blank') return true
  return /^(https?|yyc-workbench|file):\/\//i.test(value)
}

function isFileUrl(url: string): boolean {
  return /^file:\/\//i.test(url.trim())
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function normalizePanelTabMeta(meta: BrowserPanelTabMetaInput | undefined): Required<Pick<BrowserPanelTabRecord, 'owner'>> & Pick<BrowserPanelTabRecord, 'projectId' | 'scopeId' | 'threadId'> {
  return {
    owner: meta?.owner === 'agent' ? 'agent' : 'user',
    ...(typeof meta?.projectId === 'string' && meta.projectId ? { projectId: meta.projectId } : {}),
    ...(typeof meta?.scopeId === 'string' && meta.scopeId ? { scopeId: meta.scopeId } : {}),
    ...(typeof meta?.threadId === 'string' && meta.threadId ? { threadId: meta.threadId } : {}),
  }
}

/** 访客页 Ctrl/Cmd+右键拖动会话：主进程直接跟手移动原生视图，不再经 renderer 往返。 */
interface GuestDragSession {
  drag: BrowserPanelGuestDragState
  viewport: BrowserPanelViewport
  host: BrowserPanelHost
  win: BrowserWindow
}

export function createBrowserPanelService(options: BrowserPanelServiceOptions) {
  const tabs = new Map<string, ManagedTab>()
  const lastBoundsLogAt = new Map<string, number>()
  const guestDrags = new Map<string, GuestDragSession>()
  let disposed = false
  let sessionConfigured = false

  const background = (): string => (nativeTheme.shouldUseDarkColors ? '#09090b' : '#ffffff')

  function configureSession(): void {
    if (sessionConfigured) return
    sessionConfigured = true
    nativeTheme.on('updated', onThemeUpdated)
    try {
      const target = session.fromPartition(APP_BROWSER_PARTITION)
      // 面板 / Agent 浏览的都是不可信站点：下载与敏感权限一律拒绝，保持现状。
      target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      target.on('will-download', (event) => event.preventDefault())
    } catch {
      // 极端环境下 partition 不可用：不阻断面板自身浏览。
    }
  }

  function emit(channel: string, payload: unknown): void {
    if (disposed) return
    try {
      options.emitToRenderers(channel, payload)
    } catch {
      // 渲染窗口可能已销毁：状态广播失败不影响浏览器本身。
    }
  }

  function navState(wc: Electron.WebContents): { canGoBack: boolean; canGoForward: boolean; url: string } {
    try {
      const history = wc.navigationHistory
      return { canGoBack: history.canGoBack(), canGoForward: history.canGoForward(), url: wc.getURL() }
    } catch {
      return { canGoBack: false, canGoForward: false, url: '' }
    }
  }

  function emitState(tab: ManagedTab, patch: Partial<BrowserPanelViewState> = {}): void {
    const record = tab.record
    const base: BrowserPanelViewState = { tabId: record.id, status: tab.status }
    if (record.url) base.url = record.url
    if (record.title) base.title = record.title
    const view = tab.view
    if (view && !view.webContents.isDestroyed()) Object.assign(base, navState(view.webContents))
    emit(IPC.BROWSER_PANEL_STATE, { ...base, ...patch } satisfies BrowserPanelViewState)
  }

  function setTabVisible(tab: ManagedTab, visible: boolean): void {
    tab.visible = visible
    const view = tab.view
    if (!view || view.webContents.isDestroyed()) return
    view.setVisible(visible)
    if (!visible) return
    // 同一窗口同一时刻只显示一个受管视图（面板 / rail 的 active-host 仲裁落到这里）。
    const win = tab.hostWindow
    if (!win) return
    for (const other of tabs.values()) {
      if (other === tab || !other.visible || other.hostWindow !== win) continue
      other.visible = false
      if (other.view && !other.view.webContents.isDestroyed()) other.view.setVisible(false)
    }
  }

  function hideForStatus(tab: ManagedTab): void {
    const view = tab.view
    if (!view || view.webContents.isDestroyed()) return
    tab.visible = false
    view.setVisible(false)
  }

  function detachView(tab: ManagedTab): void {
    const view = tab.view
    if (!view) return
    tab.view = null
    tab.visible = false
    const win = tab.hostWindow
    tab.hostWindow = null
    try {
      if (win && !win.isDestroyed()) win.contentView.removeChildView(view)
    } catch {
      // 窗口已销毁时 contentView 不可用。
    }
    try {
      if (!view.webContents.isDestroyed()) view.webContents.close()
    } catch {
      // 已关闭。
    }
  }

  function attachView(tab: ManagedTab, win: BrowserWindow): WebContentsView {
    // session 只能在 app ready 后访问：服务在启动早期装配，这里首次建视图时再配置分区。
    configureSession()
    // 访客预加载与 HTML 预览共用同一个单文件入口（sandbox 预加载不能加载拆分 chunk）。
    const preload = join(__dirname, '../preload/guestRelay.js')
    console.debug('[browser-panel] attach view', { tabId: tab.record.id, preload, preloadExists: existsSync(preload) })
    const view = new WebContentsView({
      webPreferences: {
        partition: APP_BROWSER_PARTITION,
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        additionalArguments: [`--wb-browser-tab-id=${tab.record.id}`],
      },
    })
    try {
      view.setBackgroundColor(background())
    } catch {
      // 旧内核可能不支持：首帧白闪只影响观感。
    }
    const withRadius = view as unknown as { setBorderRadius?: (radius: number) => void }
    try {
      withRadius.setBorderRadius?.(VIEW_BORDER_RADIUS)
    } catch {
      // Windows 上多数版本不支持圆角：接受方角。
    }
    win.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    view.setVisible(false)
    tab.view = view
    tab.hostWindow = win
    hookWebContents(tab, view.webContents)
    return view
  }

  function createView(tab: ManagedTab): WebContentsView | null {
    const win = options.getMainWindow()
    if (!win || win.isDestroyed()) return null
    return attachView(tab, win)
  }

  function ensureViewOnHostWindow(tab: ManagedTab, win: BrowserWindow): WebContentsView {
    if (!tab.view || tab.view.webContents.isDestroyed()) return attachView(tab, win)
    if (tab.hostWindow === win) return tab.view
    // 宿主换窗口只搬家，不重建 webContents：页面状态、登录态与 Playwright Page 都要保住。
    if (tab.hostWindow && !tab.hostWindow.isDestroyed()) {
      try {
        tab.hostWindow.contentView.removeChildView(tab.view)
      } catch {
        // 旧窗口已不可用。
      }
    }
    win.contentView.addChildView(tab.view)
    tab.hostWindow = win
    return tab.view
  }

  function hookWebContents(tab: ManagedTab, wc: Electron.WebContents): void {
    const id = tab.record.id

    wc.on('preload-error', (_event, preloadPath, error) => {
      console.warn('[browser-panel] guest preload failed', { tabId: id, preloadPath, error: error instanceof Error ? error.message : String(error) })
    })
    wc.on('dom-ready', () => {
      void wc
        .executeJavaScript('typeof globalThis.__wbBrowserTabId')
        .then((markerType) => console.debug('[browser-panel] guest marker', { tabId: id, markerType }))
        .catch(() => undefined)
    })

    wc.setWindowOpenHandler(({ url }) => {
      // 面板内开新标签（更像浏览器）；非 http(s)/内置协议直接拒绝。
      // 本地文件页里的 file 链接属于同协议跳转，允许；网页想开本地文件仍被拒。
      if (isNavigablePanelUrl(url, tab.record.owner) || (isFileUrl(url) && isFileUrl(wc.getURL()))) createDerivedTab(tab, url)
      return { action: 'deny' }
    })

    wc.on('did-start-loading', () => {
      if (tab.status === 'error' || tab.status === 'crashed') return
      tab.status = 'loading'
      emitState(tab)
    })

    wc.on('did-stop-loading', () => {
      if (tab.status === 'error' || tab.status === 'crashed') return
      tab.status = 'ready'
      if (!tab.record.url) tab.record.url = wc.getURL()
      emitState(tab)
    })

    wc.on('did-navigate', (_event, url) => {
      tab.record.url = url
      tab.record.documentEpoch += 1
      tab.status = 'ready'
      tab.error = undefined
      emitState(tab)
    })

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      tab.record.url = url
      emitState(tab, { inPage: true })
    })

    wc.on('page-title-updated', (_event, title) => {
      tab.record.title = title.trim().slice(0, 240)
      emitState(tab)
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
      // -3 = ERR_ABORTED（刷新/被打断的正常取消）。
      if (!isMainFrame || errorCode === -3) return
      tab.status = 'error'
      tab.error = errorDescription || String(errorCode)
      hideForStatus(tab)
      emitState(tab, { error: tab.error })
    })

    wc.on('render-process-gone', () => {
      tab.status = 'crashed'
      hideForStatus(tab)
      emitState(tab)
    })

    wc.on('destroyed', () => {
      if (tab.view && tab.view.webContents === wc) {
        tab.view = null
        tab.hostWindow = null
        tab.visible = false
      }
    })

    wc.on('will-navigate', (event, url) => {
      if (isNavigablePanelUrl(url, tab.record.owner)) return
      // 用户从最近访问打开的本地文件页：允许 file → file 的站内跳转。
      if (isFileUrl(url) && isFileUrl(wc.getURL())) return
      event.preventDefault()
    })

    void id
  }

  function createTab(record: BrowserPanelTabRecord): ManagedTab {
    const tab: ManagedTab = {
      record,
      view: null,
      hostWindow: null,
      host: null,
      visible: false,
      status: 'loading',
      lastActiveAt: Date.now(),
    }
    tabs.set(record.id, tab)
    return tab
  }

  function navigateTab(tab: ManagedTab, url: string): void {
    if (!isHostNavigablePanelUrl(url)) return
    tab.record.url = url
    tab.status = 'loading'
    tab.error = undefined
    tab.lastActiveAt = Date.now()
    const view = tab.view && !tab.view.webContents.isDestroyed() ? tab.view : createView(tab)
    if (!view) return
    if (tab.visible || tab.host) view.setVisible(tab.visible)
    void view.webContents.loadURL(url).catch(() => undefined)
    emitState(tab)
  }

  function ensureTab(input: { tabId: string; url?: string; meta?: BrowserPanelTabMetaInput }): BrowserPanelTabRecord {
    const existing = tabs.get(input.tabId)
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    if (existing) {
      if (input.meta) {
        const meta = normalizePanelTabMeta(input.meta)
        existing.record.owner = meta.owner
        if (meta.projectId) existing.record.projectId = meta.projectId
        if (meta.scopeId) existing.record.scopeId = meta.scopeId
        if (meta.threadId) existing.record.threadId = meta.threadId
      }
      if (url && isHostNavigablePanelUrl(url) && url !== existing.record.url) navigateTab(existing, url)
      else if (!existing.view && existing.record.url) createView(existing)
      return existing.record
    }
    const meta = normalizePanelTabMeta(input.meta)
    const record: BrowserPanelTabRecord = {
      id: input.tabId,
      url: isHostNavigablePanelUrl(url) ? url : '',
      title: '',
      owner: meta.owner,
      ...(meta.projectId ? { projectId: meta.projectId } : {}),
      ...(meta.scopeId ? { scopeId: meta.scopeId } : {}),
      ...(meta.threadId ? { threadId: meta.threadId } : {}),
      documentEpoch: 0,
    }
    const tab = createTab(record)
    if (record.url) navigateTab(tab, record.url)
    return record
  }

  function createAgentTab(input: { url?: string; projectId: string; scopeId: string; threadId?: string }): BrowserPanelTabRecord {
    agentTabSeq += 1
    const tabId = `agent-tab-${Date.now().toString(36)}-${agentTabSeq.toString(36)}`
    const record: BrowserPanelTabRecord = {
      id: tabId,
      url: '',
      title: '',
      owner: 'agent',
      projectId: input.projectId,
      scopeId: input.scopeId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      documentEpoch: 0,
    }
    const tab = createTab(record)
    // 先建视图（about:blank 也有 page target），Agent 随后经 CDP 接管并导航。
    const view = createView(tab)
    if (view) {
      void view.webContents.loadURL(input.url && isNavigablePanelUrl(input.url, 'agent') ? input.url : 'about:blank').catch(() => undefined)
      if (input.url) record.url = input.url
    }
    emit(IPC.BROWSER_PANEL_TAB_ADDED, { tab: record })
    return record
  }

  function createDerivedTab(opener: ManagedTab, url: string): BrowserPanelTabRecord {
    const scopeTabs = [...tabs.values()].filter((entry) => entry.record.owner === opener.record.owner && entry.record.scopeId === opener.record.scopeId)
    if (opener.record.owner === 'agent' && scopeTabs.length >= MAX_AGENT_TABS_PER_SCOPE) return opener.record
    agentTabSeq += 1
    const owner = opener.record.owner
    const record: BrowserPanelTabRecord = {
      id: `${owner === 'agent' ? 'agent-tab' : 'user-tab'}-${Date.now().toString(36)}-${agentTabSeq.toString(36)}`,
      url: '',
      title: '',
      owner,
      ...(opener.record.projectId ? { projectId: opener.record.projectId } : {}),
      ...(opener.record.scopeId ? { scopeId: opener.record.scopeId } : {}),
      ...(opener.record.threadId ? { threadId: opener.record.threadId } : {}),
      documentEpoch: 0,
    }
    const tab = createTab(record)
    const view = createView(tab)
    if (view) {
      record.url = url
      void view.webContents.loadURL(url).catch(() => undefined)
    }
    emit(IPC.BROWSER_PANEL_TAB_ADDED, { tab: record })
    return record
  }

  function closeTab(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    tabs.delete(tabId)
    guestDrags.delete(tabId)
    detachView(tab)
    emit(IPC.BROWSER_PANEL_TAB_REMOVED, { tabId })
  }

  function navigate(tabId: string, url: string): void {
    const tab = tabs.get(tabId)
    if (!tab) {
      ensureTab({ tabId, url })
      return
    }
    navigateTab(tab, url)
  }

  function reload(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    tab.status = 'loading'
    tab.error = undefined
    // 崩溃后的 webContents 不能 reload：重建视图再按原地址加载。
    if (!tab.view || tab.view.webContents.isDestroyed()) {
      if (tab.view) detachView(tab)
      const fresh = createView(tab)
      if (!fresh) return
      if (tab.record.url) void fresh.webContents.loadURL(tab.record.url).catch(() => undefined)
      emitState(tab)
      return
    }
    const view = tab.view
    if (tab.visible || tab.host) view.setVisible(tab.visible)
    view.webContents.reload()
  }

  function goBack(tabId: string): void {
    const wc = tabs.get(tabId)?.view?.webContents
    if (!wc || wc.isDestroyed()) return
    try {
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    } catch {
      // 无历史。
    }
  }

  function goForward(tabId: string): void {
    const wc = tabs.get(tabId)?.view?.webContents
    if (!wc || wc.isDestroyed()) return
    try {
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    } catch {
      // 无历史。
    }
  }

  function setActive(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    tab.lastActiveAt = Date.now()
    // 后台标签（面板收起 / rail 未显示）不抢键盘焦点；可见时才把焦点交给视图。
    const wc = tab.visible ? tab.view?.webContents : null
    if (wc && !wc.isDestroyed()) wc.focus()
  }

  function setBounds(tabId: string, rect: BrowserPanelGuestRect, visible: boolean, host: BrowserPanelHost, win: BrowserWindow | null): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    const targetWindow = win && !win.isDestroyed() ? win : options.getMainWindow()
    if (!targetWindow || targetWindow.isDestroyed()) return
    // 旧宿主的迟到的隐藏消息不能盖掉新宿主的接管（面板/rail 交替时会乱序）。
    if (!visible && tab.host && tab.host !== host) return
    tab.host = host
    const view = ensureViewOnHostWindow(tab, targetWindow)
    if (tab.status === 'error' || tab.status === 'crashed') {
      hideForStatus(tab)
      return
    }
    if (!visible || !isUsableRect(rect)) {
      setTabVisible(tab, false)
      return
    }
    const zoom = (() => {
      try {
        return targetWindow.webContents.getZoomFactor()
      } catch {
        return 1
      }
    })()
    const [contentWidth, contentHeight] = (() => {
      try {
        const size = targetWindow.getContentSize()
        return size
      } catch {
        return [rect.x + rect.width, rect.y + rect.height] as [number, number]
      }
    })()
    const bounds = clampRectToContent(toViewBounds(rect, zoom), contentWidth, contentHeight)
    const logNow = Date.now() - (lastBoundsLogAt.get(tabId) ?? 0) > 400
    if (logNow) {
      lastBoundsLogAt.set(tabId, Date.now())
      console.debug('[browser-panel] set bounds', { tabId, host, incoming: rect, zoom, content: [contentWidth, contentHeight], bounds, windowId: targetWindow.id })
    }
    try {
      view.setBounds(bounds)
    } catch {
      return
    }
    if (logNow) console.debug('[browser-panel] view bounds', { tabId, actual: view.getBounds() })
    const wasVisible = tab.visible
    setTabVisible(tab, true)
    // 从隐藏切到可见时补一次状态：renderer 刷新后前进/后退按钮能立刻用。
    if (!wasVisible) emitState(tab)
  }

  function hideTab(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    setTabVisible(tab, false)
  }

  /**
   * 访客页拖动接管：renderer 越过起拖阀值后把状态快照交过来，后续每条鼠标消息
   * 由主进程直接算矩形并 setBounds。少掉「主进程广播 → renderer rAF → invoke 回主进程」
   * 这两跳，原生视图在拖动时的视觉延迟从 2–3 帧降到跟手。
   * 矩形算法共用 shared/browserPanel/guestDrag，与 renderer 侧逐像素一致。
   */
  function beginGuestDrag(tabId: string, drag: BrowserPanelGuestDragState, viewport: BrowserPanelViewport, host: BrowserPanelHost, win: BrowserWindow | null): void {
    const tab = tabs.get(tabId)
    if (!tab || !win || win.isDestroyed()) return
    guestDrags.set(tabId, { drag: { ...drag, ended: false }, viewport, host, win })
    // 快照已经跨过阀值：立刻把视图挪到当前矩形，别等下一条鼠标消息才跟上。
    if (drag.active) setBounds(tabId, drag.rect, true, host, win)
  }

  function endGuestDrag(tabId: string): void {
    guestDrags.delete(tabId)
  }

  function stepGuestDrag(tabId: string, message: unknown): void {
    const session = guestDrags.get(tabId)
    if (!session) return
    if (!tabs.has(tabId) || session.win.isDestroyed()) {
      guestDrags.delete(tabId)
      return
    }
    const step = stepBrowserPanelGuestDrag(session.drag, message, session.drag.rect, session.viewport, 'floating')
    if (!step.drag || step.drag.ended) guestDrags.delete(tabId)
    else session.drag = step.drag
    if (step.rect) setBounds(tabId, step.rect, true, session.host, session.win)
  }

  function handleWindowDestroyed(win: BrowserWindow): void {
    for (const tab of tabs.values()) {
      if (tab.hostWindow !== win) continue
      // 窗口没了，视图跟着销毁；记录保留，下次 ensure / 工具调用时按 URL 重建。
      detachView(tab)
      tab.host = null
    }
    for (const [tabId, session] of guestDrags) {
      if (session.win === win) guestDrags.delete(tabId)
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    nativeTheme.removeListener('updated', onThemeUpdated)
    guestDrags.clear()
    for (const tab of [...tabs.values()]) {
      detachView(tab)
    }
    tabs.clear()
  }

  function onThemeUpdated(): void {
    for (const tab of tabs.values()) {
      const view = tab.view
      if (!view || view.webContents.isDestroyed()) continue
      try {
        view.setBackgroundColor(background())
      } catch {
        // 忽略。
      }
    }
  }

  function listTabs(filter: { owner?: 'user' | 'agent'; scopeId?: string; projectId?: string } = {}): BrowserPanelTabRecord[] {
    return [...tabs.values()]
      .map((tab) => tab.record)
      .filter((record) => (filter.owner ? record.owner === filter.owner : true))
      .filter((record) => (filter.scopeId ? record.scopeId === filter.scopeId : true))
      .filter((record) => (filter.projectId ? record.projectId === filter.projectId : true))
  }

  function getRecord(tabId: string): BrowserPanelTabRecord | null {
    return tabs.get(tabId)?.record ?? null
  }

  function getWebContents(tabId: string): Electron.WebContents | null {
    const view = tabs.get(tabId)?.view
    if (!view || view.webContents.isDestroyed()) return null
    return view.webContents
  }

  function isTabVisible(tabId: string): boolean {
    return tabs.get(tabId)?.visible === true
  }

  function findTabIdByWebContents(webContentsId: number): string | null {
    for (const tab of tabs.values()) {
      const view = tab.view
      if (view && !view.webContents.isDestroyed() && view.webContents.id === webContentsId) return tab.record.id
    }
    return null
  }

  function isManagedWebContents(webContentsId: number): boolean {
    return findTabIdByWebContents(webContentsId) !== null
  }

  /** 把某个标签作为 Agent 的默认活动页（工具没带 tabId 时用）。 */
  function latestAgentTab(scopeId: string): BrowserPanelTabRecord | null {
    let latest: ManagedTab | null = null
    for (const tab of tabs.values()) {
      if (tab.record.owner !== 'agent' || tab.record.scopeId !== scopeId) continue
      if (!latest || tab.lastActiveAt > latest.lastActiveAt) latest = tab
    }
    return latest?.record ?? null
  }

  function touch(tabId: string): void {
    const tab = tabs.get(tabId)
    if (tab) tab.lastActiveAt = Date.now()
  }

  return {
    ensureTab,
    createAgentTab,
    closeTab,
    navigate,
    reload,
    goBack,
    goForward,
    setActive,
    setBounds,
    beginGuestDrag,
    endGuestDrag,
    stepGuestDrag,
    hideTab,
    handleWindowDestroyed,
    listTabs,
    getRecord,
    getWebContents,
    isTabVisible,
    findTabIdByWebContents,
    isManagedWebContents,
    latestAgentTab,
    touch,
    dispose,
  }
}

export type BrowserPanelService = ReturnType<typeof createBrowserPanelService>

/** IPC 载荷宽松校验：renderer 可能传坏数据，不能把异常带进 service。 */
export function readPanelRect(value: unknown): BrowserPanelGuestRect | null {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null
  return { x, y, width, height }
}
