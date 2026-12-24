import { join } from 'node:path'
import { BrowserWindow, type Event, type WebContents, type WebPreferences } from 'electron'

/**
 * `<webview>` guest 安全门禁（主进程权威）。
 *
 * Electron 的 will-attach-webview 只提供标准 <webview> 属性（不透传 data-* 自定义属性），
 * 因此归属由 renderer 挂载前经 IPC 向主进程预登记：
 *   prepareWebviewGuest(tabId, url, hostWindow) → will-attach-webview 按 (host, src) 消费登记
 *   → did-attach-webview 关联 guest WebContents → renderer dom-ready 上报 webContentsId 双校验。
 *
 * 任意未预登记的 webview（页面脚本自行挂载等）一律拒绝，页面脚本不能自己挂出任意站点。
 */

interface ManagedWebviewMount {
  tabId: string
  url: string
  partition: string
  at: number
}

interface ManagedWebviewPolicyDeps {
  isManagedTab: (tabId: string) => boolean
  onGuestAttached: (guest: WebContents, tabId: string, hostWindow: BrowserWindow) => void
}

let policyDeps: ManagedWebviewPolicyDeps | null = null
/** 挂载前预登记的受管标签（按宿主窗口 FIFO）；will-attach-webview 按 src 消费。 */
const pendingMountsByHost = new Map<WebContents, ManagedWebviewMount[]>()
/** will-attach-webview 与 did-attach-webview 之间的待关联队列（按宿主窗口 FIFO）。 */
const pendingTabsByHost = new Map<WebContents, string[]>()

const MOUNT_TTL_MS = 10_000

export function registerManagedWebviewPolicy(deps: ManagedWebviewPolicyDeps): void {
  policyDeps = deps
}

/** renderer 挂载 <webview> 前调用：登记该窗口即将挂载的受管 tabId 与地址。 */
export function enqueueManagedWebviewMount(host: WebContents, tabId: string, url: string, partition: string): boolean {
  if (!policyDeps?.isManagedTab(tabId)) return false
  const now = Date.now()
  const fresh = (pendingMountsByHost.get(host) ?? []).filter((entry) => now - entry.at < MOUNT_TTL_MS)
  fresh.push({ tabId, url, partition, at: now })
  pendingMountsByHost.set(host, fresh.slice(-8))
  return true
}

function consumeManagedWebviewMount(host: WebContents, src: string): ManagedWebviewMount | null {
  const queue = pendingMountsByHost.get(host)
  if (!queue || queue.length === 0) return null
  const index = queue.findIndex((entry) => entry.url === src)
  const mount = index >= 0 ? queue.splice(index, 1)[0] : null
  if (queue.length === 0) pendingMountsByHost.delete(host)
  return mount
}

function isAllowedManagedSrc(src: string): boolean {
  return /^(https?|yyc-workbench):\/\//i.test(src)
}

/** 在宿主窗口的 will-attach-webview 中调用；返回是否放行。 */
export function applyManagedWebviewAttach(host: WebContents, event: Event, webPreferences: WebPreferences, params: Record<string, string>): boolean {
  const src = typeof params.src === 'string' ? params.src : ''
  const isAppPreview = src.startsWith('yyc-workbench://')
  const mount = isAppPreview ? null : consumeManagedWebviewMount(host, src)
  const isManagedWebview = mount !== null && params.partition === mount.partition && isAllowedManagedSrc(src)
  if (!isAppPreview && !isManagedWebview) {
    event.preventDefault()
    return false
  }

  // guest 预加载与 HTML 预览共用同一个单文件入口（sandbox 预加载不能加载拆分 chunk）。
  webPreferences.preload = join(__dirname, '../preload/guestRelay.js')
  webPreferences.contextIsolation = true
  webPreferences.nodeIntegration = false
  webPreferences.sandbox = true

  if (mount && policyDeps) {
    const args = Array.isArray(webPreferences.additionalArguments) ? [...webPreferences.additionalArguments] : []
    const marker = `--wb-browser-tab-id=${mount.tabId}`
    if (!args.includes(marker)) args.push(marker)
    webPreferences.additionalArguments = args
    const queue = pendingTabsByHost.get(host) ?? []
    queue.push(mount.tabId)
    pendingTabsByHost.set(host, queue)
  }
  return true
}

/** 在宿主窗口的 did-attach-webview 中调用：把受管 tabId 与真实 guest WebContents 关联起来。 */
export function consumeManagedWebviewGuest(host: WebContents, guest: WebContents): void {
  const queue = pendingTabsByHost.get(host)
  const tabId = queue?.shift()
  if (!queue || queue.length === 0) pendingTabsByHost.delete(host)
  if (!tabId || !policyDeps) return
  const hostWindow = BrowserWindow.fromWebContents(host)
  if (!hostWindow || hostWindow.isDestroyed()) return
  policyDeps.onGuestAttached(guest, tabId, hostWindow)
}
