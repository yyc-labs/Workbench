import { CircleAlert, RotateCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { BrowserPanelViewMode, BrowserPanelViewState } from '../../../shared/browserPanel/types'
import { browserPanelViewPartition } from '../../../shared/browserPanel/viewMode'
import { useI18n } from '../../i18n'

/**
 * 内置浏览器面板的单个标签宿位。
 *
 * - WebContentsView 模式：真正的页面是主进程里的原生视图，盖在宿主 DOM 之上；这里只留占位 div，
 *   由 BrowserPanel 出版视口矩形给主进程 setBounds。
 * - webview 模式：页面是这里的受管 <webview> guest（CSS 尺寸驱动），挂载前先向主进程预登记归属，
 *   dom-ready 后上报 webContentsId，主进程复用同一套 hookWebContents（导航/下载/缩放/标注/熔断）。
 *   只在当前宿主可见且标签激活时挂载，避免主窗口与卡片窗同时为同一标签建出两个 guest。
 *   错误/崩溃时主进程把视图隐藏，这里的错误卡才可见。
 */

interface BrowserWebviewElement extends HTMLElement {
  getWebContentsId?(): number
  loadURL(url: string): void
  reload(): void
  goBack(): void
  goForward(): void
}

export interface BrowserPanelGuestProps {
  tabId: string
  active: boolean
  visible: boolean
  viewMode: BrowserPanelViewMode
  url: string
  viewState?: BrowserPanelViewState
  onRetry: (tabId: string) => void
}

export function BrowserPanelGuest({ tabId, active, visible, viewMode, url, viewState, onRetry }: BrowserPanelGuestProps) {
  const { t } = useI18n()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const webviewRef = useRef<BrowserWebviewElement | null>(null)
  const initialUrlRef = useRef(url)
  initialUrlRef.current = url
  const status = viewState?.status
  const failed = active && (status === 'error' || status === 'crashed')
  const useWebview = viewMode === 'webview' && active && visible && Boolean(initialUrlRef.current)

  useEffect(() => {
    const host = hostRef.current
    if (!useWebview || !host) return
    let cancelled = false
    let disposeCommand: (() => void) | null = null
    let cleanupWebview: (() => void) | null = null

    // Electron 的 will-attach-webview 不透传 data-* 属性，必须先由主进程登记归属，再挂 <webview>。
    void window.electronAPI
      .prepareBrowserPanelWebview(tabId, initialUrlRef.current)
      .then((ready) => {
        if (cancelled || !ready || !hostRef.current) return
        const webview = document.createElement('webview') as BrowserWebviewElement
        webview.className = 'browser-panel-guest-webview'
        webview.setAttribute('data-browser-tab-id', tabId)
        webview.setAttribute('data-view-mode', 'webview')
        webview.setAttribute('partition', browserPanelViewPartition(initialUrlRef.current))
        webview.setAttribute('webpreferences', 'contextIsolation=yes, nodeIntegration=no, sandbox=yes')

        const reportGuest = () => {
          const webContentsId = webview.getWebContentsId?.()
          if (typeof webContentsId !== 'number') return
          void window.electronAPI.reportBrowserPanelWebviewGuest(tabId, webContentsId).catch(() => undefined)
        }
        const handleDidAttach = () => {
          reportGuest()
          syncGuestViewport()
        }
        const handleDomReady = () => reportGuest()

        // Electron 42 默认给 guest iframe 留 150px 高度；同步容器尺寸并撑满 shadow iframe。
        const syncGuestViewport = () => {
          const { width, height } = host.getBoundingClientRect()
          if (width > 0 && height > 0) {
            webview.setAttribute('width', `${Math.round(width)}`)
            webview.setAttribute('height', `${Math.round(height)}`)
          }
          const guestFrame = webview.shadowRoot?.querySelector('iframe')
          if (guestFrame instanceof HTMLIFrameElement) {
            guestFrame.style.position = 'absolute'
            guestFrame.style.inset = '0'
            guestFrame.style.width = '100%'
            guestFrame.style.height = '100%'
          }
        }
        const resizeObserver = new ResizeObserver(syncGuestViewport)
        resizeObserver.observe(host)
        webview.addEventListener('did-attach', handleDidAttach)
        webview.addEventListener('dom-ready', handleDomReady)

        host.replaceChildren(webview)
        syncGuestViewport()
        webviewRef.current = webview
        webview.setAttribute('src', initialUrlRef.current)

        disposeCommand = window.electronAPI.onBrowserPanelWebviewCommand((command) => {
          if (command.tabId !== tabId) return
          const el = webviewRef.current
          if (!el) return
          try {
            if (command.action === 'loadURL' && command.url) el.loadURL(command.url)
            else if (command.action === 'reload') el.reload()
            else if (command.action === 'back') el.goBack()
            else if (command.action === 'forward') el.goForward()
          } catch {
            // guest 正在销毁：主进程的下一条导航会由重建后的 guest 承接。
          }
        })

        cleanupWebview = () => {
          disposeCommand?.()
          resizeObserver.disconnect()
          webview.removeEventListener('did-attach', handleDidAttach)
          webview.removeEventListener('dom-ready', handleDomReady)
          webviewRef.current = null
          webview.remove()
        }
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
      disposeCommand?.()
      cleanupWebview?.()
    }
  }, [tabId, useWebview])

  return (
    <div className={`browser-panel-guest${active ? ' is-active' : ' is-inactive'}`} aria-hidden={!active}>
      <div className="browser-panel-guest-host" data-browser-tab-id={tabId} ref={hostRef} />
      {failed ? (
        <div className="browser-panel-guest-overlay is-error">
          <CircleAlert className="h-5 w-5" aria-hidden="true" />
          <p className="browser-panel-guest-error-title">{t(status === 'crashed' ? 'codeWorkspace.browserPanelPageCrashed' : 'codeWorkspace.browserPanelLoadFailed')}</p>
          <p className="browser-panel-guest-error-hint">{t('codeWorkspace.browserPanelLoadFailedHint')}</p>
          <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onRetry(tabId)}>
            <RotateCw className="h-3.5 w-3.5" />
            {t('codeWorkspace.browserPanelRetry')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
