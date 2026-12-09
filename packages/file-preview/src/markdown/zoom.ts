// 从桌面 `lib/computeFitZoom` 原样带过来的缩放引擎常量与适配算法。
// 共享包不能 import 桌面 renderer 目录，因此这里保留一份；桌面侧仍是唯一实现来源，
// 后续桌面接入共享包时两处合并。

export const WHEEL_ZOOM_MIN = 0.25
export const WHEEL_ZOOM_MAX = 32
export const WHEEL_ZOOM_STEP = 1.0015
/** Idle delay before the target zoom is committed to CSS layout zoom. */
export const WHEEL_ZOOM_COMMIT_IDLE_MS = 150

export function clampWheelZoom(zoom: number): number {
  return Math.min(WHEEL_ZOOM_MAX, Math.max(WHEEL_ZOOM_MIN, zoom))
}

export type FitZoomInput = {
  viewportWidth: number
  viewportHeight: number
  contentWidth: number
  contentHeight: number
  /**
   * Vector content (SVG diagrams) stays sharp at any layout-zoom level, so it
   * may be enlarged to fill the viewport. Raster content (images) must not be
   * upscaled, otherwise it turns blurry.
   */
  allowUpscale: boolean
}

/**
 * Computes the initial "fit" zoom for the zoom/pan preview viewport from the
 * measured content size. There is no hard-coded zoom factor: the value is
 * derived from the viewport/content ratio, so large diagrams shrink to become
 * fully visible and small vector diagrams grow until they fill the viewport.
 */
export function computeFitZoom({ viewportWidth, viewportHeight, contentWidth, contentHeight, allowUpscale }: FitZoomInput): number {
  if (viewportWidth <= 0 || viewportHeight <= 0 || contentWidth <= 0 || contentHeight <= 0) {
    return 1
  }
  const widthRatio = viewportWidth / contentWidth
  const heightRatio = viewportHeight / contentHeight
  const fitted = Math.min(widthRatio, heightRatio)
  if (!Number.isFinite(fitted) || fitted <= 0) return 1
  return clampWheelZoom(allowUpscale ? fitted : Math.min(1, fitted))
}
