import { join } from 'node:path'
import { BrowserWindow, type Rectangle, screen } from 'electron'
import type { BrowserPanelCardDisplayState, BrowserPanelCardStateEvent, BrowserPanelGuestRect } from '../../../shared/browserPanel/types'
import { resolveAppResourcePath } from '../app-resource-path'
import { applyManagedWebviewAttach, consumeManagedWebviewGuest } from '../browser-panel/webview-guest-policy'
import { IPC } from '../ipc'
import { getWindowBackgroundColor, type ThemeMode } from './createWindow'
import { bridgeWindowFullscreen } from './windowFullscreen'

/**
 * 顶层浏览器卡片窗（固定快捷键 Ctrl+Alt+Win+Space / ⌃⌥⌘Space）。
 *
 * 与应用内 Ctrl+B 面板是**同一份**浏览器：标签、登录态、WebContentsView 都由
 * browser-panel-service 持有，这里只是把视图搬进一个独立窗口（host = 'card'）。
 * 窗口有两档：置顶卡片（常驻最前、不进任务栏）与普通窗口（可被盖住、进任务栏），
 * 由头部图钉与全局快捷键切换。窗口按需创建、收起只 hide 不销毁（销毁会连同
 * WebContentsView 一起回收），真正的销毁只发生在退出或主窗口销毁时。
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
  /** 窗口回到前台后把键盘焦点交回网页视图，避免输入框看似聚焦却要先点一下窗口才能打字。 */
  onContentFocus: (win: BrowserWindow) => void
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

export interface BrowserCardWindowShowOptions {
  /** 显式指定的档位：只影响本次（以及本会话后续）唤起，不写回持久化的置顶档。 */
  pinned?: boolean
  /** 内容区目标尺寸：按 Agent 视口 1:1 展示时由渲染层传入（含面板头部）。 */
  width?: number
  height?: number
}

export interface BrowserCardWindowController {
  isOpen: () => boolean
  show: (options?: BrowserCardWindowShowOptions) => void
  /** 网页视图真正可见后再揭开窗口，避免先露出空窗口再填页面（打开瞬间“闪一下”）。 */
  reveal: () => void
  close: (options?: { restoreVisible?: boolean }) => void
  toggle: () => void
  /** 当前是否置顶档（false = 普通窗口：可被别的窗口盖住、进任务栏）。 */
  isPinned: () => boolean
  setPinned: (pinned: boolean) => void
  togglePinned: () => void
  /** 复位到鼠标所在显示器的工作区中央；只挪位置，保留用户调过的窗口大小。 */
  resetPosition: () => void
  destroy: () => void
  /** 渲染层上报「只看网页」档切换（同步落盘，重启后恢复）。 */
  setImmersive: (immersive: boolean) => void
  /** 当前会话显示档（渲染层重载后对齐状态）。 */
  getSessionViewState: () => { fullscreen: boolean; immersive: boolean }
  /** 卡片窗最大化/还原：全屏时只切「退出全屏后是否最大化」，不离开全屏。 */
  toggleMaximized: () => boolean
  /** 卡片窗逻辑最大化状态（全屏下反映退出全屏后的目标状态）。 */
  isMaximized: () => boolean
  /** 卡片窗全屏切换：退出全屏时在同一同步调用栈落地全屏里点过的最大化，避免尺寸跳变。 */
  setFullscreen: (win: BrowserWindow, next: boolean) => boolean | undefined
  /** 渲染窗口从 localStorage 回灌的持久化矩形（仅在本会话还没移动过窗口时生效）。 */
  setStoredBounds: (bounds: BrowserPanelGuestRect | null) => void
  /** 渲染窗口从 localStorage 回灌的置顶档（仅在本会话还没切过档时生效）。 */
  setStoredPinned: (pinned: boolean) => void
  /** 渲染窗口从 localStorage 回灌的卡片显示状态（最大化 / 全屏 / 只看网页）。 */
  setStoredDisplayState: (state: BrowserPanelCardDisplayState) => void
}

