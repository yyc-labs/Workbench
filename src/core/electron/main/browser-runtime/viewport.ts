import type { BrowserRuntimeViewport } from '../../../shared/browserAgent/types'
import { normalizeBrowserRuntimeViewport } from '../../../shared/browserAgent/types'

export function resolveRuntimeViewport(value: unknown): BrowserRuntimeViewport {
  return normalizeBrowserRuntimeViewport(value)
}

/** 视口尺寸是 Agent 运行环境，不是显示器尺寸。 */
export function viewportBounds(viewport: BrowserRuntimeViewport): { x: number; y: number; width: number; height: number } {
  return { x: 0, y: 0, width: viewport.width, height: viewport.height }
}

/**
 * 面板展示缩放：页面布局视口恒定为 Agent 视口，面板矩形只决定等比缩放。
 * 不放大（>1 只会糊），无效矩形回 1。
 */
export function presentationFitScale(viewport: { width: number; height: number }, rect: { width: number; height: number }): number {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return 1
  if (!(rect.width > 0) || !(rect.height > 0)) return 1
  return Math.min(1, rect.width / viewport.width, rect.height / viewport.height)
}
