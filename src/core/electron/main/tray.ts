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
 * 全应用统一使用单一图标 icon/Y.ico（透明底裸 Y，含 16/20/24/32/40/48/64 BMP 帧 + 256 PNG 帧）：
 * 托盘、窗口、任务栏、exe 内嵌都读它；BMP 帧头必须规范（biCompression=0、掩码与 alpha 一致），
 * 否则托盘空白、exe 变通用图标。
 */
function resolveTrayIconPath(): string {
  return resolveAppResourcePath('icon', 'Y.ico')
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
