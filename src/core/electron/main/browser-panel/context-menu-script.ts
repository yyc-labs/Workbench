/**
 * 内置浏览器页内右键卡片（页面主世界脚本）。
 *
 * 由主进程在访客页 `context-menu` 时通过 `executeJavaScript` 注入：
 * - 脚本只在页面里画一张复制/粘贴卡片，不添加任何 contextmenu 监听 —— 页面自己处理了
 *   右键（`preventDefault`）时 Electron 不会发 `context-menu`，卡片自然不出现；
 * - 复制/粘贴不在页面里碰剪贴板：点卡片只经预加载桥回传动作，由主进程执行
 *   `webContents.copy()` / `webContents.paste()`，不受网页剪贴板权限影响；
 * - 卡片挂在 shadow DOM 里，按钮按下阻止默认，右键时页面选区与输入框焦点都不会丢。
 *
 * 与 annotation-script 相同，函数体会被序列化后下发，函数内不得引用模块作用域变量。
 */

export interface BrowserPageContextMenuConfig {
  /** 视口坐标（来自 Electron context-menu 参数）。 */
  x: number
  y: number
  canCopy: boolean
  canPaste: boolean
  copyLabel: string
  pasteLabel: string
}

interface PageContextMenuBridge {
  action?: (kind: 'copy' | 'paste') => void
}

