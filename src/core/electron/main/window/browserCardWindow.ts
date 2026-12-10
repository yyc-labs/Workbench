import { join } from 'node:path'
import { BrowserWindow, type Rectangle, screen } from 'electron'
import type { BrowserPanelCardStateEvent, BrowserPanelGuestRect } from '../../../shared/browserPanel/types'
import { resolveAppResourcePath } from '../app-resource-path'
import { IPC } from '../ipc'
import { getWindowBackgroundColor, type ThemeMode } from './createWindow'
import { bridgeWindowFullscreen } from './windowFullscreen'

/**
 * 顶层浏览器卡片窗（固定快捷键 Ctrl+Alt+Win+Space / ⌃⌥⌘Space）。
 *
 * 与应用内 Ctrl+B 面板是**同一份**浏览器：标签、登录态、WebContentsView 都由
 * browser-panel-service 持有，这里只是把视图搬进一个独立置顶窗（host = 'card'）。
 * 窗口按需创建、收起只 hide 不销毁（销毁会连同 WebContentsView 一起回收），
 * 真正的销毁只发生在退出或主窗口销毁时。
 */

export const BROWSER_CARD_WINDOW_WIDTH = 1080
export const BROWSER_CARD_WINDOW_HEIGHT = 760
const BROWSER_CARD_WINDOW_MIN_WIDTH = 240
const BROWSER_CARD_WINDOW_MIN_HEIGHT = 400
const BROWSER_CARD_WINDOW_MARGIN = 24

export interface BrowserCardWindowDeps {
  getTheme: () => { theme: ThemeMode; shouldUseDarkColors: boolean }
  broadcast: (channel: string, payload: unknown) => void
  isQuitting: () => boolean
  /** 收起时把挂在该窗口上的视图收回（渲染窗口可能错过隐藏消息，主进程兜底）。 */
  onWindowHidden: (win: BrowserWindow) => void
  onWindowClosed: (win: BrowserWindow) => void
}

function clampBoundsToDisplays(bounds: Rectangle): Rectangle {
  const area = screen.getDisplayMatching(bounds).workArea
  const width = Math.min(Math.max(bounds.width, BROWSER_CARD_WINDOW_MIN_WIDTH), area.width)
  const height = Math.min(Math.max(bounds.height, BROWSER_CARD_WINDOW_MIN_HEIGHT), area.height)
  return {
    x: Math.min(Math.max(bounds.x, area.x), area.x + area.width - width),
    y: Math.min(Math.max(bounds.y, area.y), area.y + area.height - height),
    width,
    height,
  }
}

/** 首次唤起：落在鼠标所在显示器的工作区中央。 */
function defaultBounds(): Rectangle {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = Math.min(BROWSER_CARD_WINDOW_WIDTH, area.width - BROWSER_CARD_WINDOW_MARGIN)
  const height = Math.min(BROWSER_CARD_WINDOW_HEIGHT, area.height - BROWSER_CARD_WINDOW_MARGIN)
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
  }
}

export interface BrowserCardWindowController {
  isOpen: () => boolean
  show: () => void
  close: (options?: { restoreVisible?: boolean }) => void
  toggle: () => void
  /** 复位到鼠标所在显示器的工作区中央；只挪位置，保留用户调过的窗口大小。 */
  resetPosition: () => void
  destroy: () => void
  /** 渲染窗口从 localStorage 回灌的持久化矩形（仅在本会话还没移动过窗口时生效）。 */
  setStoredBounds: (bounds: BrowserPanelGuestRect | null) => void
}

