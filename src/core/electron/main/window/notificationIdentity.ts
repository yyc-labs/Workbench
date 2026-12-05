import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, shell } from 'electron'
import { APP_DISPLAY_NAME } from '../../../shared/appName'

const PACKAGED_APP_USER_MODEL_ID = 'com.yaoyuchen.yyc'
const DEV_APP_USER_MODEL_ID = 'com.yaoyuchen.yyc.dev'

export function resolveWindowsAppUserModelId(): string {
  return app.isPackaged ? PACKAGED_APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID
}

/**
 * Windows toast 的横幅归属依赖开始菜单快捷方式上的 AppUserModelID：
 * 没有匹配的快捷方式时，通知只会静默落到通知中心。安装版由安装器创建快捷方式；
 * 开发/免安装运行在这里补一个（只补缺失，不覆盖已有快捷方式）。
 */
export function ensureWindowsNotificationShortcut(): void {
  if (process.platform !== 'win32') return

  try {
    const startMenuDir = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    const shortcutPath = join(startMenuDir, app.isPackaged ? `${APP_DISPLAY_NAME}.lnk` : `${APP_DISPLAY_NAME} (Dev).lnk`)
    if (existsSync(shortcutPath)) return
    const appPath = app.getAppPath()
    const written = shell.writeShortcutLink(shortcutPath, 'create', {
      target: process.execPath,
      ...(app.isPackaged ? {} : { args: appPath, cwd: appPath }),
      description: app.isPackaged ? APP_DISPLAY_NAME : `${APP_DISPLAY_NAME} (Dev)`,
      icon: process.execPath,
      iconIndex: 0,
      appUserModelId: resolveWindowsAppUserModelId(),
    })
    if (!written) console.warn('[notification] Failed to write the Start Menu shortcut.')
  } catch (error) {
    console.warn('[notification] Failed to ensure the Start Menu shortcut.', error)
  }
}
