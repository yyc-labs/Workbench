import { BrowserWindow, screen, type WebContentsView } from 'electron'
import type { BrowserPageExecutionState, BrowserRuntimeViewport, LocalAgentBrowserTabHealth } from '../../../shared/browserAgent/types'
import { isZeroViewport, measureViewHealth } from './health'
import { viewportBounds } from './viewport'

/**
 * 独立 Browser Runtime Host：屏幕外、固定视口、对用户不可见的 BrowserWindow。
 *
 * - Agent 视图的“家”是宿主：bounds 恒为运行视口，永远不是 0×0；
 * - 用户主动在面板查看时把同一份 WebContentsView 搬进主窗口（不重建 WebContents）；
 * - 收起/最小化/关闭到托盘前先 park 回宿主，恢复固定视口与关闭节流；
 * - 宿主保持 show 状态（屏幕外），让 document.visibilityState 维持 visible。
 */

export type RuntimeHostMode = 'offscreen' | 'hidden'

export class RuntimeHostError extends Error {
  constructor(
    public readonly code: 'HOST_UNAVAILABLE' | 'PAGE_VIEWPORT_UNAVAILABLE' | 'PAGE_CLOSED',
    message: string,
    public readonly health?: LocalAgentBrowserTabHealth,
  ) {
    super(message)
  }
}

export interface BrowserRuntimeHostDeps {
  getViewport: () => BrowserRuntimeViewport
  getPageExecutionState?: (tabId: string) => BrowserPageExecutionState
}

interface HostedView {
  view: WebContentsView
  viewport: BrowserRuntimeViewport
}

function detectHostMode(): RuntimeHostMode {
  // Wayland 通常不允许程序自主定位窗口：降级为 hidden 并如实上报可见性。
  if (process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY))) return 'hidden'
  return 'offscreen'
}

