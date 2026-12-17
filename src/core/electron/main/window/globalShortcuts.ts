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

/**
 * Windows 的 RegisterHotKey（globalShortcut 底层）默认会跟随键盘自动重复，
 * 按住快捷键时以重复频率不断回调；Electron 没有暴露 MOD_NOREPEAT，故在 JS 侧防抖：
 * 一次按下只执行一次 action，按住期间自动重复全部忽略，松开（一段时间无触发）后重新武装。
 * 注意：Windows 默认“重复延迟”约 500ms，本值低于它时，按住快捷键触发第一次自动重复
 * 会被当成新按下（浏览器窗可能反复开关）。按 300ms 配置，换取连按更跟手。
 */
const HOTKEY_REPEAT_GUARD_MS = 300

function createRepeatGuard(action: () => void): () => void {
  let armed = true
  let rearmTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleRearm = () => {
    if (rearmTimer) clearTimeout(rearmTimer)
    rearmTimer = setTimeout(() => {
      armed = true
      rearmTimer = undefined
    }, HOTKEY_REPEAT_GUARD_MS)
  }

  return () => {
    if (!armed) {
      // 自动重复：保持未武装，并顺延重新武装的计时，直到按键松开
      scheduleRearm()
      return
    }
    armed = false
    action()
    scheduleRearm()
  }
}

function registerGlobalShortcut(accelerator: string, action: () => void): void {
  const registered = globalShortcut.register(accelerator, createRepeatGuard(action))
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
