import { globalShortcut } from 'electron'

export const GLOBAL_HOME_SHORTCUT_ACCELERATOR = 'CommandOrControl+Alt+H'
export const GLOBAL_THEME_SHORTCUT_ACCELERATOR = 'CommandOrControl+Alt+L'
export const GLOBAL_TRANSCRIPT_CAPTURE_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+K'
export const GLOBAL_BROWSER_SCREENSHOT_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+S'
export const GLOBAL_YWORKBENCH_HELP_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+L'
/**
 * 顶层浏览器卡片：固定键，不进设置。Windows 为 Ctrl+Alt+Win+Space，macOS 为 ⌃⌥⌘Space。
 * globalShortcut 不支持「纯修饰键」组合，所以固定补一个主键 Space。
 */
export const GLOBAL_BROWSER_CARD_SHORTCUT_ACCELERATOR = 'Control+Alt+Super+Space'
/**
 * 顶层浏览器卡片复位：与唤起键同一组修饰键（Ctrl+Alt+Win+R / ⌃⌥⌘R）。
 * 卡片窗盖在网页上时键盘焦点通常在访客页里，所以必须走系统级注册；窗口没开时是空操作。
 */
export const GLOBAL_BROWSER_CARD_RESET_SHORTCUT_ACCELERATOR = 'Control+Alt+Super+R'
/**
 * 顶层浏览器卡片置顶档切换：同一组修饰键（Ctrl+Alt+Win+P / ⌃⌥⌘P）。
 * 卡片窗切到普通窗口档后会被别的窗口盖住，点不到头部图钉，所以必须走系统级注册；
 * 窗口没开时只记档位，不唤起。
 */
export const GLOBAL_BROWSER_CARD_PIN_SHORTCUT_ACCELERATOR = 'Control+Alt+Super+P'

function registerGlobalShortcut(accelerator: string, action: () => void): void {
  const registered = globalShortcut.register(accelerator, action)
  if (!registered) {
    console.warn(`[globalShortcut] failed to register ${accelerator}`)
  }
}

// 浮动终端开关不注册系统级 globalShortcut：改为 renderer 应用内 keydown 监听（见 AppGlobalEffects），
// 避免劫持系统级 Ctrl+J（浏览器等其他应用也在用）。

export function registerGlobalShortcuts(
  onHomeShortcut: () => void,
  onThemeShortcut: () => void,
  onTranscriptCaptureShortcut: () => void,
  onBrowserScreenshotShortcut: () => void,
  onYworkbenchHelpShortcut: () => void,
  onBrowserCardShortcut: () => void,
  onBrowserCardResetShortcut: () => void,
  onBrowserCardPinShortcut: () => void,
): void {
  registerGlobalShortcut(GLOBAL_HOME_SHORTCUT_ACCELERATOR, onHomeShortcut)
  registerGlobalShortcut(GLOBAL_THEME_SHORTCUT_ACCELERATOR, onThemeShortcut)
  registerGlobalShortcut(GLOBAL_TRANSCRIPT_CAPTURE_SHORTCUT_ACCELERATOR, onTranscriptCaptureShortcut)
  registerGlobalShortcut(GLOBAL_BROWSER_SCREENSHOT_SHORTCUT_ACCELERATOR, onBrowserScreenshotShortcut)
  registerGlobalShortcut(GLOBAL_YWORKBENCH_HELP_SHORTCUT_ACCELERATOR, onYworkbenchHelpShortcut)
  registerGlobalShortcut(GLOBAL_BROWSER_CARD_SHORTCUT_ACCELERATOR, onBrowserCardShortcut)
  registerGlobalShortcut(GLOBAL_BROWSER_CARD_RESET_SHORTCUT_ACCELERATOR, onBrowserCardResetShortcut)
  registerGlobalShortcut(GLOBAL_BROWSER_CARD_PIN_SHORTCUT_ACCELERATOR, onBrowserCardPinShortcut)
}

export function unregisterGlobalShortcuts(): void {
  globalShortcut.unregister(GLOBAL_HOME_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_THEME_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_TRANSCRIPT_CAPTURE_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_BROWSER_SCREENSHOT_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_YWORKBENCH_HELP_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_BROWSER_CARD_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_BROWSER_CARD_RESET_SHORTCUT_ACCELERATOR)
  globalShortcut.unregister(GLOBAL_BROWSER_CARD_PIN_SHORTCUT_ACCELERATOR)
}
