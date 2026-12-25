import { useCallback, useEffect, useState } from 'react'
import type { BrowserPanelCardStateEvent } from '../shared/browserPanel/types'
import { resolveTheme } from './app/windowTitle'
import { BrowserPanel } from './components/browser-panel/BrowserPanel'
import { useBrowserCardResetGesture } from './components/browser-panel/useBrowserCardResetGesture'
import { useI18n } from './i18n'
import { dispatchHostShortcut } from './lib/appHostShortcut'
import { subscribeBrowserPanelStorage, writeBrowserCardBounds, writeBrowserCardDisplayState } from './lib/browserPanelStorage'
import { installWheelAxisScroll } from './lib/wheelAxisScroll'
import { useAppStore } from './stores/appStore'

/**
 * 顶层浏览器卡片窗的渲染入口（独立置顶 BrowserWindow，hash = #browser-card）。
 *
 * 复用应用内 Ctrl+B 的同一个 BrowserPanel：标签/登录态/WebContentsView 都由主进程
 * browser-panel-service 持有，这里只是另一个宿主（host = 'card'）。窗口自身不换页，
 * 收起时只把面板设为不可见，下次唤起原样恢复。
 */

function BrowserCardBootstrap() {
  const theme = useAppStore((s) => s.config.theme)
  const loadConfig = useAppStore((s) => s.loadConfig)
  const { locale } = useI18n()

  useEffect(() => {
    void loadConfig().catch((error) => console.warn('[browser-card] load config failed', error))
  }, [loadConfig])

  useEffect(() => {
    const applyTheme = () => {
      const nextTheme = resolveTheme(theme)
      document.documentElement.setAttribute('data-theme-mode', theme)
      document.documentElement.setAttribute('data-theme', nextTheme)
      document.documentElement.style.colorScheme = nextTheme
      document.documentElement.style.backgroundColor = nextTheme === 'dark' ? '#09090b' : '#f5f7fb'
    }
    applyTheme()
    if (theme !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onSystemThemeChange = () => applyTheme()
    media.addEventListener('change', onSystemThemeChange)
    return () => media.removeEventListener('change', onSystemThemeChange)
  }, [theme])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 卡片窗是独立入口，不挂 AppGlobalEffects：滚轮轴向适配（纵向滚轮量转成横向滚动）
  // 要在这里自己装一份，否则标签条用鼠标滚轮滚不动，只能靠触控板横扫。
  useEffect(() => installWheelAxisScroll(), [])

  return null
}

function BrowserCardEvents({ open, onCardState }: { open: boolean; onCardState: (event: BrowserPanelCardStateEvent) => void }) {
  useEffect(() => {
    const store = () => useAppStore.getState()
    // 独立窗是「聚焦查看」的主场：Agent 切到别的标签时跟着切（与面板 autoFocus 同义）。
    const disposeActivity = window.electronAPI.onBrowserPanelAgentActivity((activity) => {
      if (!open) return
      const state = store()
      if (state.localAgentConfig.browser.autoFocusPanel === false) return
      if (!state.browserPanelTabs.some((tab) => tab.id === activity.tabId)) return
      state.setActiveBrowserPanelTab(activity.tabId)
    })
    const disposeState = window.electronAPI.onBrowserPanelState((state) => store().applyBrowserPanelViewState(state))
    const disposeAdded = window.electronAPI.onBrowserPanelTabAdded(({ tab }) => store().upsertBrowserPanelTabRecord(tab))
    const disposeRemoved = window.electronAPI.onBrowserPanelTabRemoved(({ tabId }) => store().removeBrowserPanelTabRecord(tabId))
    const disposeDownload = window.electronAPI.onBrowserPanelDownload((download) => store().applyBrowserPanelDownload(download))
    void window.electronAPI
      .listBrowserPanelDownloads()
      .then((downloads) => store().syncBrowserPanelDownloads(downloads))
      .catch(() => undefined)
    // 网页标注：卡片窗也是同一批浏览器的宿主，标注事件与标注模式状态必须同步落进本窗口 store。
    const disposeAnnotation = window.electronAPI.onBrowserPanelAnnotation((event) => {
      if (event.type === 'created') store().addBrowserPanelAnnotation(event.annotation)
      else if (event.type === 'updated') store().updateBrowserPanelAnnotation(event.annotation)
      else if (event.type === 'removed') store().dropBrowserPanelAnnotation(event.tabId, event.annotationId)
      else {
        if (store().browserPanelAnnotatingTabId === event.tabId) store().setBrowserPanelAnnotatingTabId(null)
        if (event.reason === 'navigated') store().clearBrowserPanelAnnotations(event.tabId)
      }
    })
    const disposeCard = window.electronAPI.onBrowserPanelCardState((event) => onCardState(event))
    // 访客页回传的应用级快捷键（例如全屏的 F11）：卡片窗不挂 AppGlobalEffects，要自己派人。
    const disposeShortcut = window.electronAPI.onBrowserPanelGuestShortcut(({ message }) => dispatchHostShortcut({ key: message.key, code: message.code, shiftKey: message.shiftKey, altKey: message.altKey, repeat: message.repeat }))
    // 窗口真实全屏状态（卡片窗的「全屏查看」就是本窗口进系统全屏）：只镜像到本窗 store。
    const disposeFullscreen = window.electronAPI.onWindowFullscreenState(({ isFullscreen }) => store().syncBrowserPanelFullscreen(isFullscreen))
    // 窗口移动/缩放后的矩形落 localStorage（主窗口销毁时这里仍能把位置记住）。
    const disposeCardBounds = window.electronAPI.onBrowserPanelCardBounds((bounds) => writeBrowserCardBounds(bounds))
    // 卡片窗显示状态（最大化 / 全屏查看 / 只看网页）落 localStorage，重启后复用。
    const disposeCardDisplay = window.electronAPI.onBrowserPanelCardDisplayState((state) => writeBrowserCardDisplayState(state))
    // 与应用内面板共享 localStorage：标签/分组/最近访问在另一个窗口改动后重新读入。
    const disposeStorage = subscribeBrowserPanelStorage(() => store().syncBrowserPanelStoreFromStorage())
    return () => {
      disposeActivity()
      disposeState()
      disposeAdded()
      disposeRemoved()
      disposeDownload()
      disposeAnnotation()
      disposeCard()
      disposeShortcut()
      disposeFullscreen()
      disposeCardBounds()
      disposeCardDisplay()
      disposeStorage()
    }
  }, [onCardState, open])
  return null
}

export function BrowserCardApp() {
  // 先按“未打开”挂载：窗口是首次唤起时才创建的，renderer 加载可能晚于一次快速收起，
  // 挂载后向主进程问一次真实状态，避免默认可见把视图抢进已经藏起来的窗口。
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(true)
  const [maximized, setMaximized] = useState(false)
  const immersive = useAppStore((s) => s.browserPanelImmersive)
  const handleCardState = useCallback((event: BrowserPanelCardStateEvent) => {
    setOpen(event.open)
    setPinned(event.pinned)
    if (!event.open) return
    if (event.fullscreen === undefined && event.immersive === undefined) return
    const state = useAppStore.getState()
    // 主进程按会话记忆带上的显示档：先对齐全屏，再对齐「只看网页」（无头部是全屏的一层）。
    state.syncBrowserPanelFullscreen(event.fullscreen === true)
    state.setBrowserPanelImmersive(event.fullscreen === true && event.immersive === true)
  }, [])
  const closeCard = useCallback(() => {
    void window.electronAPI.closeBrowserPanelCard().catch(() => undefined)
  }, [])
  // 主进程改完档位会广播回来，这里只发起请求，不自己猜结果。
  const togglePinned = useCallback(() => {
    void window.electronAPI.setBrowserCardPinned(!pinned).catch(() => undefined)
  }, [pinned])
  // 最大化同理：只表达意图，图标跟主进程推回的逻辑状态走（全屏下是退出全屏后的目标状态）。
  const toggleMaximized = useCallback(() => {
    void window.electronAPI.toggleBrowserCardMaximize().catch(() => undefined)
  }, [])
  useBrowserCardResetGesture(open)

  useEffect(() => {
    void window.electronAPI
      .getBrowserPanelCardState()
      .then((state) => handleCardState(state))
      .catch(() => undefined)
  }, [handleCardState])

  useEffect(() => {
    void window.electronAPI
      .isBrowserCardMaximized()
      .then((next) => setMaximized(Boolean(next)))
      .catch(() => undefined)
    return window.electronAPI.onWindowState(({ isMaximized }) => setMaximized(Boolean(isMaximized)))
  }, [])

  // 卡片窗开着时把「只看网页」档上报给主进程（会话内记忆，收起后按它恢复）。
  useEffect(() => {
    if (!open) return
    void window.electronAPI.setBrowserCardImmersive(immersive).catch(() => undefined)
  }, [open, immersive])

  return (
    <div className="browser-card-window">
      <BrowserCardBootstrap />
      <BrowserCardEvents open={open} onCardState={handleCardState} />
      <BrowserPanel detached projectId="" visible={open} mode="floating" cardPinned={pinned} onToggleCardPinned={togglePinned} cardMaximized={maximized} onToggleCardMaximized={toggleMaximized} onClose={closeCard} />
    </div>
  )
}
