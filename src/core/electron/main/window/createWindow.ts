import { BrowserWindow, clipboard, nativeTheme, type WebContents, type WebFrameMain } from 'electron'
import { join } from 'path'
import type { AppConfig } from '../../../shared/types'
import { resolveAppResourcePath } from '../app-resource-path'
import { IPC } from '../ipc'
import { bridgeWindowFullscreen } from './windowFullscreen'

export type ThemeMode = AppConfig['theme']

/**
 * 读预览访客的当前选区。普通页面文字与 contenteditable 走 Selection；
 * input/textarea 的选区不进 Selection，单独读 selectionStart/End。
 */
const PREVIEW_SELECTION_SCRIPT = `(() => {
  const active = document.activeElement
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
    const start = active.selectionStart
    const end = active.selectionEnd
    if (typeof start === 'number' && typeof end === 'number' && end > start) return active.value.slice(start, end)
    return ''
  }
  return window.getSelection() ? window.getSelection().toString() : ''
})()`

/** 逐帧读选区：选区可能在预览页内嵌的 iframe 里，主帧读不到就换下一帧。 */
async function readPreviewSelection(guest: WebContents): Promise<string> {
  let frames: WebFrameMain[]
  try {
    frames = guest.mainFrame.framesInSubtree
  } catch {
    return ''
  }
  for (const frame of frames) {
    try {
      const text = await frame.executeJavaScript(PREVIEW_SELECTION_SCRIPT)
      if (typeof text === 'string' && text) return text
    } catch {
      // 帧已销毁或暂不响应：继续找下一帧。
    }
  }
  return ''
}

export function resolveEffectiveTheme(theme: ThemeMode, shouldUseDarkColors: boolean): 'light' | 'dark' {
  if (theme === 'system') {
    return shouldUseDarkColors ? 'dark' : 'light'
  }
  return theme
}

export function getWindowBackgroundColor(theme: ThemeMode, shouldUseDarkColors: boolean): string {
  return resolveEffectiveTheme(theme, shouldUseDarkColors) === 'dark' ? '#09090b' : '#f5f7fb'
}

export function applyWindowBackground(mainWindow: BrowserWindow | null, theme: ThemeMode, shouldUseDarkColors: boolean): void {
  if (!mainWindow) return
  mainWindow.setBackgroundColor(getWindowBackgroundColor(theme, shouldUseDarkColors))
}

/**
 * 应用主题 → Chromium 原生主题源。
 *
 * webview 访客（内置浏览器面板、Agent 浏览器）看不到宿主 renderer 的 data-theme，
 * 只认 prefers-color-scheme；把 themeSource 对齐配置后，页面会跟着应用一起变深/变浅，
 * 而不是盲从操作系统。theme 取值与 ThemeSource 同构，直接透传（system 仍然跟随系统）。
 */
export function applyNativeThemeSource(theme: ThemeMode): void {
  if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme
}

interface CreateWindowOptions {
  theme: ThemeMode
  shouldUseDarkColors: boolean
  showOnReady?: boolean
  onToggleViewMode: () => void
  onFocusSearch: () => void
  onWindowStateChange: (isMaximized: boolean) => void
  onClosed: () => void
}

export function createWindow(options: CreateWindowOptions): BrowserWindow {
  const { theme, shouldUseDarkColors, showOnReady = true, onToggleViewMode, onFocusSearch, onWindowStateChange, onClosed } = options

  const windowIcon = resolveAppResourcePath('icon', 'Y.ico')

  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: getWindowBackgroundColor(theme, shouldUseDarkColors),
    icon: windowIcon,
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // HTML file previews run in a guest renderer, so an untrusted page cannot
      // block or crash the IDE renderer that hosts the workspace.
      webviewTag: true,
    },
    show: false,
  })

  mainWindow.setMenuBarVisibility(false)
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const src = typeof params.src === 'string' ? params.src : ''
    // webview 现在只服务项目 HTML 预览（yyc-workbench://）；内置浏览器已迁到 WebContentsView，
    // 不再允许 renderer 通过 webview 挂载任意 http(s) 站点。
    const isAppPreview = src.startsWith('yyc-workbench://')
    if (!isAppPreview) {
      event.preventDefault()
      return
    }

    // The guest preload only relays right-drag gesture and shortcut messages to
    // its host. It does not expose Electron APIs to the loaded page.
    webPreferences.preload = join(__dirname, '../preload/guestRelay.js')
    webPreferences.contextIsolation = true
    webPreferences.nodeIntegration = false
    webPreferences.sandbox = true
  })

  // 预览访客聚焦时，Ctrl/Cmd+C 会被应用菜单的复制角色先吃掉，访客页面收不到、剪贴板为空。
  // 这里在宿主侧接管：读访客选区后由主进程写剪贴板（不依赖窗口焦点）。
  const previewGuests = new Set<WebContents>()
  mainWindow.webContents.on('did-attach-webview', (_event, guestContents) => {
    previewGuests.add(guestContents)
    guestContents.once('destroyed', () => previewGuests.delete(guestContents))
  })
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return
    if (!(input.control || input.meta) || input.shift || input.alt) return
    if (input.key.toLowerCase() !== 'c') return
    const focusedGuest = Array.from(previewGuests).find((guest) => !guest.isDestroyed() && guest.isFocused())
    if (!focusedGuest) return
    event.preventDefault()
    void readPreviewSelection(focusedGuest).then((text) => {
      if (text) clipboard.writeText(text)
    })
  })
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return

    const key = input.key.toLowerCase()
    const hasPrimaryModifier = input.control || input.meta
    const isCtrlTab = key === 'tab' && hasPrimaryModifier && !input.shift && !input.alt
    const isCtrlShiftF = key === 'f' && hasPrimaryModifier && input.shift && !input.alt
    const isCtrlAltF = key === 'f' && hasPrimaryModifier && input.alt && !input.shift

    if (isCtrlTab) {
      event.preventDefault()
      onToggleViewMode()
      return
    }

    if (!isCtrlShiftF && !isCtrlAltF) return
    event.preventDefault()
    onFocusSearch()
  })

  mainWindow.on('maximize', () => {
    onWindowStateChange(true)
  })
  mainWindow.on('unmaximize', () => {
    onWindowStateChange(false)
  })
  // 内置浏览器面板的全屏：窗口进系统全屏，面板铺满窗口并保留自己的头部。
  bridgeWindowFullscreen(mainWindow)
  mainWindow.on('ready-to-show', () => {
    if (!showOnReady) return
    // ready-to-show 在冷启动无交互时可能延迟到页面真正合成才触发，甚至二次触发。
    // 窗口已经可见时再 show() 会把焦点从别的窗口（如独立浏览器卡片窗）抢回来，
    // 导致卡片窗刚加载完就被主窗口盖住。只在首次（尚未显示）时 show。
    if (mainWindow.isVisible()) return
    mainWindow.show()
  })
  mainWindow.on('closed', onClosed)

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return mainWindow
}
