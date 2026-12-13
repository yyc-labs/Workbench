/**
 * 文件树滚动位记忆：按项目路径存 localStorage，单键单数字。
 * 读写在调用方做防抖（滚动停止 / 卸载时各写一次），这里只负责归一与容错；
 * localStorage 不可写（隐私模式 / 配额受限）时静默失败，不影响树交互。
 */
const STORAGE_KEY_PREFIX = 'workbench.code.fileTreeScroll.'
/** scrollTop 上限护栏：避免异常数据把恢复位置撑到离谱的数值。 */
const MAX_SCROLL_TOP = 10_000_000

export function normalizeCodeFileTreeScrollTop(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.min(MAX_SCROLL_TOP, Math.round(parsed))
}

export function readCodeFileTreeScrollTop(projectPath: string | undefined): number | null {
  if (!projectPath) return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_PREFIX + projectPath)
    return raw == null ? null : normalizeCodeFileTreeScrollTop(raw)
  } catch {
    return null
  }
}

export function writeCodeFileTreeScrollTop(projectPath: string | undefined, scrollTop: number): void {
  if (!projectPath) return
  const normalized = normalizeCodeFileTreeScrollTop(scrollTop)
  try {
    if (normalized == null) {
      window.localStorage.removeItem(STORAGE_KEY_PREFIX + projectPath)
      return
    }
    window.localStorage.setItem(STORAGE_KEY_PREFIX + projectPath, String(normalized))
  } catch {
    // 滚动位记忆只是增强项：写失败不影响任何交互。
  }
}
