import { CircleAlert, Loader2, RotateCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { APP_BROWSER_WEBVIEW_PARTITION } from '../../../shared/types'
import { useI18n } from '../../i18n'
import { dispatchHostShortcut } from '../../lib/appHostShortcut'
import { dispatchPreviewMouseGesture, type PreviewMouseGestureMessage } from '../../lib/previewMouseGesture'

/**
 * 内置浏览器面板的单个标签访客。
 *
 * 关键约束：webview 只在挂载时创建一次。切换标签使用 CSS 隐藏（不卸载、不换父节点），
 * 否则 Chromium 会把换父节点的 webview 当成重新插入并重启 guest 进程——页面回到顶部、
 * 登录态和滚动位置全丢。导航统一走 `navCommand`（seq 单调递增），页面内跳转只回报地址、
 * 不反向触发生效，避免自激循环。
 */

export type BrowserPanelNavCommand = {
  /** 单调递增指令序号：同 URL 的重复指令（刷新）也能生效。 */
  seq: number
  url: string
  mode: 'navigate' | 'reload'
}

export type BrowserPanelWebviewElement = HTMLElement & {
  goBack(): void
  goForward(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getURL(): string
  reload(): void
  stop(): void
  getWebContentsId?(): number
}

export type BrowserPanelNavigateState = { canGoBack: boolean; canGoForward: boolean; url: string }

type GuestLoadEvent = Event & { errorCode?: number; isMainFrame?: boolean }
type GuestIpcEvent = Event & { channel?: string; args?: unknown[] }
type GuestNavigateEvent = Event & { url?: string }
type GuestTitleEvent = Event & { title?: string }

export interface BrowserPanelGuestProps {
  tabId: string
  url: string
  active: boolean
  navCommand: BrowserPanelNavCommand | null
  onRegister: (tabId: string, webview: BrowserPanelWebviewElement | null) => void
  onNavigate: (tabId: string, url: string, options: { recordHistory: boolean }) => void
  onTitle: (tabId: string, title: string) => void
  onNavigateState: (tabId: string, state: BrowserPanelNavigateState) => void
  /**
   * 访客回传的鼠标序列（右键拖动 / 点击）。返回 true 表示面板已接管（Ctrl/Cmd+右键拖动），
   * 这一路不再派发给应用级手势；返回 false 时照旧派发，应用级右键/左键手势不受影响。
   */
  onGuestGesture: (message: PreviewMouseGestureMessage | null) => boolean
}

export function BrowserPanelGuest({ tabId, url, active, navCommand, onRegister, onNavigate, onTitle, onNavigateState, onGuestGesture }: BrowserPanelGuestProps) {
  const { t } = useI18n()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const webviewRef = useRef<BrowserPanelWebviewElement | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  // 首次加载前 guest 还是 Chromium 默认白底：用主题底色盖住首帧，
  // 之后的页内导航保持透明遮罩，不闪主题色。
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)

  // 回调走 ref：创建 webview 的 effect 必须是 mount-only，回调换引用不能触发重建。
  const callbacksRef = useRef({ onRegister, onNavigate, onTitle, onNavigateState, onGuestGesture })
  callbacksRef.current = { onRegister, onNavigate, onTitle, onNavigateState, onGuestGesture }
  const initialUrlRef = useRef(url)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const webview = document.createElement('webview')
    webview.className = 'browser-panel-webview'
    webview.setAttribute('partition', APP_BROWSER_WEBVIEW_PARTITION)
    // 主进程 will-attach-webview 依据该标记 + partition 放行 http(s)。
    webview.setAttribute('data-app-browser', '1')
    webview.setAttribute('allowpopups', '')
    webview.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no, sandbox=yes')

    const reportNavigateState = () => {
      const element = webview as BrowserPanelWebviewElement
      let canGoBack = false
      let canGoForward = false
      let currentUrl = ''
      try {
        canGoBack = Boolean(element.canGoBack?.())
        canGoForward = Boolean(element.canGoForward?.())
        currentUrl = element.getURL?.() ?? ''
      } catch {
        // guest 尚未 attach：保持默认值。
      }
      callbacksRef.current.onNavigateState(tabId, { canGoBack, canGoForward, url: currentUrl })
    }

    const readCurrentUrl = (): string => {
      try {
        return (webview as BrowserPanelWebviewElement).getURL?.() ?? ''
      } catch {
        return ''
      }
    }

    const handleDidStartLoading = () => setStatus('loading')
    const handleDidStopLoading = () => {
      setStatus('ready')
      setHasLoadedOnce(true)
      reportNavigateState()
    }
    const handleDidNavigate = (event: Event) => {
      const next = (event as GuestNavigateEvent).url
      if (typeof next === 'string' && next) callbacksRef.current.onNavigate(tabId, next, { recordHistory: true })
      reportNavigateState()
    }
    // SPA 路由（history.pushState / 锚点）：整页不重新加载，但地址已经变了。
    // 这里必须把新地址回报给 host，否则标签页存的还是上一个路由（例如 DeepSeek
    // 点历史会话后就恢复不到那条会话）。这类跳转不写「最近访问」，避免刷屏。
    const handleDidNavigateInPage = (event: Event) => {
      const next = (event as GuestNavigateEvent).url ?? readCurrentUrl()
      if (typeof next === 'string' && next && next !== 'about:blank') callbacksRef.current.onNavigate(tabId, next, { recordHistory: false })
      reportNavigateState()
    }
    const handleTitle = (event: Event) => {
      const title = (event as GuestTitleEvent).title
      if (typeof title === 'string') callbacksRef.current.onTitle(tabId, title)
    }
    const handleFailLoad = (event: Event) => {
      const loadEvent = event as GuestLoadEvent
      // -3 = ERR_ABORTED（刷新/被打断的正常取消），不当失败处理。
      if (loadEvent.isMainFrame === false || loadEvent.errorCode === -3) return
      setStatus('error')
    }
    const handleCrashed = () => setStatus('error')
    const handleIpcMessage = (event: Event) => {
      const message = event as GuestIpcEvent
      // 右键手势：webview 会吞掉宿主的 mousemove/mouseup，访客预加载脚本
      // （htmlPreview.js）回传原始鼠标序列后在这里还原成宿主坐标再派发，
      // 否则手势一滑进面板区域就断掉。
      // 只有 Ctrl/Cmd+右键 这一路交给面板（悬浮形态下 = 移动面板）；
      // 其余（左键、不带修饰键的右键）照旧派发回宿主，应用级右键手势不受影响。
      if (message.channel === 'preview:mouse-gesture') {
        const gesture = (message.args?.[0] as PreviewMouseGestureMessage | undefined) ?? null
        if (callbacksRef.current.onGuestGesture(gesture)) return
        dispatchPreviewMouseGesture(gesture, webview.getBoundingClientRect())
        return
      }
      if (message.channel !== 'preview:host-shortcut') return
      // 访客有键盘焦点时宿主收不到 keydown：预加载脚本回传的组合键统一交给壳层，
      // 面板 / 终端集合等应用级快捷键共用同一条通道（不再由面板自己开关自己）。
      dispatchHostShortcut((message.args?.[0] as Parameters<typeof dispatchHostShortcut>[0]) ?? null)
    }
    const handleDidAttach = () => {
      callbacksRef.current.onRegister(tabId, webview as BrowserPanelWebviewElement)
      syncGuestViewport()
      reportNavigateState()
    }

    // Electron 创建 guest 时容器尚未完成布局，默认视口是 300x150：
    // 显式同步 host 尺寸，并修正 shadow DOM 里 iframe 的默认 150px 高度。
    const syncGuestViewport = () => {
      const { width, height } = container.getBoundingClientRect()
      webview.setAttribute('width', `${Math.round(width)}`)
      webview.setAttribute('height', `${Math.round(height)}`)
      const guestFrame = webview.shadowRoot?.querySelector('iframe')
      if (guestFrame instanceof HTMLIFrameElement) {
        guestFrame.style.position = 'absolute'
        guestFrame.style.inset = '0'
        guestFrame.style.width = '100%'
        guestFrame.style.height = '100%'
      }
    }

    webview.addEventListener('did-attach', handleDidAttach)
    webview.addEventListener('did-start-loading', handleDidStartLoading)
    webview.addEventListener('did-stop-loading', handleDidStopLoading)
    webview.addEventListener('did-navigate', handleDidNavigate)
    webview.addEventListener('did-navigate-in-page', handleDidNavigateInPage)
    webview.addEventListener('page-title-updated', handleTitle)
    webview.addEventListener('did-fail-load', handleFailLoad)
    webview.addEventListener('render-process-gone', handleCrashed)
    webview.addEventListener('ipc-message', handleIpcMessage)

    const resizeObserver = new ResizeObserver(syncGuestViewport)
    container.replaceChildren(webview)
    webviewRef.current = webview as BrowserPanelWebviewElement
    resizeObserver.observe(container)
    syncGuestViewport()
    webview.setAttribute('src', initialUrlRef.current)

    return () => {
      resizeObserver.disconnect()
      webview.removeEventListener('did-attach', handleDidAttach)
      webview.removeEventListener('did-start-loading', handleDidStartLoading)
      webview.removeEventListener('did-stop-loading', handleDidStopLoading)
      webview.removeEventListener('did-navigate', handleDidNavigate)
      webview.removeEventListener('did-navigate-in-page', handleDidNavigateInPage)
      webview.removeEventListener('page-title-updated', handleTitle)
      webview.removeEventListener('did-fail-load', handleFailLoad)
      webview.removeEventListener('render-process-gone', handleCrashed)
      webview.removeEventListener('ipc-message', handleIpcMessage)
      callbacksRef.current.onRegister(tabId, null)
      webviewRef.current = null
      webview.remove()
    }
    // mount-only：tabId / 回调都通过 ref 读取；tab 切换由 key 重挂载保证。
  }, [tabId])

  // 导航指令：地址栏提交 / 切标签后补导航 / 刷新。
  useEffect(() => {
    const webview = webviewRef.current
    if (!navCommand || !webview) return
    const currentUrl = (() => {
      try {
        return webview.getURL?.() ?? ''
      } catch {
        return ''
      }
    })()
    if (navCommand.mode === 'navigate' && currentUrl === navCommand.url) {
      setStatus('ready')
      return
    }
    setStatus('loading')
    webview.setAttribute('src', navCommand.url)
  }, [navCommand])

  const handleRetry = useCallback(() => {
    const webview = webviewRef.current
    if (!webview) return
    setStatus('loading')
    const currentUrl = (() => {
      try {
        return webview.getURL?.() ?? ''
      } catch {
        return ''
      }
    })()
    webview.setAttribute('src', currentUrl || initialUrlRef.current)
  }, [])

  return (
    <div className={`browser-panel-guest ${active ? 'is-active' : 'is-inactive'}`} aria-hidden={!active}>
      <div ref={containerRef} className="browser-panel-guest-host" />
      {active && status === 'loading' && (
        <div className={`browser-panel-guest-overlay${hasLoadedOnce ? '' : ' is-initial'}`}>
          <Loader2 className="h-4 w-4 animate-spin text-[color:var(--color-muted-foreground)]" />
        </div>
      )}
      {active && status === 'error' && (
        <div className="browser-panel-guest-overlay is-error">
          <CircleAlert className="h-5 w-5" aria-hidden="true" />
          <p className="browser-panel-guest-error-title">{t('codeWorkspace.browserPanelLoadFailed')}</p>
          <p className="browser-panel-guest-error-hint">{t('codeWorkspace.browserPanelLoadFailedHint')}</p>
          <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={handleRetry}>
            <RotateCw className="h-3.5 w-3.5" />
            {t('codeWorkspace.browserPanelRetry')}
          </button>
        </div>
      )}
    </div>
  )
}
