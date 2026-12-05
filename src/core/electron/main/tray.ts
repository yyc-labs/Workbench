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
 * 托盘与 exe 图标统一为透明底裸 Y（Y-tray.ico / Y.ico 全帧透明）：
 * Win11 通知区域背景浅灰、任务栏与壁纸底色不定，白底板在浅色缝里发灰、显小；
 * 裸 Y 铺满画布（~98%）视觉重量与其它应用齐平。Electron 取 ico 最大帧交给系统缩放，
 * 故各帧必须规范（BMP 帧头 biCompression=0、掩码与 alpha 一致，否则托盘空白/exe 通用图标）。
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
