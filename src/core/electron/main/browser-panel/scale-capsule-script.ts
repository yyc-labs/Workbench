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

function installBrowserScaleCapsule(config: { palette: BrowserScaleCapsulePalette; text?: string }): string {
  const global = globalThis as unknown as {
    document?: Document
    __wbScaleCapsuleOverlay?: { show: (text: string) => void; isConnected: () => boolean } | null
  }
  const doc = global.document
  if (!doc?.documentElement) return 'destroyed'

  let handle = global.__wbScaleCapsuleOverlay
  if (!handle?.isConnected()) {
    const host = doc.createElement('div')
    host.setAttribute('data-wb-scale-capsule', 'true')
    host.style.cssText = 'position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;all:initial;'
    const shadow = host.attachShadow({ mode: 'open' })
    const { background, foreground, border, primary, shadow: shadowColor } = config.palette
    shadow.innerHTML = `<style>
      :host { all: initial; }
      .capsule {
        box-sizing: border-box;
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
        pointer-events: none;
        opacity: 0;
        transform: translateY(-10px) scale(0.94);
        transition: opacity 180ms ease, transform 180ms ease;
      }
      .capsule.is-shown { opacity: 1; transform: translateY(0) scale(1); }
      .capsule svg { width: 18px; height: 18px; flex: none; color: ${primary}; }
    </style><div class="capsule" role="status" aria-live="polite"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg><span class="label"></span></div>`

    const capsule = shadow.querySelector('.capsule') as HTMLElement
    const label = shadow.querySelector('.label') as HTMLElement
    let timer: ReturnType<typeof setTimeout> | null = null
    handle = {
      show(text: string) {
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

  if (config.text) handle.show(config.text)
  return 'ready'
}

/** 返回一段可直接给 `webContents.executeJavaScript` 执行的脚本。 */
export function buildBrowserScaleCapsuleScript(palette: BrowserScaleCapsulePalette, text = ''): string {
  return `(${installBrowserScaleCapsule.toString()})(${JSON.stringify({ palette, text })})`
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
