/**
 * 预览字号模型。
 *
 * 面板把它写成 `--fpv-font-scale`，Markdown / 代码 / CSV 三个文本视图按同一系数缩放；
 * 图片与 PDF 不参与（它们走各自的缩放视口）。宿主负责持久化与跨页面共享。
 */

export const PREVIEW_FONT_SIZE_DEFAULT = 14
/** 最小字号 = 默认字号的 80%（14 × 0.8 = 11.2px）。 */
export const PREVIEW_FONT_SIZE_MIN = PREVIEW_FONT_SIZE_DEFAULT * 0.8
export const PREVIEW_FONT_SIZE_MAX = 32

/** 将任意输入归一化为合法字号；保留一位小数，避免 80% 被取整成 11px。 */
export function normalizePreviewFontSize(value: number): number {
  if (!Number.isFinite(value)) return PREVIEW_FONT_SIZE_DEFAULT
  return Math.min(PREVIEW_FONT_SIZE_MAX, Math.max(PREVIEW_FONT_SIZE_MIN, Math.round(value * 10) / 10))
}

/** 字号 → 相对默认字号的缩放系数。 */
export function previewFontScale(fontSize: number): number {
  return Math.round((normalizePreviewFontSize(fontSize) / PREVIEW_FONT_SIZE_DEFAULT) * 1000) / 1000
}