export function createBrowserCardWindowController(deps: BrowserCardWindowDeps): BrowserCardWindowController {
  let cardWindow: BrowserWindow | null = null
  let lastBounds: Rectangle | null = null
  let storedBounds: Rectangle | null = null
  // 卡片窗收起/重启后要复用的显示状态：最大化、窗口全屏（全屏查看）与「只看网页」档。
  // 主进程维护并广播给渲染层写 localStorage，重启时再由主窗口渲染层回灌。
  let lastMaximized = false
  let lastFullscreen = false
  let lastImmersive = false
  // 本会话一旦创建过卡片窗（或改过状态），运行时状态就以 live 为准，启动回灌不再覆盖。
  let displayStateDirty = false
  // 本会话切过档就以 live 为准；回灌值只在窗口还没被用户接管时生效。
  let livePinned: boolean | null = null
  let storedPinned: boolean | null = null
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  // 打开时先透明显示、等网页视图就位再揭开；revealTimer 是视图迟迟不来时的兜底。
  let revealTimer: ReturnType<typeof setTimeout> | null = null
  // 会话记忆里带下来的全屏档：等 reveal() 揭开那一刻再进全屏，避免透明阶段被系统全屏过渡打乱。
  let pendingFullscreenReveal = false
  // 收起中：此时窗口自己发出的 unmaximize / leave-full-screen 事件不能改写会话记忆。
  let hiding = false
  // 退出全屏的同步过渡窗口：Windows 会先还原成进全屏前的矩形，期间发出的
  // maximize / unmaximize / resize 不能改写逻辑最大化状态或把中间矩形写盘。
  let exitingFullscreen = false
  // setOpacity(0) 在 Windows 上可能让窗口失去置顶/前台状态；揭开那一次要重新抬前。
  // IPC 每 700ms 的 bounds 自愈也会调 reveal，用这个标志保证“抬前”只做一次，避免反复抢焦点。
  let revealed = false

  function resolvePinned(): boolean {
    return livePinned ?? storedPinned ?? true
  }

  /** 置顶档 = 顶层卡片；普通档 = 能被别的窗口盖住、进任务栏、不跨虚拟桌面。 */
  function applyWindowMode(win: BrowserWindow, pinnedOverride?: boolean): void {
    if (win.isDestroyed()) return
    if (pinnedOverride ?? resolvePinned()) {
      win.setAlwaysOnTop(true, 'pop-up-menu')
      win.setSkipTaskbar(true)
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      return
    }
    win.setAlwaysOnTop(false)
    win.setSkipTaskbar(false)
    win.setVisibleOnAllWorkspaces(false)
    // 普通档是常规桌面窗口：矩形必须落回工作区内，不能压到任务栏。
    clampWindowIntoWorkArea(win)
  }

  /**
   * 普通档（不置顶）下把窗口整个收进显示器工作区：置顶时允许浮在任务栏上，
   * 一旦成为常规窗口就得让出任务栏（缩小不了就上移/左移）。
   */
  function clampWindowIntoWorkArea(win: BrowserWindow): void {
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized() || win.isMaximized()) return
    const current = win.getBounds()
    const area = screen.getDisplayMatching(current).workArea
    const width = Math.min(current.width, area.width)
    const height = Math.min(current.height, area.height)
    const rect: Rectangle = {
      x: Math.min(Math.max(current.x, area.x), area.x + area.width - width),
      y: Math.min(Math.max(current.y, area.y), area.y + area.height - height),
      width,
      height,
    }
    if (rect.x === current.x && rect.y === current.y && rect.width === current.width && rect.height === current.height) return
    win.setBounds(rect)
    lastBounds = rect
    // 收回来的位置立刻落盘，下次唤起不会再停在任务栏上。
    flushBounds(win, rect)
  }

  function broadcastState(payload: BrowserPanelCardStateEvent): void {
    deps.broadcast(IPC.BROWSER_PANEL_CARD_STATE, payload)
  }

  /** 显示状态落盘的唯一出口：renderer 收到后写 localStorage（主进程读不到 localStorage）。 */
  function broadcastDisplayState(): void {
    displayStateDirty = true
    deps.broadcast(IPC.BROWSER_PANEL_CARD_DISPLAY_STATE, {
      maximized: lastMaximized,
      fullscreen: lastFullscreen,
      immersive: lastFullscreen && lastImmersive,
    } satisfies BrowserPanelCardDisplayState)
  }

  /** 位置/尺寸落 localStorage 的唯一出口：renderer 收到后写盘（主进程读不到 localStorage）。 */
  function broadcastBounds(win: BrowserWindow, rect?: Rectangle): void {
    if (win.isDestroyed()) return
    const bounds = rect ?? win.getBounds()
    deps.broadcast(IPC.BROWSER_PANEL_CARD_BOUNDS, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } satisfies BrowserPanelGuestRect)
  }

  function flushBounds(win: BrowserWindow, rect?: Rectangle): void {
    if (persistTimer !== null) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    broadcastBounds(win, rect)
  }

  function rememberBounds(win: BrowserWindow): void {
    // 系统全屏期间 getBounds() 是屏幕矩形：落盘会把「全屏后的尺寸」写成下次唤起的大小，
    // 退出全屏时窗口自己会回到原矩形，不必也不该在这里记。最大化、最小化同理。
    if (exitingFullscreen || win.isDestroyed() || !win.isVisible() || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return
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
    displayStateDirty = true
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
      minimizable: true,
      maximizable: true,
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
        // 与用户标签的 <webview> 引擎共用同一套安全门禁（只允许 yyc-workbench:// 预览与受管 tab）。
        webviewTag: true,
      },
    })
    win.setMenuBarVisibility(false)
    win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
      applyManagedWebviewAttach(win.webContents, event, webPreferences, params)
    })
    win.webContents.on('did-attach-webview', (_event, guestContents) => {
      consumeManagedWebviewGuest(win.webContents, guestContents)
    })
    applyWindowMode(win)
    win.webContents.setZoomFactor(1)
    bridgeWindowFullscreen(win)
    // 头部最大化按钮只认窗口事件：真实状态由主进程推回本窗口，renderer 不自己记。
    // 全屏下 Electron 调 maximize()/unmaximize() 会直接退出全屏，所以全屏时「最大化」
    // 只是逻辑状态（lastMaximized），退出全屏时才真正落到窗口上；推送也统一用逻辑状态。
    const sendMaximized = (isMaximized: boolean) => {
      if (win.isDestroyed()) return
      win.webContents.send(IPC.WINDOW_STATE, { isMaximized })
    }
    win.on('maximize', () => {
      if (exitingFullscreen) {
        sendMaximized(lastMaximized)
        return
      }
      const inFullscreen = win.isFullScreen()
      if (!inFullscreen && !hiding && win.isVisible() && !lastMaximized) {
        lastMaximized = true
        broadcastDisplayState()
      }
      sendMaximized(inFullscreen ? lastMaximized : true)
    })
    win.on('unmaximize', () => {
      if (exitingFullscreen) {
        sendMaximized(lastMaximized)
        return
      }
      const inFullscreen = win.isFullScreen()
      if (!inFullscreen && !hiding && win.isVisible() && lastMaximized) {
        lastMaximized = false
        broadcastDisplayState()
      }
      sendMaximized(inFullscreen ? lastMaximized : false)
    })
    win.on('enter-full-screen', () => {
      if (hiding || lastFullscreen) return
      lastFullscreen = true
      broadcastDisplayState()
    })
    // 被别的窗口盖住后，用户直接点卡片窗（或任务栏/Alt+Tab）抬回前台时也要把焦点交回网页视图；
    // 快捷键路径的 reveal()/bringToFront() 之外，窗口自身获得焦点是另一条入口。
    win.on('focus', () => deps.onContentFocus(win))

    win.on('close', (event) => {
      // 收起 ≠ 关闭：销毁窗口会连同一批 WebContentsView 一起回收；退出流程放行。
      if (deps.isQuitting()) return
      event.preventDefault()
      hide()
    })
    win.on('move', () => rememberBounds(win))
    win.on('resize', () => rememberBounds(win))
    // 普通档拖完/缩完若伸进任务栏，松手即收回工作区（拖动过程中不打断，手感接近常规窗口）。
    const clampWhenUnpinned = () => {
      if (exitingFullscreen || resolvePinned()) return
      clampWindowIntoWorkArea(win)
    }
    win.on('moved', clampWhenUnpinned)
    win.on('resized', clampWhenUnpinned)
    // 全屏（F11 查看）退出后恢复的是进全屏前的矩形，普通档同样要落回工作区。
    // Electron 会按「进全屏前」的旧状态自动还原，但用户可能在全屏里点过最大化/还原，
    // 所以退出全屏后按会话记忆的 lastMaximized 同步校正一次（不能推迟到 setImmediate，
    // 否则会先露出非最大化窗口再放大，肉眼可见一次尺寸跳变）。
    win.on('leave-full-screen', () => {
      const restoreMaximized = lastMaximized
      if (hiding) return
      if (lastFullscreen || lastImmersive) {
        lastFullscreen = false
        lastImmersive = false
        broadcastDisplayState()
      }
      if (!win.isDestroyed() && !win.isFullScreen() && restoreMaximized !== win.isMaximized()) {
        if (restoreMaximized) win.maximize()
        else win.unmaximize()
      }
      if (lastMaximized !== restoreMaximized) {
        lastMaximized = restoreMaximized
        broadcastDisplayState()
      }
      clampWhenUnpinned()
    })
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
    // Windows 上最小化窗口 isVisible() 为 false：仍算开着（视图还在卡片窗名下）。
    return Boolean(cardWindow && !cardWindow.isDestroyed() && (cardWindow.isVisible() || cardWindow.isMinimized()))
  }

  /** 按内容尺寸把窗口摆到当前显示器：保持大致居中，并保证整窗在屏幕内。 */
  function resizeToContent(win: BrowserWindow, width: number, height: number): void {
    const bounds = win.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const nextWidth = Math.min(Math.max(Math.round(width), BROWSER_CARD_WINDOW_MIN_WIDTH), area.width)
    const nextHeight = Math.min(Math.max(Math.round(height), BROWSER_CARD_WINDOW_MIN_HEIGHT), area.height)
    const x = Math.min(Math.max(bounds.x + Math.round((bounds.width - nextWidth) / 2), area.x), area.x + area.width - nextWidth)
    const y = Math.min(Math.max(bounds.y + Math.round((bounds.height - nextHeight) / 2), area.y), area.y + area.height - nextHeight)
    win.setBounds({ x, y, width: nextWidth, height: nextHeight })
  }

  function show(options: BrowserCardWindowShowOptions = {}): void {
    hiding = false
    // 只在从隐藏状态重新唤起时套用上次的最大化记忆；窗口开着时尊重用户当前状态。
    const wasOpen = Boolean(cardWindow && !cardWindow.isDestroyed() && cardWindow.isVisible())
    const win = ensureWindow()
    if (win.isMinimized()) win.restore()
    if (options.pinned !== undefined) livePinned = options.pinned
    // 每次唤起都按当前档位重放一遍：收起期间被快捷键切过档也不会停在旧形态。
    applyWindowMode(win)
    const restoreMaximized = !wasOpen && lastMaximized
    const restoreFullscreen = !wasOpen && lastFullscreen
    if (!restoreMaximized && !restoreFullscreen && Number.isFinite(options.width) && Number.isFinite(options.height) && (options.width ?? 0) > 0 && (options.height ?? 0) > 0 && !win.isMaximized()) {
      resizeToContent(win, options.width as number, options.height as number)
    }
    // 先透明显示：给 renderer 一帧测量布局，但先不露出空窗口。网页视图真正可见后由
    // reveal() 揭开；这里留一个兜底，避免视图迟迟不来时窗口永远透明。
    if (revealTimer !== null) clearTimeout(revealTimer)
    revealed = false
    win.setOpacity(0)
    win.show()
    if (!wasOpen) {
      if (restoreMaximized) {
        if (!win.isMaximized()) win.maximize()
      } else if (win.isMaximized()) {
        win.unmaximize()
      }
    }
    pendingFullscreenReveal = restoreFullscreen
    // 不在透明阶段抢焦点：此时抢了也会被主窗口盖回，还会在揭开前造成一次层级抖动。
    // 统一等 reveal() 揭开窗口的那一刻再 applyWindowMode + moveTop + focus。
    // 主窗口收到后让位：把应用内面板收起来，浏览器视图由卡片窗接管。
    const fullscreenNow = restoreFullscreen || win.isFullScreen()
    broadcastState({ open: true, pinned: resolvePinned(), fullscreen: fullscreenNow, immersive: fullscreenNow && lastImmersive })
    revealTimer = setTimeout(() => {
      revealTimer = null
      reveal()
    }, 600)
  }

  function reveal(): void {
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
    const win = cardWindow
    if (!win || win.isDestroyed() || !win.isVisible()) return
    if (!revealed && pendingFullscreenReveal) {
      pendingFullscreenReveal = false
      if (!win.isFullScreen()) win.setFullScreen(true)
    }
    try {
      win.setOpacity(1)
    } catch {
      // 窗口正被销毁。
    }
    if (revealed) return
    revealed = true
    // 透明显示期间 Windows 可能把窗口降到主窗口之后、也可能丢掉置顶标记：
    // 揭开这一刻重新应用档位并抬到最前，之后 IPC 周期自愈再调 reveal 就不会抢焦点了。
    applyWindowMode(win)
    win.moveTop()
    win.focus()
    deps.onContentFocus(win)
  }

  function hide(options: { restoreVisible?: boolean } = {}): void {
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
    pendingFullscreenReveal = false
    revealed = false
    const win = cardWindow
    // Windows 上最小化窗口的 isVisible() 为 false：它仍是开着的（任务栏里还在），
    // 从任务栏缩略图点叉关闭最小化的卡片必须照常收起，不能误判成已隐藏直接跳过。
    if (!win || win.isDestroyed() || (!win.isVisible() && !win.isMinimized())) return
    hiding = true
    // 收起前先退出系统全屏：下次唤起按记忆里的全屏档恢复，普通档回到用户调好的卡片大小。
    // 退出全屏会把 bounds 恢复成进入前的矩形，所以要在 setFullScreen 之后再读。
    const wasFullscreen = win.isFullScreen()
    const fullscreenTargetMaximized = wasFullscreen ? lastMaximized : null
    if (wasFullscreen) win.setFullScreen(false)
    // 最大化同理：收起后回到用户调好的卡片大小，不把铺满屏幕的矩形写盘。
    // unmaximize 未必立刻生效，落盘用还原矩形（getNormalBounds）而不是当前矩形；
    // 最小化的窗口 getBounds() 是屏幕外坐标，同样只认还原矩形。
    // 全屏下的最大化只存在逻辑标记里，以 lastMaximized 为准。
    const wasMaximized = fullscreenTargetMaximized ?? win.isMaximized()
    const wasMinimized = win.isMinimized()
    lastFullscreen = wasFullscreen
    lastMaximized = wasMaximized
    if (!wasFullscreen) lastImmersive = false
    // 退出全屏时 Electron 可能按进全屏前的旧状态异步还原最大化：这里统一还原成普通窗口再记矩形。
    const actualMaximized = win.isMaximized()
    if (actualMaximized) win.unmaximize()
    lastBounds = wasMaximized || wasMinimized || actualMaximized ? win.getNormalBounds() : win.getBounds()
    // 收起前把最后位置写盘，避免收起后短时间内退出丢掉这一笔。
    flushBounds(win, lastBounds)
    win.hide()
    deps.onWindowHidden(win)
    broadcastDisplayState()
    broadcastState({ open: false, pinned: resolvePinned(), ...(options.restoreVisible ? { restoreVisible: true } : {}) })
  }

  function close(options: { restoreVisible?: boolean } = {}): void {
    hide(options)
  }

  /**
   * 窗口已打开、只是被别的窗口盖住 / 最小化 / 停在另一个桌面：直接抬回前台。
   * 视图本来就在屏幕上，不重走 show() 的「透明 → 等 renderer 出版 bounds → reveal」，
   * 否则等于把已经显示的页面又加载一遍（慢且会闪）。
   */
  function bringToFront(win: BrowserWindow): void {
    if (win.isMinimized()) win.restore()
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
    if (pendingFullscreenReveal) {
      pendingFullscreenReveal = false
      if (!win.isFullScreen()) win.setFullScreen(true)
    }
    revealed = true
    try {
      win.setOpacity(1)
    } catch {
      // 窗口正被销毁。
    }
    applyWindowMode(win)
    win.moveTop()
    win.focus()
    deps.onContentFocus(win)
  }

  function toggle(): void {
    const win = cardWindow
    // 最小化后 isVisible() 不可靠（Windows 上为 false），先按 isMinimized 判断：
    // 快捷键要先还原并抬前，不能当成「再点一次收起」。
    if (win && !win.isDestroyed() && win.isMinimized()) {
      bringToFront(win)
      return
    }
    if (isOpen() && win && !win.isDestroyed()) {
      // 可见但没聚焦（被主窗口盖住、或停在另一个虚拟桌面）：直接抬回前台即可，视图还在屏幕上。
      // 只有已经聚焦在卡片上时才当“再按一次收起”。
      if (!win.isFocused()) {
        bringToFront(win)
        return
      }
      close()
      return
    }
    show()
  }

  function isPinned(): boolean {
    return resolvePinned()
  }

  function setPinned(pinned: boolean): void {
    livePinned = pinned
    const win = cardWindow
    if (win && !win.isDestroyed()) applyWindowMode(win)
    // 窗口没开时也广播：只是记档位，下次唤起按新档位开窗，不顺手把窗口拉出来。
    broadcastState({ open: isOpen(), pinned })
  }

  function togglePinned(): void {
    setPinned(!resolvePinned())
  }

  function setStoredPinned(pinned: boolean): void {
    storedPinned = pinned
  }

  function resetPosition(): void {
    const win = cardWindow
    if (!win || win.isDestroyed() || !win.isVisible()) return
    // 全屏时位置由系统接管，挪窗口没有意义：先让用户退出全屏再复位。
    if (win.isFullScreen()) return
    // 最大化时先还原：复位的是「拖丢的位置」，用还原矩形回位，不替用户改他调过的大小。
    const wasMaximized = win.isMaximized()
    if (wasMaximized) win.unmaximize()
    const current = wasMaximized ? win.getNormalBounds() : win.getBounds()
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
    flushBounds(win, bounds)
  }

  function destroy(): void {
    if (revealTimer !== null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
    const win = cardWindow
    if (win && !win.isDestroyed()) win.destroy()
  }

  function setImmersive(immersive: boolean): void {
    const win = cardWindow
    // 只认窗口开着时渲染层的上报：收起后的清理回调不能盖掉上一次记住的档位。
    if (!win || win.isDestroyed() || !win.isVisible()) return
    if (lastImmersive === immersive) return
    lastImmersive = immersive
    broadcastDisplayState()
  }

  function setStoredDisplayState(state: BrowserPanelCardDisplayState): void {
    // 本会话已接管（卡片窗创建过 / 状态改过）就不再用启动回灌覆盖。
    if (displayStateDirty) return
    lastMaximized = state.maximized === true
    lastFullscreen = state.fullscreen === true
    lastImmersive = state.fullscreen === true && state.immersive === true
  }

  function getSessionViewState(): { fullscreen: boolean; immersive: boolean } {
    const win = cardWindow
    return {
      fullscreen: Boolean(win && !win.isDestroyed() && win.isFullScreen()),
      immersive: lastImmersive,
    }
  }

  function isMaximized(): boolean {
    const win = cardWindow
    if (!win || win.isDestroyed() || win.isFullScreen()) return lastMaximized
    return win.isMaximized()
  }

  function toggleMaximized(): boolean {
    const win = cardWindow
    if (!win || win.isDestroyed()) return lastMaximized
    if (win.isFullScreen()) {
      // 全屏里 Electron 的 maximize()/unmaximize() 都会退出全屏：只翻逻辑标记并推回图标状态，
      // 真正最大化等到退出全屏（leave-full-screen）时落地。
      lastMaximized = !lastMaximized
      win.webContents.send(IPC.WINDOW_STATE, { isMaximized: lastMaximized })
      broadcastDisplayState()
      return lastMaximized
    }
    const next = !win.isMaximized()
    if (next) win.maximize()
    else win.unmaximize()
    lastMaximized = next
    broadcastDisplayState()
    return next
  }

  function setFullscreen(win: BrowserWindow, next: boolean): boolean | undefined {
    if (!win || win.isDestroyed() || win !== cardWindow) return undefined
    if (win.isFullScreen() === next) return win.isFullScreen()
    if (next) {
      win.setFullScreen(true)
      return win.isFullScreen()
    }
    // Windows 上 setFullScreen(false) 会先把窗口还原成进全屏前的矩形（可能是非最大化），
    // 紧接着在同一个同步调用栈里 maximize()，避免下一轮事件循环才补最大化造成「先小后大」跳变。
    exitingFullscreen = true
    try {
      win.setFullScreen(false)
      if (lastMaximized && !win.isMaximized()) win.maximize()
      win.webContents.send(IPC.WINDOW_STATE, { isMaximized: lastMaximized })
    } finally {
      exitingFullscreen = false
    }
    return win.isFullScreen()
  }

  return { isOpen, show, reveal, close, toggle, isPinned, setPinned, togglePinned, resetPosition, destroy, setStoredBounds, setStoredPinned, setImmersive, getSessionViewState, toggleMaximized, isMaximized, setFullscreen, setStoredDisplayState }
}