export function showBrowserPageContextMenu(config: BrowserPageContextMenuConfig): string {
  const global = globalThis as any
  const doc = global.document as any
  const win = global.window as any
  if (!doc || !win) return 'destroyed'

  const KEY = '__wbBrowserContextMenuOverlay'
  const bridge = global.__wbBrowserContextMenu as PageContextMenuBridge | undefined
  const ICONS: Record<string, string> = {
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15H4.5A2.5 2.5 0 0 1 2 12.5v-8A2.5 2.5 0 0 1 4.5 2h8A2.5 2.5 0 0 1 15 4.5V5"/></svg>',
    paste:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h1.5A2.5 2.5 0 0 1 20 6.5v13A2.5 2.5 0 0 1 17.5 22h-11A2.5 2.5 0 0 1 4 19.5v-13A2.5 2.5 0 0 1 6.5 4H8"/><path d="M9 13h6"/><path d="M12 10v6"/></svg>',
  }

  let handle = global[KEY] as { show: (next: BrowserPageContextMenuConfig) => void; destroy: () => void } | null

  if (!handle) {
    const host = doc.createElement('div')
    host.setAttribute('data-wb-context-menu-host', '')
    host.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;z-index:2147483647;pointer-events:none;'
    const shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : null
    const root = shadow ?? host

    const style = doc.createElement('style')
    style.textContent = `
      :host { all: initial; }
      .card {
        position: fixed; box-sizing: border-box;
        min-width: 128px; max-width: 260px; padding: 4px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.92);
        -webkit-backdrop-filter: blur(18px) saturate(1.4);
        backdrop-filter: blur(18px) saturate(1.4);
        border: 1px solid rgba(15, 23, 42, 0.08);
        box-shadow: 0 16px 40px -18px rgba(15, 23, 42, 0.45), 0 2px 10px -4px rgba(15, 23, 42, 0.18);
        color: #0f172a;
        font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        -webkit-font-smoothing: antialiased;
        pointer-events: auto;
        animation: wb-cm-in 120ms ease-out;
      }
      @keyframes wb-cm-in {
        from { opacity: 0; transform: translateY(-2px) scale(0.985); }
        to { opacity: 1; transform: none; }
      }
      .item {
        display: flex; align-items: center; gap: 8px;
        width: 100%; margin: 0; padding: 7px 10px;
        border: 0; border-radius: 10px; background: transparent;
        color: inherit; font: inherit; text-align: left;
        white-space: nowrap; cursor: default;
        -webkit-appearance: none; appearance: none;
      }
      .item:hover { background: rgba(15, 23, 42, 0.06); }
      .item svg { width: 14px; height: 14px; flex: 0 0 auto; opacity: 0.55; }
      .item span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      @media (prefers-color-scheme: dark) {
        .card {
          background: rgba(24, 24, 27, 0.92);
          border-color: rgba(255, 255, 255, 0.08);
          color: #f4f4f5;
          box-shadow: 0 18px 44px -18px rgba(0, 0, 0, 0.7), 0 2px 10px -4px rgba(0, 0, 0, 0.5);
        }
        .item:hover { background: rgba(255, 255, 255, 0.08); }
      }
    `
    root.appendChild(style)

    let card: any = null
    let open = false

    const close = (): void => {
      open = false
      if (card) {
        try {
          card.remove()
        } catch {
          // 页面已跳转。
        }
      }
      card = null
    }

    // 点页面任意处 / 滚动 / 缩放 / Esc 都收起卡片；监听一律放行原始事件，不做任何拦截。
    const onPointerDown = (event: any): void => {
      if (!open) return
      const path: unknown[] = typeof event.composedPath === 'function' ? event.composedPath() : []
      if (card && path.indexOf(card) >= 0) return
      close()
    }
    const onKeyDown = (event: any): void => {
      if (open && event.key === 'Escape') close()
    }
    const onViewportChange = (): void => close()
    const onBlur = (): void => close()

    win.addEventListener('pointerdown', onPointerDown, true)
    win.addEventListener('keydown', onKeyDown, true)
    win.addEventListener('scroll', onViewportChange, true)
    win.addEventListener('resize', onViewportChange, true)
    win.addEventListener('blur', onBlur)

    const show = (next: BrowserPageContextMenuConfig): void => {
      close()
      open = true
      const node = doc.createElement('div')
      node.className = 'card'
      node.setAttribute('role', 'menu')
      node.addEventListener('contextmenu', (event: any) => {
        event.preventDefault()
        event.stopPropagation()
      })

      const addItem = (label: string, kind: 'copy' | 'paste'): void => {
        const button = doc.createElement('button')
        button.type = 'button'
        button.className = 'item'
        button.setAttribute('role', 'menuitem')
        button.innerHTML = `${ICONS[kind]}<span></span>`
        const text = button.lastElementChild
        if (text) text.textContent = label
        // 按下不抢焦点、不清选区（输入框的聚焦元素要留给主进程的 wc.paste()）。
        button.addEventListener('mousedown', (event: any) => {
          event.preventDefault()
          event.stopPropagation()
        })
        button.addEventListener('pointerdown', (event: any) => {
          event.stopPropagation()
        })
        button.addEventListener('click', (event: any) => {
          event.preventDefault()
          event.stopPropagation()
          close()
          try {
            if (bridge && bridge.action) bridge.action(kind)
          } catch {
            // 通道断开时卡片已经收起，页面不受影响。
          }
        })
        node.appendChild(button)
      }

      if (next.canCopy) addItem(next.copyLabel, 'copy')
      if (next.canPaste) addItem(next.pasteLabel, 'paste')
      card = node
      root.appendChild(node)

      // 先按光标位置落卡，量到真实尺寸后再钳制到视口内、贴近底部时向上翻。
      const padding = 8
      const gap = 4
      const width = node.offsetWidth || 140
      const height = node.offsetHeight || 40
      const left = Math.min(Math.max(next.x, padding), Math.max(padding, win.innerWidth - width - padding))
      const spaceBelow = win.innerHeight - next.y - gap - padding
      const spaceAbove = next.y - gap - padding
      const opensUp = spaceBelow < height && spaceAbove > spaceBelow
      const top = Math.min(Math.max(opensUp ? next.y - height - gap : next.y + gap, padding), Math.max(padding, win.innerHeight - height - padding))
      node.style.left = `${Math.round(left)}px`
      node.style.top = `${Math.round(top)}px`
    }

    const destroy = (): void => {
      close()
      win.removeEventListener('pointerdown', onPointerDown, true)
      win.removeEventListener('keydown', onKeyDown, true)
      win.removeEventListener('scroll', onViewportChange, true)
      win.removeEventListener('resize', onViewportChange, true)
      win.removeEventListener('blur', onBlur)
      try {
        host.remove()
      } catch {
        // 页面已跳转。
      }
      if (global[KEY] === handle) global[KEY] = null
    }

    doc.documentElement.appendChild(host)
    handle = { show, destroy }
    global[KEY] = handle
  }

  handle.show(config)
  return 'ready'
}

/** 主进程注入用的脚本源码：函数体 + 参数一起下发，避免依赖任何外部变量。 */
export function buildBrowserPageContextMenuShowScript(config: BrowserPageContextMenuConfig): string {
  return `(${showBrowserPageContextMenu.toString()})(${JSON.stringify(config)})`
}

/** 收起页内右键卡片（切标签 / 收起面板 / 右键空白处时用）。 */
export function buildBrowserPageContextMenuDismissScript(): string {
  return '(() => { try { globalThis.__wbBrowserContextMenuOverlay?.destroy?.(); } catch (error) {} return true })()'
}
