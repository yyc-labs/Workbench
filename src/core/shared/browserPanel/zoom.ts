import type { BrowserZoomDirection } from './types'

/**
 * 内置浏览器的页面缩放规则（Chrome 同款档位）：
 * 按站点 origin 记，Ctrl/Cmd+滚轮步进，Ctrl+0 回到 100%。
 */
export const BROWSER_ZOOM_DEFAULT = 1
export const BROWSER_ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const

const ZOOM_EPSILON = 0.001

export function clampBrowserZoom(factor: number): number {
  if (!Number.isFinite(factor)) return BROWSER_ZOOM_DEFAULT
  return Math.min(BROWSER_ZOOM_LEVELS[BROWSER_ZOOM_LEVELS.length - 1], Math.max(BROWSER_ZOOM_LEVELS[0], factor))
}

export function stepBrowserZoom(current: number, direction: Exclude<BrowserZoomDirection, 'reset'>): number {
  const value = clampBrowserZoom(current)
  if (direction === 'in') {
    return BROWSER_ZOOM_LEVELS.find((level) => level > value + ZOOM_EPSILON) ?? BROWSER_ZOOM_LEVELS[BROWSER_ZOOM_LEVELS.length - 1]
  }
  let previous: number = BROWSER_ZOOM_LEVELS[0]
  for (const level of BROWSER_ZOOM_LEVELS) {
    if (level >= value - ZOOM_EPSILON) break
    previous = level
  }
  return previous
}

/** http(s) 按 origin 记；file/自定义协议按去掉 hash 的完整地址记。 */
export function browserZoomKey(url: string): string | null {
  const value = url.trim()
  if (!value || value === 'about:blank') return null
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin
    if (parsed.origin && parsed.origin !== 'null') return parsed.origin
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return null
  }
}
