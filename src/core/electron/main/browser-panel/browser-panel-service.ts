import { existsSync, promises as fs, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve as resolvePath, sep } from 'node:path'
import { app, type BrowserWindow, nativeTheme, session, WebContentsView, webContents } from 'electron'
import { BROWSER_DOWNLOAD_MAX_BYTES, BROWSER_DOWNLOAD_MAX_CONCURRENT, BROWSER_DOWNLOAD_RUN_BUDGET_BYTES, BROWSER_DOWNLOAD_THREAD_BUDGET_BYTES, type BrowserRuntimeViewport, DEFAULT_BROWSER_RUNTIME_VIEWPORT, normalizeBrowserRuntimeViewport } from '../../../shared/browserAgent/types'
import type { BrowserPanelViewport } from '../../../shared/browserPanel/geometry'
import { type BrowserPanelGuestDragState, stepBrowserPanelGuestDrag } from '../../../shared/browserPanel/guestDrag'
import type {
  BrowserPanelAgentActivityEvent,
  BrowserPanelDownloadEvent,
  BrowserPanelDownloadReason,
  BrowserPanelDownloadState,
  BrowserPanelGuestRect,
  BrowserPanelHost,
  BrowserPanelTabEvent,
  BrowserPanelTabMetaInput,
  BrowserPanelTabRecord,
  BrowserPanelViewMode,
  BrowserPanelViewState,
  BrowserPanelWebviewCommandEvent,
  BrowserZoomDirection,
} from '../../../shared/browserPanel/types'
import { browserPanelViewPartition, normalizeBrowserPanelViewMode, resolveBrowserPanelViewMode } from '../../../shared/browserPanel/viewMode'
import { BROWSER_ZOOM_DEFAULT, browserZoomKey, clampBrowserZoom, stepBrowserZoom } from '../../../shared/browserPanel/zoom'
import { APP_BROWSER_CLEAN_PARTITION, APP_BROWSER_PARTITION } from '../../../shared/types'
import type { BrowserRuntimeHost } from '../browser-runtime/host'
import { presentationFitScale } from '../browser-runtime/viewport'
import { IPC } from '../ipc'
import { createBrowserAnnotationController } from './annotation-controller'
import { installBrowserUserAgentPolicy } from './browser-user-agent'
import { buildBrowserPageContextMenuDismissScript, buildBrowserPageContextMenuShowScript } from './context-menu-script'
import { clampRectToContent, isUsableRect, toViewBounds } from './geometry'
import { GUEST_APP_REGION_NEUTRALIZE_CSS } from './guest-app-region'
import { buildBrowserScaleCapsuleScript, resolveBrowserScaleCapsulePalette } from './scale-capsule-script'
import { enqueueManagedWebviewMount } from './webview-guest-policy'

/**
 * 内置浏览器视图服务：全应用唯一的主人。
 *
 * - 每个标签一个 WebContentsView，统一挂在 `persist:app-browser` 会话里（登录态延续）；
 * - Agent 标签的“家”是独立 Browser Runtime Host（屏幕外固定视口），面板展示时把同一份视图搬进来；
 * - 用户标签仍住在主窗口；面板 / rail 只负责出版矩形与可见性，不能自己建页；
 * - Agent 的工具经本服务建/销标签，再通过 CDP 桥映射到 Playwright Page。
 *
 * 坐标：renderer 出版 CSS px，这里按宿主页面 zoomFactor 换算 DIP 后 setBounds。
 */

export interface DownloadApprovalInput {
  record: BrowserPanelTabRecord
  filename: string
  url: string
  origin: string
  bytes?: number
  targetPath: string
  remainingBytes: number
}

export interface BrowserPanelServiceOptions {
  getMainWindow: () => BrowserWindow | null
  /** 状态/标签事件扇出到所有渲染窗口（主窗口 + 独立 Agents 窗口）。 */
  emitToRenderers: (channel: string, payload: unknown) => void
  /** Agent 运行宿主；缺省时 Agent 视图退回主窗口（降级路径，健康检查会暴露视口问题）。 */
  runtimeHost?: BrowserRuntimeHost
  /** 全局运行视口（设置页）：新标签的默认值；标签可被 Agent 工具单独覆盖。 */
  getRuntimeViewport?: () => BrowserRuntimeViewport
  /** 项目根目录：Agent 标签的 file:// 导航只允许停在项目内。 */
  getProjectPath?: (projectId: string | undefined) => string | null
  /** Agent 标签下载落盘目录（线程 downloads）；返回 null 表示拒绝。 */
  getDownloadDir?: (record: BrowserPanelTabRecord) => string | null
  /** 用户标签下载落盘目录。 */
  getUserDownloadsDir?: () => string
  /** ask 档：逐条审批下载。auto / full 档不询问。 */
  isDownloadApprovalRequired?: () => boolean
  approveDownload?: (input: DownloadApprovalInput) => Promise<boolean>
  /** 页内右键卡片的文案（主进程文案表，按当前语言取）。 */
  getContextMenuLabels?: () => { copy: string; paste: string }
  /** 页内缩放胶囊的文案（主进程文案表，按当前语言取）。 */
  getScaleCapsuleLabels?: () => { zoom: string }
}

interface ManagedTab {
  record: BrowserPanelTabRecord
  /** 用户标签的视图引擎；Agent 标签恒为 webcontentsview。 */
  viewMode: BrowserPanelViewMode
  /** WebContentsView 模式下的原生视图；webview 模式恒为 null（DOM 归 renderer 持有）。 */
  view: WebContentsView | null
  /** webview 模式下的受管 guest 登记（由 did-attach-webview + renderer 上报双校验）。 */
  webviewGuest?: { webContentsId: number; hostWindow: BrowserWindow | null }
  hostWindow: BrowserWindow | null
  host: BrowserPanelHost | null
  /** 用户标签当前占据可见性的宿主（面板 / 卡片窗）：别的宿主的隐藏消息不能把视图藏掉。 */
  activeHost: BrowserPanelHost | null
  visible: boolean
  status: 'loading' | 'ready' | 'error' | 'crashed'
  error?: string
  lastActiveAt: number
  /** 最近一次面板出版：Agent 改视口后按同一矩形重新缩放展示。 */
  presentation?: { rect: BrowserPanelGuestRect; host: BrowserPanelHost; win: BrowserWindow }
  /** 已下发的设备模拟参数键（布局视口 + 缩放）；未建立调试会话时为空。 */
  emulationKey?: string
  /** 正在下发中的参数键：拖动窗口时避免每帧排队一条命令。 */
  pendingEmulationKey?: string
  /** 设备模拟不可用（调试会话被占用等）：退回「页面跟随面板尺寸」的旧行为。 */
  emulationUnavailable?: boolean
  /** 站点脚本销毁 webContents 后已自动重建过一次，避免无限循环。 */
  selfReloadRecovered?: boolean
  /** 页面自身短时间内反复导航同一 URL 的记录，用于熔断刷新循环。 */
  recentNavigations?: { url: string; at: number }[]
}

const VIEW_BORDER_RADIUS = 12
const MAX_AGENT_TABS_PER_SCOPE = 20
const DOWNLOAD_HISTORY_LIMIT = 30
const DOWNLOAD_PROGRESS_INTERVAL_MS = 100
const BROWSER_ZOOM_STORE_FILE = 'browser-zoom.json'
const BROWSER_ZOOM_PERSIST_DELAY_MS = 200
/** 站点自我导航循环熔断窗口与单 URL 允许次数（用户主动导航/刷新不计入）。 */
const NAV_LOOP_WINDOW_MS = 6000
const NAV_LOOP_MAX_BEFORE_BLOCK = 2

let agentTabSeq = 0
let downloadSeq = 0

/** WebContentsView 的 webContents 在宿主销毁后可能变成 undefined，不能只判 view 非空。 */
function isLiveView(view: WebContentsView | null | undefined): view is WebContentsView {
  return Boolean(view?.webContents && !view.webContents.isDestroyed())
}

/** 取标签当前的受管 WebContents（两种引擎共用同一套 hookWebContents 事件链）。 */
function getTabWebContents(tab: ManagedTab): Electron.WebContents | null {
  if (tab.viewMode === 'webview') {
    const guest = tab.webviewGuest
    if (!guest) return null
    try {
      const wc = webContents.fromId(guest.webContentsId)
      return wc && !wc.isDestroyed() ? wc : null
    } catch {
      return null
    }
  }
  return isLiveView(tab.view) ? tab.view.webContents : null
}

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

