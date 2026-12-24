/**
 * 内置浏览器 WebContentsView 页内缩放胶囊。
 *
 * WebContentsView 是主进程原生视图，浮在宿主 DOM 之上，宿主窗口的缩放胶囊会被它
 * 遮住；所以浏览器面板的缩放提示直接以 Shadow DOM 注入到访客页里显示。
 * 注入函数会被序列化成源码下发，函数体内不得引用模块作用域的任何东西。
 */

export interface BrowserScaleCapsulePalette {
  background: string
  foreground: string
  border: string
  primary: string
  shadow: string
}

function installBrowserScaleCapsule(config: { palette: BrowserScaleCapsulePalette; text?: string; zoomFactor?: number }): string {
  const global = globalThis as unknown as {
    document?: Document
    __wbScaleCapsuleOverlay?: { show: (text: string, zoomFactor?: number) => void; isConnected: () => boolean } | null
  }
  const doc = global.document
  if (!doc?.documentElement) return 'destroyed'

  // 页面 zoom 会缩放整棵 DOM；给 host 设置反向 zoom 抵消，胶囊尺寸/顶距恒定。
  const safeZoom = (zoomFactor?: number): number => (typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1)

  let handle = global.__wbScaleCapsuleOverlay
  if (!handle?.isConnected()) {
    const host = doc.createElement('div')
    host.setAttribute('data-wb-scale-capsule', 'true')
    // all: initial 必须写在最前，否则会把后面的定位与层级声明一并重置。
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;'
    host.style.zoom = String(1 / safeZoom(config.zoomFactor))
    const shadow = host.attachShadow({ mode: 'open' })
    const { background, foreground, border, primary, shadow: shadowColor } = config.palette
    shadow.innerHTML = `<style>
      :host { all: initial; }
      .capsule {
        box-sizing: border-box;
        position: fixed;
        inset: 18px 0 auto 0;
        margin: 0 auto;
        width: fit-content;
        max-width: calc(100vw - 32px);
        z-index: 2147483647;
        display: inline-flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        padding: 0 22px;
        border-radius: 999px;
        border: 1px solid ${border};
        background: ${background};
        color: ${foreground};
        box-shadow: ${shadowColor};
        backdrop-filter: saturate(150%) blur(18px);
        -webkit-backdrop-filter: saturate(150%) blur(18px);
        font: 600 15px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: visible;
        pointer-events: none;
        opacity: 0;
        transform: translateY(-10px) scale(0.94);
        transition: opacity 180ms ease, transform 180ms ease;
      }
      .capsule.is-shown { opacity: 1; transform: translateY(0) scale(1); }
      .capsule svg { width: 18px; height: 18px; flex: none; color: ${primary}; }
    </style><div class="capsule" role="status" aria-live="polite"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg><span class="label"></span></div>`

    const capsule = shadow.querySelector('.capsule') as HTMLElement & { showPopover?: () => void }
    const label = shadow.querySelector('.label') as HTMLElement
    // 支持 popover 时提升到 top layer，保证压过页面内所有普通层；不支持则靠最大 z-index 兜底。
    if (typeof capsule.showPopover === 'function') {
      try {
        capsule.setAttribute('popover', 'manual')
        capsule.showPopover()
      } catch {
        capsule.removeAttribute('popover')
      }
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    handle = {
      show(text: string, zoomFactor?: number) {
        // 页面缩放变化时同步反向 zoom，保证胶囊不受页面缩放影响。
        host.style.zoom = String(1 / safeZoom(zoomFactor))
        if (!text) return
        // 只替换文字：连续缩放不重建节点、不重播入场动画。
        label.textContent = text
        if (timer !== null) clearTimeout(timer)
        capsule.classList.add('is-shown')
        timer = setTimeout(() => {
          timer = null
          capsule.classList.remove('is-shown')
        }, 1400)
      },
      isConnected: () => host.isConnected,
    }
    global.__wbScaleCapsuleOverlay = handle
    doc.documentElement.appendChild(host)
  }

  handle.show(config.text ?? '', config.zoomFactor)
  return 'ready'
}

/** 返回一段可直接给 `webContents.executeJavaScript` 执行的脚本。 */
export function buildBrowserScaleCapsuleScript(palette: BrowserScaleCapsulePalette, text = '', zoomFactor = 1): string {
  return `(${installBrowserScaleCapsule.toString()})(${JSON.stringify({ palette, text, zoomFactor })})`
}

/** 与 renderer 主题 token 保持一致（浅色 / 深色）。 */
export function resolveBrowserScaleCapsulePalette(dark: boolean): BrowserScaleCapsulePalette {
  return dark
    ? {
        background: 'rgba(44, 44, 46, 0.95)',
        foreground: '#f5f8ff',
        border: 'rgba(245, 245, 247, 0.1)',
        primary: '#0a84ff',
        shadow: '0 22px 64px rgba(0, 0, 0, 0.36)',
      }
    : {
        background: 'rgba(255, 255, 255, 0.94)',
        foreground: '#1d1d1f',
        border: 'rgba(29, 29, 31, 0.08)',
        primary: '#0a84ff',
        shadow: '0 18px 52px rgba(29, 29, 31, 0.16)',
      }
}