export function createBrowserRuntimeHost(deps: BrowserRuntimeHostDeps) {
  const views = new Map<string, HostedView>()
  const hosted = new Set<string>()
  const parentWindow = new Map<string, BrowserWindow | null>()
  const mode: RuntimeHostMode = detectHostMode()
  let hostWindow: BrowserWindow | null = null
  let displayListener: (() => void) | null = null

  function offscreenCandidates(width: number, height: number): Array<{ x: number; y: number }> {
    let minLeft = Number.POSITIVE_INFINITY
    let minTop = Number.POSITIVE_INFINITY
    let maxRight = Number.NEGATIVE_INFINITY
    let maxBottom = Number.NEGATIVE_INFINITY
    for (const display of screen.getAllDisplays()) {
      const bounds = display.workArea
      minLeft = Math.min(minLeft, bounds.x)
      minTop = Math.min(minTop, bounds.y)
      maxRight = Math.max(maxRight, bounds.x + bounds.width)
      maxBottom = Math.max(maxBottom, bounds.y + bounds.height)
    }
    return [
      { x: maxRight + 200, y: maxBottom + 200 - height },
      { x: minLeft - width - 200, y: minTop - height - 200 },
    ]
  }

  function intersectsAnyDisplay(x: number, y: number, width: number, height: number): boolean {
    return screen.getAllDisplays().some((display) => {
      const bounds = display.workArea
      return x < bounds.x + bounds.width && x + width > bounds.x && y < bounds.y + bounds.height && y + height > bounds.y
    })
  }

  function ensurePosition(win: BrowserWindow): void {
    if (mode !== 'offscreen' || win.isDestroyed()) return
    // 按窗口实际内容尺寸定位：单标签视口可能大于全局设置（宿主会被撑大）。
    let width = deps.getViewport().width
    let height = deps.getViewport().height
    try {
      const [contentWidth, contentHeight] = win.getContentSize()
      if (contentWidth > 0 && contentHeight > 0) {
        width = contentWidth
        height = contentHeight
      }
    } catch {
      // 读取失败时退回全局视口尺寸。
    }
    try {
      for (const position of offscreenCandidates(width, height)) {
        win.setPosition(position.x, position.y)
        const [x, y] = win.getPosition()
        if (!intersectsAnyDisplay(x, y, width, height)) return
      }
    } catch {
      // 平台可能拒绝屏幕外定位：健康数据会暴露可见性问题。
    }
  }

  function ensureHost(): BrowserWindow | null {
    if (hostWindow && !hostWindow.isDestroyed()) {
      if (mode === 'offscreen' && !hostWindow.isVisible()) {
        ensurePosition(hostWindow)
        hostWindow.showInactive()
      }
      return hostWindow
    }
    try {
      const viewport = deps.getViewport()
      const [position] = offscreenCandidates(viewport.width, viewport.height)
      const win = new BrowserWindow({
        width: viewport.width,
        height: viewport.height,
        x: position.x,
        y: position.y,
        show: false,
        frame: false,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        hasShadow: false,
        backgroundColor: '#09090b',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      })
      win.setMenuBarVisibility(false)
      win.webContents.setBackgroundThrottling(false)
      // 宿主不属于应用窗口台账：单实例、托盘菜单、激活时重建主窗口等判定都不应把它算进去。
      ;(win as unknown as { __wbRuntimeHost?: boolean }).__wbRuntimeHost = true
      win.on('closed', () => {
        if (hostWindow === win) hostWindow = null
        // 宿主内的视图随窗口销毁；仍展示在主窗口的视图保留引用，等下一次 park/present。
        for (const tabId of hosted) views.delete(tabId)
        hosted.clear()
        parentWindow.clear()
      })
      void win.loadURL('about:blank').catch(() => undefined)
      hostWindow = win
      if (mode === 'offscreen') {
        ensurePosition(win)
        win.showInactive()
      }
      if (!displayListener) {
        displayListener = () => {
          if (hostWindow && !hostWindow.isDestroyed()) ensurePosition(hostWindow)
        }
        screen.on('display-metrics-changed', displayListener)
        screen.on('display-added', displayListener)
        screen.on('display-removed', displayListener)
      }
      return win
    } catch {
      return null
    }
  }

  function detachFromParent(tabId: string): void {
    const parent = parentWindow.get(tabId)
    if (!parent || parent.isDestroyed()) return
    const entry = views.get(tabId)
    if (!entry) return
    try {
      parent.contentView.removeChildView(entry.view)
    } catch {
      // 父窗口已销毁 / 视图不属于它。
    }
  }

  function applyFixedBounds(tabId: string): void {
    const entry = views.get(tabId)
    if (!entry) return
    const bounds = viewportBounds(entry.viewport)
    try {
      entry.view.setBounds(bounds)
    } catch {
      // 视图已销毁。
    }
  }

  function setThrottling(tabId: string, enabled: boolean): void {
    const wc = views.get(tabId)?.view.webContents
    if (!wc || wc.isDestroyed()) return
    try {
      wc.setBackgroundThrottling(enabled)
    } catch {
      // 旧内核忽略。
    }
  }

  function isHostedTab(tabId: string): boolean {
    return hosted.has(tabId)
  }

  /** 运行视口可能随设置变化（只影响新标签）：宿主窗口需容纳最大的那个，避免视图被裁切。 */
  function fitHostToViewport(win: BrowserWindow, viewport: BrowserRuntimeViewport): void {
    try {
      const [width, height] = win.getContentSize()
      if (viewport.width <= width && viewport.height <= height) return
      win.setContentSize(Math.max(width, viewport.width), Math.max(height, viewport.height))
    } catch {
      // 窗口已销毁。
    }
  }

  /** Agent 视图创建后落到宿主：固定视口、可见、关闭节流。视口按标签独立（缺省用全局设置）。 */
  function adopt(tabId: string, view: WebContentsView, viewportOverride?: BrowserRuntimeViewport): boolean {
    const win = ensureHost()
    if (!win) return false
    const viewport = { ...(viewportOverride ?? deps.getViewport()) }
    fitHostToViewport(win, viewport)
    ensurePosition(win)
    views.set(tabId, { view, viewport })
    hosted.add(tabId)
    try {
      win.contentView.addChildView(view)
    } catch {
      return false
    }
    parentWindow.set(tabId, win)
    applyFixedBounds(tabId)
    try {
      view.setVisible(true)
    } catch {
      // 视图已销毁。
    }
    setThrottling(tabId, false)
    return true
  }

  /** 面板展示：把同一视图搬进主窗口，按面板矩形显示。 */
  function present(tabId: string, win: BrowserWindow, bounds: { x: number; y: number; width: number; height: number }): boolean {
    const entry = views.get(tabId)
    if (!entry || win.isDestroyed()) return false
    detachFromParent(tabId)
    try {
      win.contentView.addChildView(entry.view)
    } catch {
      return false
    }
    parentWindow.set(tabId, win)
    hosted.delete(tabId)
    setThrottling(tabId, true)
    try {
      entry.view.setBounds(bounds)
      entry.view.setVisible(true)
    } catch {
      return false
    }
    return true
  }

  /** 收起/切走/最小化：恢复固定视口并搬回宿主。 */
  function park(tabId: string): boolean {
    const entry = views.get(tabId)
    if (!entry) return false
    const win = ensureHost()
    if (!win) return false
    detachFromParent(tabId)
    try {
      win.contentView.addChildView(entry.view)
    } catch {
      return false
    }
    parentWindow.set(tabId, win)
    hosted.add(tabId)
    applyFixedBounds(tabId)
    try {
      entry.view.setVisible(true)
    } catch {
      // 忽略。
    }
    setThrottling(tabId, false)
    return true
  }

  /**
   * 运行中改某个标签自己的视口（Agent 工具 / 面板层调用）。
   * 宿主上的视图立刻落到新固定视口；正在主窗口展示的视图由下次 park 生效。
   */
  function setViewport(tabId: string, viewport: BrowserRuntimeViewport): boolean {
    const entry = views.get(tabId)
    if (!entry) return false
    entry.viewport = { ...viewport }
    const win = hostWindow
    if (win && !win.isDestroyed()) {
      fitHostToViewport(win, entry.viewport)
      ensurePosition(win)
    }
    if (hosted.has(tabId)) applyFixedBounds(tabId)
    return true
  }

  function parkAll(): void {
    for (const tabId of views.keys()) park(tabId)
  }

  function detach(tabId: string): void {
    detachFromParent(tabId)
    views.delete(tabId)
    hosted.delete(tabId)
    parentWindow.delete(tabId)
  }

  function ensureVisible(tabId: string): boolean {
    const entry = views.get(tabId)
    if (!entry) return false
    try {
      entry.view.setVisible(true)
    } catch {
      return false
    }
    if (hosted.has(tabId)) {
      const win = ensureHost()
      if (win && mode === 'offscreen' && !win.isVisible()) win.showInactive()
    }
    return true
  }

  function hostAvailable(): boolean {
    return Boolean(hostWindow && !hostWindow.isDestroyed())
  }

  function executionStateOf(tabId: string): BrowserPageExecutionState {
    return deps.getPageExecutionState?.(tabId) ?? 'idle'
  }

  async function measure(tabId: string): Promise<LocalAgentBrowserTabHealth> {
    const entry = views.get(tabId)
    if (!entry) throw new RuntimeHostError('PAGE_CLOSED', 'The tab view is not attached.')
    const wc = entry.view.webContents
    const throttling = typeof (wc as unknown as { getBackgroundThrottling?: () => boolean }).getBackgroundThrottling === 'function' ? (wc as unknown as { getBackgroundThrottling: () => boolean }).getBackgroundThrottling() : !hosted.has(tabId)
    return measureViewHealth({
      view: entry.view,
      webContents: wc,
      hostAvailable: hostAvailable() || !hosted.has(tabId),
      hostMode: mode,
      pageExecutionState: executionStateOf(tabId),
      throttlingEnabled: throttling,
    })
  }

  /** 工具执行前的健康闸：宿主可用、视口非零；零视口先尝试恢复一次。 */
  async function ensureRunnable(tabId: string): Promise<LocalAgentBrowserTabHealth> {
    const entry = views.get(tabId)
    if (!entry) throw new RuntimeHostError('PAGE_CLOSED', 'The tab view is not attached.')
    if (!hostAvailable() && !ensureHost()) throw new RuntimeHostError('HOST_UNAVAILABLE', 'The browser runtime host is unavailable.')
    let health = await measure(tabId)
    if (!isZeroViewport(health)) return health
    park(tabId)
    ensureVisible(tabId)
    await new Promise((resolve) => setTimeout(resolve, 60))
    health = await measure(tabId)
    if (isZeroViewport(health)) {
      throw new RuntimeHostError('PAGE_VIEWPORT_UNAVAILABLE', `The Agent tab has a zero viewport (${health.viewportWidth}×${health.viewportHeight}).`, health)
    }
    return health
  }

  function recover(): void {
    if (!hostWindow || hostWindow.isDestroyed()) return
    ensurePosition(hostWindow)
    if (mode === 'offscreen' && !hostWindow.isVisible()) hostWindow.showInactive()
    for (const tabId of hosted) ensureVisible(tabId)
  }

  function shutdown(): void {
    if (displayListener) {
      screen.removeListener('display-metrics-changed', displayListener)
      screen.removeListener('display-added', displayListener)
      screen.removeListener('display-removed', displayListener)
      displayListener = null
    }
    views.clear()
    hosted.clear()
    parentWindow.clear()
    const win = hostWindow
    hostWindow = null
    if (win && !win.isDestroyed()) win.destroy()
  }

  return {
    mode,
    ensureHost,
    adopt,
    present,
    park,
    parkAll,
    setViewport,
    detach,
    ensureVisible,
    isHosted: isHostedTab,
    hostAvailable,
    hostWindow: () => hostWindow,
    measure,
    ensureRunnable,
    recover,
    shutdown,
  }
}

export type BrowserRuntimeHost = ReturnType<typeof createBrowserRuntimeHost>