/** 下载来源放行：http(s) 直链，或由 http(s) 页面创建的 blob: 链接（页面 fetch 后生成 blob 再触发下载，如 ChatGPT 图片导出）。 */
export function isAllowedDownloadUrl(url: string): boolean {
  const value = url.trim()
  if (/^https?:\/\//i.test(value)) return true
  if (/^blob:/i.test(value)) return /^https?:\/\//i.test(value.slice('blob:'.length))
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeForCompare(value: string): string {
  const resolved = resolvePath(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function fileUrlToPath(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'file:') return null
    const decoded = decodeURIComponent(parsed.pathname)
    if (process.platform === 'win32' && parsed.hostname) return `\\\\${parsed.hostname}${decoded.replace(/\//g, '\\')}`
    if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) return decoded.slice(1)
    return decoded
  } catch {
    return null
  }
}

/**
 * 同步 containment 校验（will-frame-navigate 不能 await）：
 * 只比较规范化后的路径，不解析符号链接；符号链接逃逸仍由工具执行后的异步 guardPage 兜底。
 */
function isFileUrlInsideProject(url: string, projectPath: string | null): boolean {
  if (!projectPath) return false
  const filePath = fileUrlToPath(url)
  if (!filePath) return false
  const root = normalizeForCompare(projectPath)
  const candidate = normalizeForCompare(filePath)
  if (candidate === root) return true
  return candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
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

function sanitizeDownloadName(value: string): string {
  let cleaned = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    cleaned += code < 32 || '\\/:*?"<>|'.includes(char) ? '_' : char
  }
  return (
    cleaned
      .replace(/^[. ]+|[. ]+$/g, '')
      .trim()
      .slice(0, 180) || 'download'
  )
}

function uniqueDownloadPath(dir: string, filename: string): string {
  const base = `${Date.now()}-${filename}`
  let candidate = resolvePath(dir, base)
  let counter = 1
  while (existsSync(candidate) && counter < 100) {
    const dot = base.lastIndexOf('.')
    const name = dot > 0 ? base.slice(0, dot) : base
    const ext = dot > 0 ? base.slice(dot) : ''
    candidate = resolvePath(dir, `${name}-${counter}${ext}`)
    counter += 1
  }
  return candidate
}

function isInsideDir(dir: string, file: string): boolean {
  const root = normalizeForCompare(dir)
  const candidate = normalizeForCompare(file)
  return candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

export function createBrowserPanelService(options: BrowserPanelServiceOptions) {
  const tabs = new Map<string, ManagedTab>()
  /** did-attach-webview 关联出的受管 guest，等待 renderer 上报 webContentsId 做双校验登记。 */
  const pendingWebviewGuests = new Map<Electron.WebContents, { tabId: string; hostWindow: BrowserWindow }>()
  const lastBoundsLogAt = new Map<string, number>()
  const guestDrags = new Map<string, GuestDragSession>()
  const eventListeners = new Set<(event: BrowserPanelTabEvent) => void>()
  const activeDownloadsByTab = new Map<string, number>()
  const tabDownloadBytes = new Map<string, number>()
  const threadDownloadBytes = new Map<string, number>()
  const threadActiveBytes = new Map<string, number>()
  const downloadHistory: BrowserPanelDownloadEvent[] = []
  /** 进行中的 DownloadItem 句柄：暂停/继续/取消由主进程直接操作。 */
  const downloadItems = new Map<string, { item: Electron.DownloadItem; approved: boolean; paused: boolean }>()
  let disposed = false
  let sessionConfigured = false
  /** 按站点（origin）记的页面缩放；主进程权威，卡片窗/面板/Agent 标签共用一份。 */
  const zoomBySite = new Map<string, number>()
  let zoomStoreLoaded = false
  let zoomPersistTimer: ReturnType<typeof setTimeout> | null = null

  const background = (): string => (nativeTheme.shouldUseDarkColors ? '#09090b' : '#ffffff')

  function defaultViewport(): BrowserRuntimeViewport {
    return normalizeBrowserRuntimeViewport(options.getRuntimeViewport?.() ?? DEFAULT_BROWSER_RUNTIME_VIEWPORT)
  }

  /** 标签自己的运行视口；没有单独设定时跟随全局设置。 */
  function tabViewport(tab: ManagedTab): BrowserRuntimeViewport {
    const viewport = tab.record.viewport
    if (viewport && viewport.width > 0 && viewport.height > 0) return { width: viewport.width, height: viewport.height, deviceScaleFactor: 1 }
    return defaultViewport()
  }

  /**
   * 独立卡片窗展示：页面布局视口恒定为标签运行视口，窗口矩形只通过设备模拟 scale 等比缩放（不放大）。
   * 窗口按「视口 + 头部」打开时 scale=1（1:1）；用户手动缩小窗口才等比适配。
   * 调试会话不可用（被占用等）时只打一次警告：视图 bounds 仍是窗口矩形，页面退回跟随窗口尺寸。
   */
  function applyPresentationEmulation(tab: ManagedTab, scale: number): void {
    const view = tab.view
    if (!isLiveView(view) || tab.emulationUnavailable) return
    const viewport = tabViewport(tab)
    const key = `${viewport.width}x${viewport.height}@${scale.toFixed(4)}`
    if (tab.emulationKey === key || tab.pendingEmulationKey === key) return
    try {
      const debuggerSession = view.webContents.debugger
      if (!debuggerSession.isAttached()) debuggerSession.attach('1.3')
      tab.pendingEmulationKey = key
      void debuggerSession
        .sendCommand('Emulation.setDeviceMetricsOverride', {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: 1,
          mobile: false,
          scale,
          screenWidth: viewport.width,
          screenHeight: viewport.height,
        })
        .then(() => {
          if (tab.pendingEmulationKey !== key) return
          tab.pendingEmulationKey = undefined
          tab.emulationKey = key
        })
        .catch((error) => {
          tab.pendingEmulationKey = undefined
          tab.emulationUnavailable = true
          console.warn('[browser-panel] viewport emulation failed; the page will follow the panel size', { tabId: tab.record.id, error: error instanceof Error ? error.message : String(error) })
        })
    } catch (error) {
      tab.emulationUnavailable = true
      console.warn('[browser-panel] viewport emulation unavailable; the page will follow the panel size', { tabId: tab.record.id, error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** 视图回到宿主/隐藏、或换到不钉布局的宿主：撤掉设备模拟，页面按真实视图尺寸渲染。 */
  function clearPresentationEmulation(tab: ManagedTab): void {
    const hadEmulation = tab.emulationKey !== undefined || tab.pendingEmulationKey !== undefined
    tab.emulationKey = undefined
    tab.pendingEmulationKey = undefined
    if (!hadEmulation) return
    const view = tab.view
    if (!isLiveView(view)) return
    try {
      const debuggerSession = view.webContents.debugger
      if (debuggerSession.isAttached()) void debuggerSession.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => undefined)
    } catch {
      // 调试会话已释放：页面按真实视图尺寸渲染。
    }
  }

  function configureSession(): void {
    if (sessionConfigured) return
    sessionConfigured = true
    nativeTheme.on('updated', onThemeUpdated)
    try {
      for (const partition of [APP_BROWSER_PARTITION, APP_BROWSER_CLEAN_PARTITION]) {
        const target = session.fromPartition(partition)
        // 面板 / Agent 浏览的都是不可信站点：敏感权限一律拒绝。
        target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
        // 干净分区只给反自动化站点用：不叠加 UA 头改写，保持 §4 对照实验的通过条件。
        if (partition === APP_BROWSER_PARTITION) installBrowserUserAgentPolicy(target)
        target.on('will-download', (event, item, webContents) => handleWillDownload(event, item, webContents))
      }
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

  function emitTabEvent(event: BrowserPanelTabEvent): void {
    for (const listener of eventListeners) {
      try {
        listener(event)
      } catch {
        // 订阅者异常不影响面板。
      }
    }
  }

  /** 网页标注：页面脚本 → 主进程校验 → 渲染层 store；标注列表不落主进程。 */
  const annotation = createBrowserAnnotationController({
    getWebContents: (tabId) => {
      const tab = tabs.get(tabId)
      return tab ? getTabWebContents(tab) : null
    },
    getTabInfo: (tabId) => {
      const record = tabs.get(tabId)?.record
      if (!record) return null
      return { url: record.url, title: record.title }
    },
    emit,
  })

  function onTabEvent(listener: (event: BrowserPanelTabEvent) => void): () => void {
    eventListeners.add(listener)
    return () => eventListeners.delete(listener)
  }

  /**
   * 页内右键卡片：页面自己处理了右键（preventDefault）时 Electron 根本不会发 context-menu，
   * 所以这里只在页面没处理时才补一张复制/粘贴卡片，不覆盖页面自己的右键监听。
   * 卡片画在页面里（原生视图压着宿主 DOM），动作经预加载桥回传，由主进程操作剪贴板。
   */
  const contextMenuOpenTabs = new Set<string>()

  function dismissPageContextMenu(tabId: string): void {
    if (!contextMenuOpenTabs.delete(tabId)) return
    const wc = getWebContents(tabId)
    if (!wc) return
    void wc.executeJavaScript(buildBrowserPageContextMenuDismissScript(), true).catch(() => undefined)
  }

  function handlePageContextMenu(tab: ManagedTab, wc: Electron.WebContents, params: Electron.ContextMenuParams): void {
    const id = tab.record.id
    if (wc.isDestroyed()) return
    const canCopy = params.selectionText.trim().length > 0 && params.editFlags.canCopy !== false
    const canPaste = params.isEditable && params.editFlags.canPaste !== false
    // 既没选区又不在输入框里：没有可提供的能力，顺手收起可能还开着的卡片。
    if (!canCopy && !canPaste) {
      dismissPageContextMenu(id)
      return
    }
    const labels = options.getContextMenuLabels?.() ?? { copy: 'Copy', paste: 'Paste' }
    contextMenuOpenTabs.add(id)
    void wc.executeJavaScript(buildBrowserPageContextMenuShowScript({ x: params.x, y: params.y, canCopy, canPaste, copyLabel: labels.copy, pasteLabel: labels.paste }), true).catch(() => contextMenuOpenTabs.delete(id))
  }

  function runPageContextMenuAction(tabId: string, kind: 'copy' | 'paste'): boolean {
    const wc = getWebContents(tabId)
    contextMenuOpenTabs.delete(tabId)
    if (!wc) return false
    try {
      if (kind === 'copy') wc.copy()
      else wc.paste()
      return true
    } catch {
      return false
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

  function zoomStorePath(): string {
    return join(app.getPath('userData'), BROWSER_ZOOM_STORE_FILE)
  }

  function ensureZoomStoreLoaded(): void {
    if (zoomStoreLoaded) return
    zoomStoreLoaded = true
    try {
      const raw = JSON.parse(readFileSync(zoomStorePath(), 'utf8')) as unknown
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      for (const [site, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue
        if (Math.abs(value - BROWSER_ZOOM_DEFAULT) < 0.001) continue
        zoomBySite.set(site, clampBrowserZoom(value))
      }
    } catch {
      // 文件不存在或损坏：所有站点回到 100%。
    }
  }

  function flushZoomStore(): void {
    if (zoomPersistTimer) {
      clearTimeout(zoomPersistTimer)
      zoomPersistTimer = null
    }
    try {
      ensureZoomStoreLoaded()
      const file = zoomStorePath()
      const temporary = `${file}.tmp`
      writeFileSync(temporary, JSON.stringify(Object.fromEntries(zoomBySite), null, 2), 'utf8')
      renameSync(temporary, file)
    } catch {
      // best-effort：写入失败不影响当前会话缩放。
    }
  }

  function scheduleZoomPersist(): void {
    if (zoomPersistTimer) clearTimeout(zoomPersistTimer)
    zoomPersistTimer = setTimeout(() => {
      zoomPersistTimer = null
      flushZoomStore()
    }, BROWSER_ZOOM_PERSIST_DELAY_MS)
    zoomPersistTimer.unref?.()
  }

  function zoomForUrl(url: string): number {
    ensureZoomStoreLoaded()
    const key = browserZoomKey(url)
    return (key ? zoomBySite.get(key) : undefined) ?? BROWSER_ZOOM_DEFAULT
  }

  function readWebContentsZoom(wc: Electron.WebContents): number {
    try {
      return wc.getZoomFactor()
    } catch {
      return BROWSER_ZOOM_DEFAULT
    }
  }

  function setWebContentsZoom(tab: ManagedTab, factor: number): void {
    const wc = getTabWebContents(tab)
    if (!wc) return
    try {
      if (Math.abs(readWebContentsZoom(wc) - factor) > 0.001) wc.setZoomFactor(factor)
    } catch {
      // 视图正在销毁：下一次导航事件会重新对齐。
    }
  }

  function applyZoomForUrl(tab: ManagedTab, url: string): void {
    const factor = zoomForUrl(url)
    setWebContentsZoom(tab, factor)
    runScaleCapsuleScript(tab, '', factor)
  }

  /** 缩放胶囊：原生视图盖在宿主 DOM 之上，只能注入到访客页内显示。 */
  function runScaleCapsuleScript(tab: ManagedTab, text: string, zoomFactor = 1): void {
    const wc = getTabWebContents(tab)
    if (!wc) return
    const palette = resolveBrowserScaleCapsulePalette(nativeTheme.shouldUseDarkColors)
    void wc.executeJavaScript(buildBrowserScaleCapsuleScript(palette, text, zoomFactor), true).catch(() => undefined)
  }

  /** 按站点步进/复位缩放：同步内置浏览器同站点标签并落盘，返回新 factor 供 HTML 预览 webview 复用。 */
  function stepZoomForUrl(url: string, direction: BrowserZoomDirection, fallbackCurrent?: number): number {
    const key = browserZoomKey(url)
    if (!key) return BROWSER_ZOOM_DEFAULT
    ensureZoomStoreLoaded()
    const current = fallbackCurrent ?? zoomForUrl(url)
    const next = direction === 'reset' ? BROWSER_ZOOM_DEFAULT : stepBrowserZoom(current, direction)
    if (Math.abs(next - BROWSER_ZOOM_DEFAULT) < 0.001) zoomBySite.delete(key)
    else zoomBySite.set(key, next)
    scheduleZoomPersist()
    const zoomLabel = options.getScaleCapsuleLabels?.().zoom ?? 'Zoom'
    const capsuleText = `${zoomLabel} ${Math.round(next * 100)}%`
    for (const entry of tabs.values()) {
      const entryWc = getTabWebContents(entry)
      if (!entryWc) continue
      if (browserZoomKey(entryWc.getURL() || entry.record.url) !== key) continue
      setWebContentsZoom(entry, next)
      emitState(entry, { zoomFactor: next })
      runScaleCapsuleScript(entry, capsuleText, next)
    }
    return next
  }

  /** 读取某个地址已记住的页面缩放，供 HTML 预览 webview 加载时套用。 */
  function zoomFactorForUrl(url: string): number {
    return zoomForUrl(url)
  }

  /** 用户 Ctrl/Cmd+滚轮或 Ctrl+0：只改当前标签所属站点，并同步该站点上已打开的所有标签。 */
  function applyZoomStep(tabId: string, direction: BrowserZoomDirection): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    const wc = getTabWebContents(tab)
    if (!wc) return
    const url = wc.getURL() || tab.record.url
    if (!browserZoomKey(url)) return
    stepZoomForUrl(url, direction, readWebContentsZoom(wc))
  }

  function emitState(tab: ManagedTab, patch: Partial<BrowserPanelViewState> = {}): void {
    const record = tab.record
    const base: BrowserPanelViewState = { tabId: record.id, status: tab.status }
    if (record.url) base.url = record.url
    if (record.title) base.title = record.title
    const wc = getTabWebContents(tab)
    if (wc) {
      Object.assign(base, navState(wc))
      base.zoomFactor = readWebContentsZoom(wc)
    }
    emit(IPC.BROWSER_PANEL_STATE, { ...base, ...patch } satisfies BrowserPanelViewState)
  }

  /** 访客视图当前是否握着键盘焦点。 */
  function guestWebContentsFocused(tab: ManagedTab): boolean {
    const wc = getTabWebContents(tab)
    if (!wc) return false
    try {
      return wc.isFocused()
    } catch {
      return false
    }
  }

  /**
   * 隐藏握有焦点的访客视图后，把原生键盘焦点交还宿主窗口 renderer。
   * 否则焦点留在不可见视图里，宿主的 keydown（含 Ctrl+B）全部收不到。
   */
  function focusHostWindowAfterGuestHide(win: BrowserWindow | null | undefined): void {
    if (!win || win.isDestroyed()) return
    try {
      win.webContents.focus()
    } catch {
      // 窗口正在销毁：忽略。
    }
  }

  function setTabVisible(tab: ManagedTab, visible: boolean): void {
    const wasVisible = tab.visible
    const hadGuestFocus = !visible && wasVisible && guestWebContentsFocused(tab)
    const hostWin = tab.hostWindow ?? tab.webviewGuest?.hostWindow ?? null
    tab.visible = visible
    if (tab.viewMode === 'webview') {
      if (hadGuestFocus) focusHostWindowAfterGuestHide(hostWin)
      return
    }
    const view = tab.view
    if (!isLiveView(view)) return
    view.setVisible(visible)
    if (!visible) {
      dismissPageContextMenu(tab.record.id)
      if (hadGuestFocus) focusHostWindowAfterGuestHide(hostWin)
      return
    }
    // 同一窗口同一时刻只显示一个受管视图（面板 / rail 的 active-host 仲裁落到这里）。
    const win = tab.hostWindow
    if (!win) return
    for (const other of tabs.values()) {
      if (other === tab || !other.visible || other.hostWindow !== win) continue
      other.visible = false
      if (isLiveView(other.view)) other.view.setVisible(false)
    }
  }

  function hideForStatus(tab: ManagedTab): void {
    if (tab.record.owner === 'agent') {
      parkAgentView(tab)
      return
    }
    if (tab.viewMode === 'webview') {
      tab.visible = false
      tab.activeHost = null
      return
    }
    const view = tab.view
    if (!isLiveView(view)) return
    const hadFocus = tab.visible && guestWebContentsFocused(tab)
    const hostWin = tab.hostWindow ?? tab.webviewGuest?.hostWindow ?? null
    tab.visible = false
    tab.activeHost = null
    view.setVisible(false)
    if (hadFocus) focusHostWindowAfterGuestHide(hostWin)
  }

  function parkAgentView(tab: ManagedTab): void {
    dismissPageContextMenu(tab.record.id)
    const hadFocus = tab.visible && guestWebContentsFocused(tab)
    const hostWin = tab.hostWindow ?? tab.webviewGuest?.hostWindow ?? null
    if (options.runtimeHost?.park(tab.record.id)) {
      tab.visible = false
      tab.host = null
      tab.hostWindow = null
      clearPresentationEmulation(tab)
      tab.presentation = undefined
      if (hadFocus) focusHostWindowAfterGuestHide(hostWin)
      return
    }
    // 无宿主（降级）：只隐藏，不把视口改成 0。
    if (isLiveView(tab.view)) tab.view.setVisible(false)
    tab.visible = false
    clearPresentationEmulation(tab)
    tab.presentation = undefined
    if (hadFocus) focusHostWindowAfterGuestHide(hostWin)
  }

  /** 主进程 → renderer：<webview> 模式标签的导航/刷新指令。 */
  function sendWebviewCommand(tab: ManagedTab, command: Omit<BrowserPanelWebviewCommandEvent, 'tabId'>): boolean {
    const win = tab.webviewGuest?.hostWindow
    if (!win || win.isDestroyed()) return false
    try {
      win.webContents.send(IPC.BROWSER_PANEL_WEBVIEW_COMMAND, { tabId: tab.record.id, ...command } satisfies BrowserPanelWebviewCommandEvent)
      return true
    } catch {
      return false
    }
  }

  function detachView(tab: ManagedTab): void {
    const view = tab.view
    const guest = tab.webviewGuest
    if (!view && !guest) return
    contextMenuOpenTabs.delete(tab.record.id)
    tab.view = null
    tab.webviewGuest = undefined
    tab.visible = false
    tab.activeHost = null
    tab.presentation = undefined
    tab.emulationKey = undefined
    tab.pendingEmulationKey = undefined
    tab.emulationUnavailable = false
    if (tab.record.owner === 'agent') options.runtimeHost?.detach(tab.record.id)
    const win = tab.hostWindow
    tab.hostWindow = null
    if (guest) {
      for (const [pendingGuest, entry] of pendingWebviewGuests) {
        if (entry.tabId === tab.record.id) pendingWebviewGuests.delete(pendingGuest)
      }
    }
    try {
      if (view && win && !win.isDestroyed()) win.contentView.removeChildView(view)
    } catch {
      // 窗口已销毁时 contentView 不可用。
    }
    try {
      if (isLiveView(view)) view.webContents.close()
    } catch {
      // 已关闭。
    }
  }

  function buildView(record: BrowserPanelTabRecord): WebContentsView {
    // session 只能在 app ready 后访问：服务在启动早期装配，这里首次建视图时再配置分区。
    configureSession()
    // 访客预加载与 HTML 预览共用同一个单文件入口（sandbox 预加载不能加载拆分 chunk）。
    const preload = join(__dirname, '../preload/guestRelay.js')
    console.debug('[browser-panel] attach view', { tabId: record.id, preload, preloadExists: existsSync(preload) })
    const view = new WebContentsView({
      webPreferences: {
        partition: APP_BROWSER_PARTITION,
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        additionalArguments: [`--wb-browser-tab-id=${record.id}`],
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
    return view
  }

  function attachUserView(tab: ManagedTab, win: BrowserWindow): WebContentsView {
    const view = buildView(tab.record)
    try {
      win.contentView.addChildView(view)
    } catch {
      void view.webContents.close()
      throw new Error('The host window was destroyed while attaching the browser view.')
    }
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    view.setVisible(false)
    tab.view = view
    tab.hostWindow = win
    hookWebContents(tab, view.webContents)
    return view
  }

  function attachAgentView(tab: ManagedTab): WebContentsView | null {
    const view = buildView(tab.record)
    // 新 webContents：之前的设备模拟会话随旧视图一起释放。
    tab.emulationKey = undefined
    tab.pendingEmulationKey = undefined
    tab.emulationUnavailable = false
    tab.presentation = undefined
    const host = options.runtimeHost
    const adopted = host ? host.adopt(tab.record.id, view, tabViewport(tab)) : false
    if (!adopted) {
      // 宿主不可用：退回主窗口隐藏视图；健康检查会把零视口暴露为 PAGE_VIEWPORT_UNAVAILABLE。
      const win = options.getMainWindow()
      if (!win || win.isDestroyed()) {
        try {
          view.webContents.close()
        } catch {
          // ignore
        }
        return null
      }
      try {
        win.contentView.addChildView(view)
      } catch {
        try {
          view.webContents.close()
        } catch {
          // ignore
        }
        return null
      }
      view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
      view.setVisible(false)
      tab.hostWindow = win
    } else {
      tab.hostWindow = null
    }
    tab.view = view
    hookWebContents(tab, view.webContents)
    emitTabEvent({ type: 'agent-tab-created', tabId: tab.record.id, url: tab.record.url })
    return view
  }

  function createView(tab: ManagedTab): WebContentsView | null {
    if (tab.viewMode === 'webview') return null
    if (tab.record.owner === 'agent') return attachAgentView(tab)
    const win = options.getMainWindow()
    if (!win || win.isDestroyed()) return null
    return attachUserView(tab, win)
  }

  function ensureViewOnHostWindow(tab: ManagedTab, win: BrowserWindow): WebContentsView | null {
    if (tab.viewMode === 'webview') return null
    if (!isLiveView(tab.view)) return createView(tab)
    if (tab.record.owner === 'agent') return tab.view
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

  function isAgentNavigationAllowed(url: string, record: BrowserPanelTabRecord): boolean {
    const value = url.trim()
    if (!value || value === 'about:blank') return true
    if (/^(https?|yyc-workbench):\/\//i.test(value)) return true
    if (!/^file:\/\//i.test(value)) return false
    const projectPath = options.getProjectPath?.(record.projectId)
    return isFileUrlInsideProject(value, projectPath ?? null)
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
      // 中和访客页自带的 app-region:drag（如 ChatGPT 登录态的 PWA 标题栏），
      // 否则那段会变成宿主窗口拖拽区：点击被吞、双击最大化。user-origin 不受页面 CSP 限制。
      void wc.insertCSS(GUEST_APP_REGION_NEUTRALIZE_CSS, { cssOrigin: 'user' }).catch(() => undefined)
      // 导航后重新安装页内缩放胶囊（不显示内容），按站点缩放补偿反向 zoom。
      runScaleCapsuleScript(tab, '', zoomFactorForUrl(wc.getURL()))
      applyZoomForUrl(tab, wc.getURL())
    })

    // 导航一开始就对目标站点套用记住的缩放：不等首帧，避免先按 100% 布局再跳一下。
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      applyZoomForUrl(tab, details.url)
    })

    // 原生 Ctrl/Cmd+滚轮缩放请求（覆盖主文档与跨域 iframe）。
    wc.on('zoom-changed', (_event, zoomDirection) => {
      applyZoomStep(id, zoomDirection === 'out' ? 'out' : 'in')
    })

    wc.setWindowOpenHandler(({ url }) => {
      const owner = tab.record.owner
      // 面板内开新标签（更像浏览器）；非 http(s)/内置协议直接拒绝。
      const allowed = isNavigablePanelUrl(url, owner) || (isFileUrl(url) && isFileUrl(wc.getURL()))
      if (!allowed) return { action: 'deny' }
      // Agent 弹窗的 file 页面同样只允许项目内。
      if (owner === 'agent' && isFileUrl(url) && !isFileUrlInsideProject(url, options.getProjectPath?.(tab.record.projectId) ?? null)) {
        return { action: 'deny' }
      }
      if (owner === 'agent') {
        const scopeTabs = [...tabs.values()].filter((entry) => entry.record.owner === 'agent' && entry.record.scopeId === tab.record.scopeId)
        if (scopeTabs.length >= MAX_AGENT_TABS_PER_SCOPE) {
          emitTabEvent({
            type: 'popup-attempt',
            attempt: { status: 'suppressed', openerTabId: id, scopeId: tab.record.scopeId ?? '', reason: 'scope_limit' },
          })
          return { action: 'deny' }
        }
      }
      const record = createDerivedTab(tab, url)
      if (record) {
        emitTabEvent({
          type: 'popup-attempt',
          attempt: { status: 'created', openerTabId: id, scopeId: tab.record.scopeId ?? '', tabId: record.id, url },
        })
      }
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
      contextMenuOpenTabs.delete(id)
      // 页面换了：标注浮层随旧文档一起销毁，标注模式必须同步结束。
      annotation.handleNavigated(id)
      applyZoomForUrl(tab, url)
      emitState(tab)
      emitTabEvent({ type: 'tab-navigated', tabId: id, url, owner: tab.record.owner })
    })

    // 页面没有自己处理右键时才收到这条事件：补一张页内复制/粘贴卡片（不改动页面监听）。
    wc.on('context-menu', (_event, params) => {
      handlePageContextMenu(tab, wc, params)
    })

    wc.on('did-finish-load', () => {
      applyZoomForUrl(tab, wc.getURL())
      emitTabEvent({ type: 'tab-navigated', tabId: id, url: wc.getURL(), owner: tab.record.owner })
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

    const wcId = wc.id
    wc.on('destroyed', () => {
      const current = tabs.get(id)
      if (!current || current !== tab) return
      const wasView = current.view?.webContents === wc
      const wasGuest = current.webviewGuest?.webContentsId === wcId
      if (!wasView && !wasGuest) return
      if (wasView) current.view = null
      if (wasGuest) current.webviewGuest = undefined
      current.hostWindow = null
      current.activeHost = null
      current.visible = false
    })

    wc.on('will-navigate', (event, url) => {
      if (tab.record.owner === 'agent') {
        if (!isAgentNavigationAllowed(url, tab.record)) event.preventDefault()
        return
      }
      if (isNavigablePanelUrl(url, tab.record.owner)) {
        // 带反自动化检测的站点会在两套入口间反复自我导航导致无限刷新；
        // 只拦窗口内重复的同 URL 导航，保留已渲染页面，用户主动导航/刷新会清空计数。
        const now = Date.now()
        const recent = (tab.recentNavigations ?? []).filter((entry) => now - entry.at < NAV_LOOP_WINDOW_MS)
        if (recent.filter((entry) => entry.url === url).length >= NAV_LOOP_MAX_BEFORE_BLOCK) {
          event.preventDefault()
          return
        }
        recent.push({ url, at: now })
        tab.recentNavigations = recent
        return
      }
      // 用户从最近访问打开的本地文件页：允许 file → file 的站内跳转。
      if (isFileUrl(url) && isFileUrl(wc.getURL())) return
      event.preventDefault()
    })

    if (tab.record.owner === 'agent') {
      // 覆盖主 frame / 子 frame / 重定向链：非白名单协议与项目外 file 一律拒绝。
      wc.on(
        'will-frame-navigate' as never,
        ((event: { url?: string; preventDefault?: () => void }) => {
          const url = typeof event?.url === 'string' ? event.url : ''
          if (!url) return
          if (isAgentNavigationAllowed(url, tab.record)) return
          event.preventDefault?.()
        }) as never,
      )
      wc.on('will-redirect', ((event: { preventDefault?: () => void }, url: string) => {
        if (!url) return
        if (isAgentNavigationAllowed(url, tab.record)) return
        event.preventDefault?.()
      }) as never)
    }

    void id
  }

  function createTab(record: BrowserPanelTabRecord, viewMode?: BrowserPanelViewMode): ManagedTab {
    if (record.owner === 'agent' && !record.viewport) {
      const viewport = defaultViewport()
      record.viewport = { width: viewport.width, height: viewport.height }
    }
    const mode: BrowserPanelViewMode = record.owner === 'agent' ? 'webcontentsview' : (normalizeBrowserPanelViewMode(viewMode ?? record.viewMode) ?? resolveBrowserPanelViewMode(record.url))
    record.viewMode = record.owner === 'user' ? mode : undefined
    const tab: ManagedTab = {
      record,
      viewMode: mode,
      view: null,
      hostWindow: null,
      host: null,
      activeHost: null,
      visible: false,
      status: 'loading',
      lastActiveAt: Date.now(),
    }
    tabs.set(record.id, tab)
    return tab
  }

  /** 切换用户标签的视图引擎：销毁旧宿主，由 renderer 重建对应 DOM/WebContentsView。 */
  function setViewModeInternal(tab: ManagedTab, mode: BrowserPanelViewMode): void {
    if (tab.record.owner !== 'user') return
    if (tab.viewMode === mode) return
    detachView(tab)
    tab.viewMode = mode
    tab.record.viewMode = mode
    tab.recentNavigations = []
    tab.selfReloadRecovered = false
    tab.status = 'loading'
  }

  function navigateTab(tab: ManagedTab, url: string, viewMode?: BrowserPanelViewMode): void {
    if (!isHostNavigablePanelUrl(url)) return
    const requested = normalizeBrowserPanelViewMode(viewMode)
    if (requested && tab.record.owner === 'user' && requested !== tab.viewMode) setViewModeInternal(tab, requested)
    tab.record.url = url
    tab.status = 'loading'
    tab.error = undefined
    tab.selfReloadRecovered = false
    tab.recentNavigations = []
    tab.lastActiveAt = Date.now()
    if (tab.viewMode === 'webview') {
      // guest DOM 归 renderer 持有：就绪时由 src 加载；已就绪时发 IPC 指令。
      if (tab.webviewGuest) sendWebviewCommand(tab, { action: 'loadURL', url })
      emitState(tab)
      return
    }
    if (tab.view && !isLiveView(tab.view)) detachView(tab)
    const view = isLiveView(tab.view) ? tab.view : createView(tab)
    if (!view) return
    if (tab.record.owner === 'user' && (tab.visible || tab.host)) view.setVisible(tab.visible)
    void view.webContents.loadURL(url).catch(() => undefined)
    emitState(tab)
  }

  function ensureTab(input: { tabId: string; url?: string; meta?: BrowserPanelTabMetaInput; viewMode?: BrowserPanelViewMode }): BrowserPanelTabRecord {
    const existing = tabs.get(input.tabId)
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    const requested = normalizeBrowserPanelViewMode(input.viewMode ?? input.meta?.viewMode)
    if (existing) {
      if (input.meta) {
        const meta = normalizePanelTabMeta(input.meta)
        existing.record.owner = meta.owner
        if (meta.projectId) existing.record.projectId = meta.projectId
        if (meta.scopeId) existing.record.scopeId = meta.scopeId
        if (meta.threadId) existing.record.threadId = meta.threadId
      }
      const effectiveMode = existing.record.owner === 'agent' ? 'webcontentsview' : requested
      if (effectiveMode && effectiveMode !== existing.viewMode && existing.record.owner === 'user') setViewModeInternal(existing, effectiveMode)
      else if (existing.record.owner === 'agent' && existing.viewMode !== 'webcontentsview') setViewModeInternal(existing, 'webcontentsview')
      if (url && isHostNavigablePanelUrl(url) && url !== existing.record.url) navigateTab(existing, url)
      else if (existing.viewMode === 'webcontentsview' && existing.view && !isLiveView(existing.view) && existing.record.url && !existing.selfReloadRecovered) {
        // 站点反自动化脚本调 window.close() 销毁了 webContents：一次性重建并按原地址加载。
        navigateTab(existing, existing.record.url)
        existing.selfReloadRecovered = true
      } else if (existing.viewMode === 'webcontentsview' && !existing.view && existing.record.url) createView(existing)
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
    const tab = createTab(record, requested)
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
    // Agent 视图创建即落到运行宿主（固定视口），随后经 CDP 接管并导航。
    const view = createView(tab)
    if (view) {
      void view.webContents.loadURL(input.url && isNavigablePanelUrl(input.url, 'agent') ? input.url : 'about:blank').catch(() => undefined)
      if (input.url) record.url = input.url
    }
    emit(IPC.BROWSER_PANEL_TAB_ADDED, { tab: record })
    return record
  }

  function createDerivedTab(opener: ManagedTab, url: string): BrowserPanelTabRecord | null {
    if (opener.record.owner === 'agent') {
      const scopeTabs = [...tabs.values()].filter((entry) => entry.record.owner === 'agent' && entry.record.scopeId === opener.record.scopeId)
      if (scopeTabs.length >= MAX_AGENT_TABS_PER_SCOPE) return null
    }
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
      // 弹窗/新标签继承打开者自己的运行视口。
      ...(owner === 'agent' && opener.record.viewport ? { viewport: { ...opener.record.viewport } } : {}),
      documentEpoch: 0,
    }
    const tab = createTab(record, opener.record.owner === 'user' ? resolveBrowserPanelViewMode(url) : undefined)
    record.url = url
    const view = createView(tab)
    if (view) void view.webContents.loadURL(url).catch(() => undefined)
    emit(IPC.BROWSER_PANEL_TAB_ADDED, { tab: record })
    return record
  }

  function closeTab(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    annotation.handleClosed(tabId)
    tabs.delete(tabId)
    guestDrags.delete(tabId)
    tabDownloadBytes.delete(tabId)
    emitTabEvent({ type: 'tab-closed', tabId })
    detachView(tab)
    emit(IPC.BROWSER_PANEL_TAB_REMOVED, { tabId })
  }

  function navigate(tabId: string, url: string, viewMode?: BrowserPanelViewMode): void {
    const tab = tabs.get(tabId)
    if (!tab) {
      ensureTab({ tabId, url, viewMode })
      return
    }
    navigateTab(tab, url, viewMode)
  }

  function reload(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    tab.status = 'loading'
    tab.error = undefined
    tab.recentNavigations = []
    if (tab.viewMode === 'webview') {
      sendWebviewCommand(tab, { action: 'reload' })
      return
    }
    // 死掉的 webContents 重建视图；活视图也走宿主 loadURL，
    // 因为部分站点自身的 reload / 反自动化跳转会让 webContents.reload() 被 ERR_ABORTED。
    if (tab.view && !isLiveView(tab.view)) detachView(tab)
    const view = isLiveView(tab.view) ? tab.view : createView(tab)
    if (!view) return
    if (tab.record.owner === 'user' && (tab.visible || tab.host)) view.setVisible(tab.visible)
    if (tab.record.url) void view.webContents.loadURL(tab.record.url).catch(() => undefined)
  }

  function goBack(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    const wc = getTabWebContents(tab)
    if (!wc) return
    try {
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    } catch {
      // 无历史。
    }
  }

  function goForward(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    const wc = getTabWebContents(tab)
    if (!wc) return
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
    const wc = tab.visible ? getTabWebContents(tab) : null
    if (wc) wc.focus()
  }

  /** webview 模式：CSS 尺寸驱动 guest，主进程只做宿主仲裁与可见性同步。 */
  function setWebviewBounds(tab: ManagedTab, rect: BrowserPanelGuestRect, visible: boolean, host: BrowserPanelHost, targetWindow: BrowserWindow): void {
    if (tab.status === 'error' || tab.status === 'crashed') {
      tab.visible = false
      tab.activeHost = null
      return
    }
    if (!visible || !isUsableRect(rect)) {
      if (tab.activeHost && tab.activeHost !== host) return
      tab.activeHost = null
      tab.host = host
      setTabVisible(tab, false)
      return
    }
    if (tab.activeHost === 'card' && host !== 'card') return
    tab.activeHost = host
    tab.host = host
    if (!tab.webviewGuest) tab.hostWindow = targetWindow
    // 同一窗口内的 WebContentsView 标签要让位，避免原生视图盖住 webview DOM。
    for (const other of tabs.values()) {
      if (other === tab || other.viewMode === 'webview' || !other.visible || other.hostWindow !== tab.hostWindow) continue
      setTabVisible(other, false)
    }
    const wasVisible = tab.visible
    setTabVisible(tab, true)
    if (!wasVisible) emitState(tab)
  }

  function setBounds(tabId: string, rect: BrowserPanelGuestRect, visible: boolean, host: BrowserPanelHost, win: BrowserWindow | null): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    const targetWindow = win && !win.isDestroyed() ? win : options.getMainWindow()
    if (tab.record.owner === 'agent') {
      if (tab.status === 'error' || tab.status === 'crashed') {
        hideForStatus(tab)
        return
      }
      if (!visible || !isUsableRect(rect)) {
        // 旧宿主的迟到隐藏消息不能盖掉新宿主的接管（面板/rail/卡片窗交替时会乱序）。
        if (tab.host && tab.host !== host) return
        parkAgentView(tab)
        return
      }
      // 顶层卡片窗拥有最高使用权：卡片展示期间，其余宿主的可见出版一律让位。
      if (tab.host === 'card' && host !== 'card') return
      if (!targetWindow || targetWindow.isDestroyed()) return
      tab.host = host
      const view = isLiveView(tab.view) ? tab.view : createView(tab)
      if (!view) return
      const zoom = (() => {
        try {
          return targetWindow.webContents.getZoomFactor()
        } catch {
          return 1
        }
      })()
      const [contentWidth, contentHeight] = (() => {
        try {
          return targetWindow.getContentSize()
        } catch {
          return [rect.x + rect.width, rect.y + rect.height] as [number, number]
        }
      })()
      const bounds = clampRectToContent(toViewBounds(rect, zoom), contentWidth, contentHeight)
      // 只有独立卡片窗按运行视口 1:1 展示（窗口不够大时才等比适配）；
      // 应用内面板/rail 回到旧行为：页面跟随面板尺寸，由上层「Agent 运行中不展示该标签」避免挤压。
      if (host === 'card') applyPresentationEmulation(tab, presentationFitScale(tabViewport(tab), bounds))
      else clearPresentationEmulation(tab)
      tab.presentation = { rect: { ...rect }, host, win: targetWindow }
      const presented = options.runtimeHost?.present(tabId, targetWindow, bounds) ?? false
      if (presented) {
        // 运行宿主托管的视图现在挂在这个窗口上：记录宿主窗口，访客手势据此定向投递。
        tab.hostWindow = targetWindow
      } else {
        // 降级路径：视图本来就在主窗口（宿主不可用）。
        if (tab.hostWindow !== targetWindow) {
          if (tab.hostWindow && !tab.hostWindow.isDestroyed()) {
            try {
              tab.hostWindow.contentView.removeChildView(view)
            } catch {
              // ignore
            }
          }
          try {
            targetWindow.contentView.addChildView(view)
          } catch {
            return
          }
          tab.hostWindow = targetWindow
        }
        try {
          view.setBounds(bounds)
        } catch {
          return
        }
      }
      const wasVisible = tab.visible
      setTabVisible(tab, true)
      if (!wasVisible) emitState(tab)
      return
    }

    // 用户标签：宿主仲裁 —— 同一时刻只认一个可见宿主（应用内面板 / 顶层卡片窗）。
    if (!targetWindow || targetWindow.isDestroyed()) return
    if (tab.viewMode === 'webview') {
      setWebviewBounds(tab, rect, visible, host, targetWindow)
      return
    }
    if (!visible || !isUsableRect(rect)) {
      // 别的宿主仍在展示：被压制的面板会持续出版隐藏，不能让它把卡片里正在显示的视图藏掉/搬走。
      if (tab.activeHost && tab.activeHost !== host) return
      tab.activeHost = null
      tab.host = host
      setTabVisible(tab, false)
      return
    }
    // 顶层卡片窗拥有最高使用权：卡片正在展示这个标签时，其余宿主的可见出版一律让位
    // （必须在搬家之前拦下，否则 ensureViewOnHostWindow 已经把视图挪回旧窗口）。
    if (tab.activeHost === 'card' && host !== 'card') return
    const view = ensureViewOnHostWindow(tab, targetWindow)
    if (!view) return
    tab.activeHost = host
    tab.host = host
    if (tab.status === 'error' || tab.status === 'crashed') {
      hideForStatus(tab)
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
        return targetWindow.getContentSize()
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
    if (!wasVisible) emitState(tab)
  }

  function hideTab(tabId: string): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    if (tab.record.owner === 'agent') {
      parkAgentView(tab)
      return
    }
    tab.activeHost = null
    setTabVisible(tab, false)
  }

  /**
   * 改某标签自己的运行视口（Agent 工具）：更新记录与宿主固定视口；
   * 正在面板展示时按同一矩形重算缩放。返回 null 表示标签不存在或不是 Agent 标签。
   */
  function setViewport(tabId: string, value: { width: number; height: number }): BrowserPanelTabRecord | null {
    const tab = tabs.get(tabId)
    if (!tab || tab.record.owner !== 'agent') return null
    const viewport = normalizeBrowserRuntimeViewport({ width: value.width, height: value.height, deviceScaleFactor: 1 })
    tab.record.viewport = { width: viewport.width, height: viewport.height }
    options.runtimeHost?.setViewport(tabId, viewport)
    const presentation = tab.presentation
    if (tab.visible && presentation && !presentation.win.isDestroyed()) {
      setBounds(tabId, presentation.rect, true, presentation.host, presentation.win)
    }
    return tab.record
  }

  /**
   * 卡片窗收起/销毁前：把还挂在该窗口上的视图收回。
   * 渲染窗口可能来不及（或错过）出版隐藏消息，主进程兜底：用户视图只隐藏，
   * Agent 视图 park 回运行宿主（关闭节流 + 固定视口，工具链仍能继续用）。
   */
  function hideForWindow(win: BrowserWindow): void {
    if (win.isDestroyed()) return
    for (const tab of tabs.values()) {
      if (tab.hostWindow !== win) continue
      if (tab.record.owner === 'agent') {
        parkAgentView(tab)
        continue
      }
      tab.activeHost = null
      tab.host = null
      setTabVisible(tab, false)
    }
  }

  /**
   * 访客页拖动接管：renderer 越过起拖阀值后把状态快照交过来，后续每条鼠标消息
   * 由主进程直接算矩形并 setBounds。少掉「主进程广播 → renderer rAF → invoke 回主进程」
   * 这两跳，原生视图在拖动时的视觉延迟从 2–3 帧降到跟手。
   */
  function beginGuestDrag(tabId: string, drag: BrowserPanelGuestDragState, viewport: BrowserPanelViewport, host: BrowserPanelHost, win: BrowserWindow | null): void {
    const tab = tabs.get(tabId)
    if (!tab || !win || win.isDestroyed()) return
    guestDrags.set(tabId, { drag: { ...drag, ended: false }, viewport, host, win })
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

  /** 主窗口即将最小化/关闭到托盘：先把 Agent 视图搬回宿主，避免随窗口销毁或零视口。 */
  function handleWindowClosing(win: BrowserWindow): void {
    void win
    options.runtimeHost?.parkAll()
    for (const tab of tabs.values()) {
      if (tab.record.owner !== 'agent') continue
      clearPresentationEmulation(tab)
      tab.presentation = undefined
      tab.visible = false
      tab.host = null
      tab.hostWindow = null
    }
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
    flushZoomStore()
    nativeTheme.removeListener('updated', onThemeUpdated)
    guestDrags.clear()
    eventListeners.clear()
    annotation.dispose()
    for (const tab of [...tabs.values()]) {
      detachView(tab)
    }
    tabs.clear()
  }

  function onThemeUpdated(): void {
    for (const tab of tabs.values()) {
      const view = tab.view
      if (!isLiveView(view)) continue
      try {
        view.setBackgroundColor(background())
      } catch {
        // 忽略。
      }
    }
  }

  // ── 下载 ────────────────────────────────────────────────

  function threadKeyFor(record: BrowserPanelTabRecord): string {
    return record.owner === 'agent' ? `${record.projectId ?? ''}::${record.threadId ?? ''}` : ''
  }

  function emitDownload(record: BrowserPanelTabRecord, download: { filename: string; path?: string; state: Exclude<BrowserPanelDownloadState, 'progressing' | 'paused'>; reason?: BrowserPanelDownloadReason; bytes: number }): void {
    emitTabEvent({ type: 'download', download: { tabId: record.id, owner: record.owner, ...download } })
  }

  /** 下载进度/终态：更新主进程侧历史（窗口后挂载可补齐）并广播给所有渲染窗口。 */
  function pushDownloadEvent(event: BrowserPanelDownloadEvent): void {
    const index = downloadHistory.findIndex((entry) => entry.id === event.id)
    if (index === -1) downloadHistory.unshift(event)
    else downloadHistory[index] = event
    if (downloadHistory.length > DOWNLOAD_HISTORY_LIMIT) downloadHistory.length = DOWNLOAD_HISTORY_LIMIT
    emit(IPC.BROWSER_PANEL_DOWNLOAD, event)
  }

  function handleWillDownload(event: Electron.Event, item: Electron.DownloadItem, webContents: Electron.WebContents): void {
    const tabId = findTabIdByWebContents(webContents.id)
    const tab = tabId ? tabs.get(tabId) : null
    if (!tab) {
      // 非受管页面（预览等）不提供下载。
      event.preventDefault()
      return
    }
    const record = tab.record
    // 只放行 http(s) 来源页面（含它们创建的 blob: 下载）；file: 页面与重定向链里出现其它协议的一律拒绝。
    const chain = typeof item.getURLChain === 'function' ? item.getURLChain() : [item.getURL()]
    if (chain.some((url) => !isAllowedDownloadUrl(url))) {
      event.preventDefault()
      emitDownload(record, { filename: sanitizeDownloadName(item.getFilename()), state: 'denied', reason: 'failed', bytes: 0 })
      return
    }
    const filename = sanitizeDownloadName(item.getFilename())
    const dir = record.owner === 'agent' ? (options.getDownloadDir?.(record) ?? null) : (options.getUserDownloadsDir?.() ?? app.getPath('downloads'))
    if (!dir) {
      event.preventDefault()
      emitDownload(record, { filename, state: 'denied', reason: 'failed', bytes: 0 })
      return
    }
    const totalBytes = item.getTotalBytes()
    if (totalBytes > BROWSER_DOWNLOAD_MAX_BYTES) {
      event.preventDefault()
      emitDownload(record, { filename, state: 'denied', reason: 'too_large', bytes: 0 })
      return
    }
    const active = activeDownloadsByTab.get(record.id) ?? 0
    if (active >= BROWSER_DOWNLOAD_MAX_CONCURRENT) {
      event.preventDefault()
      emitDownload(record, { filename, state: 'denied', reason: 'failed', bytes: 0 })
      return
    }
    const threadKey = threadKeyFor(record)
    const threadUsed = threadDownloadBytes.get(threadKey) ?? 0
    const threadActive = threadActiveBytes.get(threadKey) ?? 0
    const tabUsed = tabDownloadBytes.get(record.id) ?? 0
    // Agent 下载与具体 run 没有稳定绑定：用“单标签累计”近似 Run 预算，再用线程预算兜底。
    const remainingBytes = Math.min(Math.max(0, BROWSER_DOWNLOAD_THREAD_BUDGET_BYTES - threadUsed - threadActive), Math.max(0, BROWSER_DOWNLOAD_RUN_BUDGET_BYTES - tabUsed))
    if (record.owner === 'agent' && totalBytes > remainingBytes) {
      event.preventDefault()
      emitDownload(record, { filename, state: 'denied', reason: 'too_large', bytes: 0 })
      return
    }
    const targetPath = uniqueDownloadPath(dir, filename)
    if (!isInsideDir(dir, targetPath)) {
      event.preventDefault()
      emitDownload(record, { filename, state: 'denied', reason: 'failed', bytes: 0 })
      return
    }

    // 必须显式 setSavePath，否则 Electron 会弹保存框；只有需要审批时才先暂停，
    // 否则立刻让下载跑起来（多余的一次 pause→resume 会拖慢开始时间）。
    const needsApproval = Boolean(options.isDownloadApprovalRequired?.() && options.approveDownload)
    try {
      item.setSavePath(targetPath)
      if (needsApproval) item.pause()
    } catch {
      event.preventDefault()
      emitDownload(record, { filename, state: 'denied', reason: 'failed', bytes: 0 })
      return
    }
    activeDownloadsByTab.set(record.id, active + 1)
    threadActiveBytes.set(threadKey, threadActive + (totalBytes || 0))
    let deniedReason: 'too_large' | 'user_denied' | 'failed' | null = null
    const downloadId = `dl-${Date.now().toString(36)}-${((downloadSeq += 1)).toString(36)}`
    const emitProgress = (event: Omit<BrowserPanelDownloadEvent, 'id'>) => pushDownloadEvent({ ...event, id: downloadId })
    // 一开始就推一条 0% 进度：下载按钮立刻进入「下载中」，不等到首个进度更新。
    emitProgress({ tabId: record.id, owner: record.owner, filename, path: targetPath, state: 'progressing', receivedBytes: 0, totalBytes })
    const itemEntry = { item, approved: !needsApproval, paused: false }
    downloadItems.set(downloadId, itemEntry)
    let lastProgressAt = 0

    item.on('updated', (_event, state) => {
      if (state !== 'progressing' || deniedReason) return
      if (itemEntry.paused || item.isPaused()) return
      const received = item.getReceivedBytes()
      const currentTotal = item.getTotalBytes() || totalBytes
      const overBudget = received > BROWSER_DOWNLOAD_MAX_BYTES || (record.owner === 'agent' && received > remainingBytes)
      if (overBudget) {
        deniedReason = 'too_large'
        try {
          item.cancel()
        } catch {
          // ignore
        }
        return
      }
      const now = Date.now()
      if (now - lastProgressAt < DOWNLOAD_PROGRESS_INTERVAL_MS && received < currentTotal) return
      lastProgressAt = now
      emitProgress({ tabId: record.id, owner: record.owner, filename, path: targetPath, state: 'progressing', receivedBytes: received, totalBytes: currentTotal })
    })

    item.on('done', (_event, state) => {
      downloadItems.delete(downloadId)
      const currentActive = activeDownloadsByTab.get(record.id) ?? 1
      if (currentActive <= 1) activeDownloadsByTab.delete(record.id)
      else activeDownloadsByTab.set(record.id, currentActive - 1)
      const currentActiveBytes = threadActiveBytes.get(threadKey) ?? 0
      threadActiveBytes.set(threadKey, Math.max(0, currentActiveBytes - (totalBytes || 0)))
      const bytes = item.getReceivedBytes()
      const finalTotal = item.getTotalBytes() || totalBytes
      if (deniedReason) {
        void fs.unlink(targetPath).catch(() => undefined)
        emitProgress({ tabId: record.id, owner: record.owner, filename, path: targetPath, state: 'denied', reason: deniedReason, receivedBytes: bytes, totalBytes: finalTotal })
        emitDownload(record, { filename, path: targetPath, state: 'denied', reason: deniedReason, bytes })
        return
      }
      if (state === 'completed') {
        threadDownloadBytes.set(threadKey, (threadDownloadBytes.get(threadKey) ?? 0) + bytes)
        tabDownloadBytes.set(record.id, (tabDownloadBytes.get(record.id) ?? 0) + bytes)
        emitProgress({ tabId: record.id, owner: record.owner, filename, path: targetPath, state: 'completed', receivedBytes: bytes, totalBytes: finalTotal })
        emitDownload(record, { filename, path: targetPath, state: 'completed', bytes })
        return
      }
      void fs.unlink(targetPath).catch(() => undefined)
      const finalState = state === 'interrupted' ? 'interrupted' : 'cancelled'
      const finalReason = state === 'interrupted' ? ('failed' as const) : undefined
      emitProgress({
        tabId: record.id,
        owner: record.owner,
        filename,
        path: targetPath,
        state: finalState,
        ...(finalReason ? { reason: finalReason } : {}),
        receivedBytes: bytes,
        totalBytes: finalTotal,
      })
      emitDownload(record, {
        filename,
        path: targetPath,
        state: finalState,
        ...(finalReason ? { reason: finalReason } : {}),
        bytes,
      })
    })

    if (needsApproval && options.approveDownload) {
      const origin = (() => {
        try {
          return new URL(item.getURL()).origin
        } catch {
          return ''
        }
      })()
      void options
        .approveDownload({ record, filename, url: item.getURL(), origin, ...(totalBytes > 0 ? { bytes: totalBytes } : {}), targetPath, remainingBytes })
        .then((approved) => {
          if (approved && !deniedReason) {
            itemEntry.approved = true
            item.resume()
          } else {
            deniedReason ??= 'user_denied'
            try {
              item.cancel()
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {
          deniedReason ??= 'failed'
          try {
            item.cancel()
          } catch {
            // ignore
          }
        })
      return
    }
    // 不需要审批：从未 pause，will-download 返回后 Chromium 会自动开始下载。
  }

  function listTabs(filter: { owner?: 'user' | 'agent'; scopeId?: string; projectId?: string } = {}): BrowserPanelTabRecord[] {
    return [...tabs.values()]
      .map((tab) => tab.record)
      .filter((record) => (filter.owner ? record.owner === filter.owner : true))
      .filter((record) => (filter.scopeId ? record.scopeId === filter.scopeId : true))
      .filter((record) => (filter.projectId ? record.projectId === filter.projectId : true))
  }

  function listDownloads(): BrowserPanelDownloadEvent[] {
    return downloadHistory.map((entry) => ({ ...entry }))
  }

  /** 只认服务自己记录过的下载路径，避免渲染层传任意路径来打开；文件尚未落盘时返回所在目录。 */
  function getDownloadRevealTarget(downloadId: string): { path: string; exists: boolean } | null {
    const entry = downloadHistory.find((item) => item.id === downloadId)
    if (!entry?.path) return null
    return { path: entry.path, exists: existsSync(entry.path) }
  }

  function publishDownloadSnapshot(downloadId: string, state: BrowserPanelDownloadEvent['state'], item: Electron.DownloadItem): void {
    const current = downloadHistory.find((entry) => entry.id === downloadId)
    if (!current) return
    pushDownloadEvent({
      ...current,
      state,
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes() || current.totalBytes,
    })
  }

  function pauseDownload(downloadId: string): boolean {
    const entry = downloadItems.get(downloadId)
    if (!entry || !entry.approved || entry.paused) return false
    if (entry.item.getState() !== 'progressing') return false
    try {
      entry.item.pause()
    } catch {
      return false
    }
    entry.paused = true
    publishDownloadSnapshot(downloadId, 'paused', entry.item)
    return true
  }

  function resumeDownload(downloadId: string): boolean {
    const entry = downloadItems.get(downloadId)
    if (!entry || !entry.approved || !entry.paused) return false
    if (entry.item.getState() !== 'progressing') return false
    try {
      entry.item.resume()
    } catch {
      return false
    }
    entry.paused = false
    publishDownloadSnapshot(downloadId, 'progressing', entry.item)
    return true
  }

  function cancelDownload(downloadId: string): boolean {
    const entry = downloadItems.get(downloadId)
    if (!entry || !entry.approved) return false
    try {
      entry.item.cancel()
    } catch {
      return false
    }
    return true
  }

  /** 供 will-attach-webview 门禁查询：仅受管用户标签可挂 webview。 */
  function isManagedWebviewTab(tabId: string): boolean {
    const tab = tabs.get(tabId)
    return Boolean(tab && tab.record.owner === 'user' && tab.viewMode === 'webview')
  }

  /** renderer 挂载 <webview> 前预登记：will-attach-webview 只放行已登记的归属。 */
  function prepareWebviewGuest(tabId: string, url: string, win: BrowserWindow): boolean {
    if (win.isDestroyed()) return false
    if (!tabs.has(tabId)) ensureTab({ tabId, url, viewMode: 'webview', meta: { owner: 'user' } })
    if (!isManagedWebviewTab(tabId)) return false
    const managed = tabs.get(tabId)
    if (managed?.record.url && managed.record.url !== url) return false
    return enqueueManagedWebviewMount(win.webContents, tabId, url, browserPanelViewPartition(url))
  }

  /** did-attach-webview 关联出的受管 guest：等待 renderer 上报 webContentsId 完成登记。 */
  function onManagedWebviewAttached(guest: Electron.WebContents, tabId: string, hostWindow: BrowserWindow): void {
    if (!isManagedWebviewTab(tabId) || guest.isDestroyed()) return
    pendingWebviewGuests.set(guest, { tabId, hostWindow })
    guest.once('destroyed', () => pendingWebviewGuests.delete(guest))
  }

  /** renderer 上报 <webview> 就绪：tabId + webContentsId + did-attach-webview 三方校验。 */
  function registerWebviewGuest(tabId: string, webContentsId: number, hostWindow: BrowserWindow): boolean {
    const tab = tabs.get(tabId)
    if (!tab || !isManagedWebviewTab(tabId)) return false
    if (!Number.isInteger(webContentsId) || webContentsId <= 0 || hostWindow.isDestroyed()) return false
    let guest: Electron.WebContents | undefined
    try {
      guest = webContents.fromId(webContentsId)
    } catch {
      return false
    }
    if (!guest || guest.isDestroyed()) return false
    if (guest.id !== webContentsId) return false
    const pending = pendingWebviewGuests.get(guest)
    if (!pending || pending.tabId !== tabId) return false
    for (const other of tabs.values()) {
      if (other !== tab && other.webviewGuest?.webContentsId === webContentsId) return false
    }
    if (tab.webviewGuest?.webContentsId === webContentsId) {
      tab.webviewGuest.hostWindow = hostWindow
      tab.hostWindow = hostWindow
      return true
    }
    tab.webviewGuest = { webContentsId, hostWindow }
    tab.hostWindow = hostWindow
    hookWebContents(tab, guest)
    if (tab.activeHost && tab.status !== 'error' && tab.status !== 'crashed') setTabVisible(tab, true)
    emitState(tab)
    return true
  }

  function setViewMode(tabId: string, mode: BrowserPanelViewMode): BrowserPanelTabRecord | null {
    const tab = tabs.get(tabId)
    if (!tab || tab.record.owner !== 'user') return null
    const normalized = normalizeBrowserPanelViewMode(mode)
    if (!normalized) return null
    if (tab.viewMode === normalized) return tab.record
    setViewModeInternal(tab, normalized)
    // 切回 WebContentsView 时旧视图已被 detachView 销毁；必须按原地址重建并加载，
    // 否则后续 setBounds 创建的只是 about:blank，地址栏与页面都会看起来「丢了 URL」。
    if (normalized === 'webcontentsview' && tab.record.url) navigateTab(tab, tab.record.url)
    emit(IPC.BROWSER_PANEL_TAB_ADDED, { tab: tab.record })
    return tab.record
  }

  /** 卡片窗/宿主窗口被抬到前台：把该窗口上正在展示的网页视图重新聚焦，否则输入要先点一下窗口。 */
  function focusVisibleView(win: BrowserWindow): void {
    if (win.isDestroyed()) return
    for (const tab of tabs.values()) {
      if (!tab.visible || tab.hostWindow !== win) continue
      const wc = getTabWebContents(tab)
      if (!wc) continue
      try {
        wc.focus()
      } catch {
        // 视图正在销毁：忽略。
      }
      return
    }
  }

  function getRecord(tabId: string): BrowserPanelTabRecord | null {
    return tabs.get(tabId)?.record ?? null
  }

  function getWebContents(tabId: string): Electron.WebContents | null {
    const tab = tabs.get(tabId)
    return tab ? getTabWebContents(tab) : null
  }

  function isTabVisible(tabId: string): boolean {
    return tabs.get(tabId)?.visible === true
  }

  /** 标签视图当前挂在哪个窗口：访客手势只投递给这个窗口，别的宿主不参与换算。 */
  function getHostWindow(tabId: string): BrowserWindow | null {
    const win = tabs.get(tabId)?.hostWindow ?? null
    return win && !win.isDestroyed() ? win : null
  }

  function findTabIdByWebContents(webContentsId: number): string | null {
    for (const tab of tabs.values()) {
      if (getTabWebContents(tab)?.id === webContentsId) return tab.record.id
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

  /** Agent 操作某标签：广播一次活动，renderer 的「跟随」据此切换面板标签。
   * 用户标签默认不广播；只有 Agent 显式对它做过事（如样式注入，userTab=true）时才广播。 */
  function touch(tabId: string, options: { userTab?: boolean; threadId?: string } = {}): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    tab.lastActiveAt = Date.now()
    const owner = tab.record.owner
    if (owner !== 'agent' && options.userTab !== true) return
    const threadId = tab.record.threadId ?? options.threadId
    emit(IPC.BROWSER_PANEL_AGENT_ACTIVITY, {
      tabId: tab.record.id,
      owner,
      ...(tab.record.projectId ? { projectId: tab.record.projectId } : {}),
      ...(tab.record.scopeId ? { scopeId: tab.record.scopeId } : {}),
      ...(threadId ? { threadId } : {}),
    } satisfies BrowserPanelAgentActivityEvent)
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
    setViewport,
    beginGuestDrag,
    endGuestDrag,
    stepGuestDrag,
    applyZoomStep,
    zoomFactorForUrl,
    stepZoomForUrl,
    hideTab,
    hideForWindow,
    handleWindowClosing,
    handleWindowDestroyed,
    focusVisibleView,
    listTabs,
    listDownloads,
    getDownloadRevealTarget,
    pauseDownload,
    resumeDownload,
    cancelDownload,
    getRecord,
    getWebContents,
    isTabVisible,
    getHostWindow,
    findTabIdByWebContents,
    isManagedWebContents,
    isManagedWebviewTab,
    prepareWebviewGuest,
    onManagedWebviewAttached,
    registerWebviewGuest,
    setViewMode,
    latestAgentTab,
    touch,
    startAnnotation: (tabId: string, labels: import('../../../shared/browserPanel/annotation').BrowserPanelAnnotationLabels) => annotation.start(tabId, labels),
    stopAnnotation: (tabId: string, reason?: 'user' | 'navigated' | 'unavailable') => annotation.stop(tabId, reason),
    focusAnnotation: (tabId: string, target: { annotationId: string; selector: string; tag?: string; text?: string; rect: { x: number; y: number; width: number; height: number } }) => annotation.focus(tabId, target),
    removeAnnotation: (tabId: string, annotationId: string) => annotation.remove(tabId, annotationId),
    submitAnnotation: (tabId: string, payload: unknown) => annotation.submit(tabId, payload),
    updateAnnotationNote: (tabId: string, payload: unknown) => annotation.updateNote(tabId, payload),
    isAnnotationActive: (tabId: string) => annotation.isActive(tabId),
    /** 页内右键卡片：复制/粘贴动作由主进程对受管 webContents 执行。 */
    runPageContextMenuAction,
    /** 标签上的网页标注：Agent 工具按 tabId 读，渲染层 store 只是镜像。 */
    listAnnotations: (tabId: string) => annotation.list(tabId),
    onTabEvent,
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
