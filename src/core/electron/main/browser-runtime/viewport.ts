import type { BrowserRuntimeViewport } from '../../../shared/browserAgent/types'
import { normalizeBrowserRuntimeViewport } from '../../../shared/browserAgent/types'

export function resolveRuntimeViewport(value: unknown): BrowserRuntimeViewport {
  return normalizeBrowserRuntimeViewport(value)
}

/** 视口尺寸是 Agent 运行环境，不是显示器尺寸。 */
export function viewportBounds(viewport: BrowserRuntimeViewport): { x: number; y: number; width: number; height: number } {
  return { x: 0, y: 0, width: viewport.width, height: viewport.height }
}
