import { Menu, type MenuItemConstructorOptions, type Rectangle, Tray } from 'electron'
import { resolveAppResourcePath } from './app-resource-path'

export interface AppTrayController {
  ensure(): boolean
  destroy(): void
  getBounds(): Rectangle | null
}

interface CreateAppTrayOptions {
  getTooltip: () => string
  buildMenu: () => MenuItemConstructorOptions[]
  onOpenMainWindow: () => void
}

/**
 * 托盘走 Y-tray.*（裸 Y、透明底），不用 Y.ico/Y.png 那套圆角底板：
 * Win11 通知区域背景是浅灰 #f3f3f3，白底板贴上去基本看不见；且 Electron 取 ico 里最大的
 * 256 档交给系统缩到 16px，小档救不回来。桌面 exe 图标仍用带底板的 Y.ico（壁纸上更需要容器）。
 */
function resolveTrayIconPath(): string {
  return process.platform === 'win32' ? resolveAppResourcePath('icon', 'Y-tray.ico') : resolveAppResourcePath('icon', 'Y-tray.png')
}

export function createAppTray(options: CreateAppTrayOptions): AppTrayController {
  let tray: Tray | null = null

  const showNativeMenu = () => {
    if (!tray) return
    tray.setToolTip(options.getTooltip())
    tray.popUpContextMenu(Menu.buildFromTemplate(options.buildMenu()))
  }

  return {
    ensure(): boolean {
      if (tray) {
        tray.setToolTip(options.getTooltip())
        return true
      }

      try {
        tray = new Tray(resolveTrayIconPath())
        tray.setToolTip(options.getTooltip())
        tray.on('click', () => {
          options.onOpenMainWindow()
        })
        tray.on('right-click', () => {
          showNativeMenu()
        })
        tray.on('double-click', () => {
          options.onOpenMainWindow()
        })
        return true
      } catch {
        tray = null
        return false
      }
    },
    getBounds(): Rectangle | null {
      if (!tray) return null
      try {
        return tray.getBounds()
      } catch {
        return null
      }
    },
    destroy(): void {
      if (!tray) return
      tray.destroy()
      tray = null
    },
  }
}
