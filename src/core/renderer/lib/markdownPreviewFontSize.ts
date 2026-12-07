const STORAGE_KEY = 'app:markdown-preview-font-size'

/** 预览正文字号默认值，与 code-markdown.base.css 里 .code-markdown-content 的 14px 对齐。 */
export const MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT = 14
export const MARKDOWN_PREVIEW_FONT_SIZE_MIN = 12
export const MARKDOWN_PREVIEW_FONT_SIZE_MAX = 32
export const MARKDOWN_PREVIEW_FONT_SIZE_STEP = 1

/** 将任意输入归一化为合法字号；非法值回落到默认字号。 */
export function normalizeMarkdownPreviewFontSize(value: number): number {
  if (!Number.isFinite(value)) return MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT
  return Math.min(MARKDOWN_PREVIEW_FONT_SIZE_MAX, Math.max(MARKDOWN_PREVIEW_FONT_SIZE_MIN, Math.round(value)))
}

/** 读取 markdown 预览字号偏好（px）；未设置时返回默认字号。 */
export function readMarkdownPreviewFontSize(): number {
  try {
    if (typeof window === 'undefined') return MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT
    return normalizeMarkdownPreviewFontSize(Number.parseInt(raw, 10))
  } catch {
    return MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT
  }
}

/** 保存 markdown 预览字号偏好（px）；等于默认字号时清除记录。 */
export function saveMarkdownPreviewFontSize(fontSize: number): void {
  try {
    const normalized = normalizeMarkdownPreviewFontSize(fontSize)
    if (normalized === MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT) {
      window.localStorage.removeItem(STORAGE_KEY)
      return
    }
    window.localStorage.setItem(STORAGE_KEY, String(normalized))
  } catch {
    // localStorage 不可用时静默忽略，仅当前会话内生效
  }
}

/**
 * 预览内容整体等比缩放系数：markdown 内部的代码块、表格、图表都用 px 字号，
 * 只改根字号无法一起缩放，所以整块内容用 zoom 缩放（含布局尺寸）。
 * 返回 1 表示使用默认字号，不做任何缩放。
 */
export function markdownPreviewZoom(fontSize: number): number {
  const normalized = normalizeMarkdownPreviewFontSize(fontSize)
  if (normalized === MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT) return 1
  return Math.round((normalized / MARKDOWN_PREVIEW_FONT_SIZE_DEFAULT) * 1000) / 1000
}
