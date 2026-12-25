import { Menu, type MenuItem, type MenuItemConstructorOptions } from 'electron'

/**
 * Electron 未显式设置应用菜单时会生成默认菜单，其 View 菜单自带
 * 「Toggle Full Screen [F11]」加速键。即使菜单栏被 setMenuBarVisibility(false) 隐藏，
 * 该加速键仍会触发并直接切换窗口全屏，与浏览器面板自己的 F11 全屏切换叠加：
 * 按一次 F11 可能被来回切两次（闪一下回到原状，或停在普通窗口）。
 * 这里把默认菜单里的这一项摘掉，其余默认项原样保留。
 */
export function stripDefaultToggleFullscreenMenuAccelerator(): void {
  const menu = Menu.getApplicationMenu()
  if (!menu) return

  const cloneItems = (items: MenuItem[]): MenuItemConstructorOptions[] => {
    const next: MenuItemConstructorOptions[] = []
    for (const item of items) {
      if (item.role === 'togglefullscreen') continue
      if (item.type === 'separator') {
        next.push({ type: 'separator' })
        continue
      }
      if (item.submenu) {
        // 顶层菜单展开成显式 submenu，不能继续带 role：role 会重新生成默认子菜单，把 F11 项带回来。
        next.push({ label: item.label, submenu: cloneItems(item.submenu.items) })
        continue
      }
      if (item.role) {
        next.push({ role: item.role as MenuItemConstructorOptions['role'] })
        continue
      }
      next.push({ label: item.label, ...(item.accelerator ? { accelerator: item.accelerator } : {}) })
    }
    while (next.length > 0 && next[next.length - 1].type === 'separator') next.pop()
    return next
  }

  const template = cloneItems(menu.items)
  if (template.length === 0) return
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
