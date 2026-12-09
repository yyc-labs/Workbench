/** 侧栏「最近对话」区块高度偏好：用户拖过分隔线后记住，重开窗口沿用。 */
const STORAGE_KEY = 'app:agents-sidebar-recent-height'

/** 展开态默认高度 = 原 max-h-[248px] 列表 + 区块标题高度，用户没拖过时视觉与旧版一致。 */
export const AGENTS_SIDEBAR_RECENT_HEIGHT_DEFAULT = 272
/** 折叠轨浮层卡片的默认高度更矮（沿用原 max-h-[132px]）：窄卡片优先把空间让给项目列表。 */
export const AGENTS_SIDEBAR_RECENT_HEIGHT_COMPACT_DEFAULT = 132
/** 下限：刚好放得下区块标题和两行会话，再矮就没有可用性。 */
export const AGENTS_SIDEBAR_RECENT_HEIGHT_MIN = 88
/** 上限：单块最多占大半屏，真实可用高度由容器高度再钳一次。 */
export const AGENTS_SIDEBAR_RECENT_HEIGHT_MAX = 720
/** 下方「项目」区块至少保留的高度，避免把项目列表整块挤没。 */
export const AGENTS_SIDEBAR_PROJECTS_MIN_HEIGHT = 96

/** 把任意输入归一化为合法高度；非法值回落到展开态默认值。 */
export function normalizeAgentsSidebarRecentHeight(value: number): number {
  if (!Number.isFinite(value)) return AGENTS_SIDEBAR_RECENT_HEIGHT_DEFAULT
  return Math.min(AGENTS_SIDEBAR_RECENT_HEIGHT_MAX, Math.max(AGENTS_SIDEBAR_RECENT_HEIGHT_MIN, Math.round(value)))
}

/**
 * 按当前容器实际高度再钳一次：窗口变矮、折叠轨浮层卡片里都要给「项目」区块留位置。
 * 容器未测量到（首帧）时只做常规归一化。
 */
export function clampAgentsSidebarRecentHeight(height: number, containerHeight: number | null): number {
  const normalized = normalizeAgentsSidebarRecentHeight(height)
  if (!containerHeight || containerHeight <= 0) return normalized
  const availableMax = Math.floor(containerHeight - AGENTS_SIDEBAR_PROJECTS_MIN_HEIGHT)
  return Math.min(normalized, Math.max(AGENTS_SIDEBAR_RECENT_HEIGHT_MIN, availableMax))
}

/**
 * 读取「最近对话」区块高度偏好（px）；null 表示用户没拖过，由调用方按当前形态取默认值。
 * 存的是用户原始值，不在读取时按窗口钳制，窗口恢复宽度后能回到用户设定。
 */
export function readAgentsSidebarRecentHeight(): number | null {
  try {
    if (typeof window === 'undefined') return null
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return null
    const value = Number.parseInt(raw, 10)
    if (!Number.isFinite(value)) return null
    return normalizeAgentsSidebarRecentHeight(value)
  } catch {
    return null
  }
}

/** 保存「最近对话」区块高度偏好（px）；传 null（恢复默认）时清除记录，保持 localStorage 干净。 */
export function saveAgentsSidebarRecentHeight(height: number | null): void {
  try {
    if (typeof window === 'undefined') return
    if (height === null) {
      window.localStorage.removeItem(STORAGE_KEY)
      return
    }
    window.localStorage.setItem(STORAGE_KEY, String(normalizeAgentsSidebarRecentHeight(height)))
  } catch {
    // localStorage 不可用（隐私模式等）时静默忽略，偏好只在当前会话内生效
  }
}
