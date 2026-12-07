const STORAGE_KEY = 'app:markdown-preview-side-gap'

/** 预览正文左右留白默认值（px），与转录页、Code 页预览现有的 22px 横向内边距对齐。 */
export const MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT = 22
export const MARKDOWN_PREVIEW_SIDE_GAP_MIN = 0
export const MARKDOWN_PREVIEW_SIDE_GAP_MAX = 240
export const MARKDOWN_PREVIEW_SIDE_GAP_STEP = 2

/** 将任意输入归一化为合法左右留白；非法值回落到默认值。 */
export function normalizeMarkdownPreviewSideGap(value: number): number {
  if (!Number.isFinite(value)) return MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT
  return Math.min(MARKDOWN_PREVIEW_SIDE_GAP_MAX, Math.max(MARKDOWN_PREVIEW_SIDE_GAP_MIN, Math.round(value)))
}

/** 读取 markdown 预览左右留白偏好（px）；未设置时返回默认值。 */
export function readMarkdownPreviewSideGap(): number {
  try {
    if (typeof window === 'undefined') return MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT
    return normalizeMarkdownPreviewSideGap(Number.parseInt(raw, 10))
  } catch {
    return MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT
  }
}

/** 保存 markdown 预览左右留白偏好（px）；等于默认值时清除记录。 */
export function saveMarkdownPreviewSideGap(sideGap: number): void {
  try {
    const normalized = normalizeMarkdownPreviewSideGap(sideGap)
    if (normalized === MARKDOWN_PREVIEW_SIDE_GAP_DEFAULT) {
      window.localStorage.removeItem(STORAGE_KEY)
      return
    }
    window.localStorage.setItem(STORAGE_KEY, String(normalized))
  } catch {
    // localStorage 不可用时静默忽略，仅当前会话内生效
  }
}
