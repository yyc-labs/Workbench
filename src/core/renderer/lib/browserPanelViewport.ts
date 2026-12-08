import { BROWSER_PANEL_HEADER_CARD_RESERVE, type BrowserPanelViewport } from './browserPanelModel'

/**
 * 浏览器面板几何用的视口读数。
 *
 * 单独一层是因为「视口」除了宽高，还要带上应用窗口头部（`.window-titlebar`）的高度：
 * header 恒定压在最上层，悬浮面板不许钻到它下面。header 高度只由 CSS token 给出，
 * 这里读一次就缓存（token 运行时不变），避免拖动时每帧取 computedStyle。
 */

let cachedTitlebarHeight: number | null = null

/** 应用窗口头部当前占用的视口高度（px）；读不到 token 时回落 0。 */
export function readWindowTitlebarHeight(): number {
  if (cachedTitlebarHeight != null) return cachedTitlebarHeight
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--window-titlebar-height')
  const parsed = Number.parseFloat(raw)
  // token 尚未生效时不要缓存 0，下一次调用再读一次。
  if (!Number.isFinite(parsed) || parsed <= 0) return 0
  cachedTitlebarHeight = parsed
  return parsed
}

/** 面板钳制/贴边/复位统一入口：视口尺寸 + 顶部 header 占用（标题栏 + 路由操作卡区域）。 */
export function readBrowserPanelViewport(): BrowserPanelViewport {
  if (typeof window === 'undefined') return { width: 0, height: 0, insetTop: 0 }
  const insetTop = readWindowTitlebarHeight()
  return { width: window.innerWidth, height: window.innerHeight, insetTop, insetHeaderCard: insetTop > 0 ? BROWSER_PANEL_HEADER_CARD_RESERVE : 0 }
}