export function createBrowserCardWindowController(deps: BrowserCardWindowDeps): BrowserCardWindowController {
  let cardWindow: BrowserWindow | null = null
  let lastBounds: Rectangle | null = null
  let storedBounds: Rectangle | null = null
  let persistTimer: ReturnType<typeof setTimeout> | null = null

  function broadcastState(payload: BrowserPanelCardStateEvent): void {
    deps.broadcast(IPC.BROWSER_PANEL_CARD_STATE, payload)
  }

  /** 位置/尺寸落 localStorage 的唯一出口：renderer 收到后写盘（主进程读不到 localStorage）。 */
  function broadcastBounds(win: BrowserWindow): void {
    if (win.isDestroyed()) return
    const bounds = win.getBounds()
    deps.broadcast(IPC.BROWSER_PANEL_CARD_BOUNDS, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } satisfies BrowserPanelGuestRect)
  }

  function flushBounds(win: BrowserWindow): void {
    if (persistTimer !== null) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    broadcastBounds(win)
  }

  function rememberBounds(win: BrowserWindow): void {
    // 系统全屏期间 getBounds() 是屏幕矩形：落盘会把「全屏后的尺寸」写成下次唤起的大小，
    // 退出全屏时窗口自己会回到原矩形，不必也不该在这里记。
    if (win.isDestroyed() || !win.isVisible() || win.isFullScreen()) return
    lastBounds = win.getBounds()
    // 拖动/缩放会连发事件：合并成一次写盘，松手后再落。
    if (persistTimer !== null) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = null
      broadcastBounds(win)
    }, 250)
  }

  function setStoredBounds(bounds: BrowserPanelGuestRect | null): void {
    if (!bounds) return
    if (![bounds.x, bounds.y, bounds.width, bounds.height].every((value) => Number.isFinite(value))) return
    if (bounds.width <= 0 || bounds.height <= 0) return
    storedBounds = { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) }
  }

  function ensureWindow(): BrowserWindow {
    if (cardWindow && !cardWindow.isDestroyed()) return cardWindow
    const restored = lastBounds ?? storedBounds
    const bounds = restored ? clampBoundsToDisplays(restored) : defaultBounds()
    const { theme, shouldUseDarkColors } = deps.getTheme()
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: BROWSER_CARD_WINDOW_MIN_WIDTH,
      minHeight: BROWSER_CARD_WINDOW_MIN_HEIGHT,
      show: false,
      frame: false,
      skipTaskbar: true,
      resizable: true,
      movable: true,
      minimizable: false,
      maximizable: false,
      // 面板的「全屏查看」在卡片窗里就是窗口自己进系统全屏（连任务栏一起盖住）。
      fullscreenable: true,
      hasShadow: true,
      roundedCorners: true,
      title: 'Workbench',
      icon: resolveAppResourcePath('icon', 'Y.ico'),
      backgroundColor: getWindowBackgroundColor(theme, shouldUseDarkColors),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    })
    win.setMenuBarVisibility(false)
    win.setAlwaysOnTop(true, 'pop-up-menu')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.webContents.setZoomFactor(1)
    bridgeWindowFullscreen(win)

    win.on('close', (event) => {
      // 收起 ≠ 关闭：销毁窗口会连同一批 WebContentsView 一起回收；退出流程放行。
      if (deps.isQuitting()) return
      event.preventDefault()
      hide()
    })
    win.on('move', () => rememberBounds(win))
    win.on('resize', () => rememberBounds(win))
    win.on('closed', () => {
      if (persistTimer !== null) {
        clearTimeout(persistTimer)
        persistTimer = null
      }
      if (cardWindow === win) cardWindow = null
      deps.onWindowClosed(win)
    })

    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}#browser-card`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'browser-card' })
    }
    cardWindow = win
    return win
  }

  function isOpen(): boolean {
    return Boolean(cardWindow && !cardWindow.isDestroyed() && cardWindow.isVisible())
  }

  function show(): void {
    const win = ensureWindow()
    if (win.isMinimized()) win.restore()
    win.setAlwaysOnTop(true, 'pop-up-menu')
    win.show()
    win.focus()
    // 主窗口收到后让位：把应用内面板收起来，浏览器视图由卡片窗接管。
    broadcastState({ open: true })
  }

  function hide(options: { restoreVisible?: boolean } = {}): void {
    const win = cardWindow
    if (!win || win.isDestroyed() || !win.isVisible()) return
    // 收起前先退出系统全屏：下次唤起应回到用户调好的卡片大小，而不是又铺满整屏。
    // 退出全屏会把 bounds 恢复成进入前的矩形，所以要在 setFullScreen 之后再读。
    if (win.isFullScreen()) win.setFullScreen(false)
    lastBounds = win.getBounds()
    // 收起前把最后位置写盘，避免收起后短时间内退出丢掉这一笔。
    flushBounds(win)
    win.hide()
    deps.onWindowHidden(win)
    broadcastState({ open: false, ...(options.restoreVisible ? { restoreVisible: true } : {}) })
  }

  function close(options: { restoreVisible?: boolean } = {}): void {
    hide(options)
  }

  function toggle(): void {
    if (isOpen()) close()
    else show()
  }

  function resetPosition(): void {
    const win = cardWindow
    if (!win || win.isDestroyed() || !win.isVisible()) return
    // 全屏时位置由系统接管，挪窗口没有意义：先让用户退出全屏再复位。
    if (win.isFullScreen()) return
    // 用当前尺寸回位：复位的是「拖丢的位置」，不替用户改他调过的大小。
    const current = win.getBounds()
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width = Math.min(current.width, area.width)
    const height = Math.min(current.height, area.height)
    const bounds: Rectangle = {
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height,
    }
    win.setBounds(bounds)
    lastBounds = bounds
    // 立刻写盘，不等 move/resize 的防抖：下一次唤起也停在复位后的位置。
    flushBounds(win)
  }

  function destroy(): void {
    const win = cardWindow
    if (win && !win.isDestroyed()) win.destroy()
  }

  return { isOpen, show, close, toggle, resetPosition, destroy, setStoredBounds }
}
