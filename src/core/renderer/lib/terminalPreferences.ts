/**
 * 终端自身的外观偏好（renderer 侧 localStorage）：
 * - 字号：Ctrl+滚轮缩放写入，pty 视口预测与 Terminal 共用同一份读取；
 * - 主题：独立于应用整体主题（可在浅色应用下使用深色终端），并广播给同窗口其它终端实例。
 */
export type TerminalThemePreference = 'auto' | 'light' | 'dark'
export type TerminalResolvedThemeMode = 'light' | 'dark'

const FONT_SIZE_STORAGE_KEY = 'app:terminal-font-size'
const THEME_STORAGE_KEY = 'app:terminal-theme'
const THEME_CHANGE_EVENT = 'app:terminal-theme-changed'

/** 默认字号与 TERMINAL_FONT_METRICS 同源，避免启动预测与 xterm 实际度量漂移。 */
export const TERMINAL_FONT_SIZE_DEFAULT = 13
export const TERMINAL_FONT_SIZE_MIN = 8
export const TERMINAL_FONT_SIZE_MAX = 28
export const TERMINAL_FONT_SIZE_STEP = 1

export function normalizeTerminalFontSize(value: number): number {
  if (!Number.isFinite(value)) return TERMINAL_FONT_SIZE_DEFAULT
  return Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(value)))
}

export function readTerminalFontSize(): number {
  try {
    if (typeof window === 'undefined') return TERMINAL_FONT_SIZE_DEFAULT
    const storage = window.localStorage
    if (!storage) return TERMINAL_FONT_SIZE_DEFAULT
    const raw = storage.getItem(FONT_SIZE_STORAGE_KEY)
    if (raw === null) return TERMINAL_FONT_SIZE_DEFAULT
    return normalizeTerminalFontSize(Number.parseInt(raw, 10))
  } catch {
    return TERMINAL_FONT_SIZE_DEFAULT
  }
}

export function saveTerminalFontSize(fontSize: number): number {
  const normalized = normalizeTerminalFontSize(fontSize)
  try {
    if (typeof window === 'undefined') return normalized
    const storage = window.localStorage
    if (!storage) return normalized
    if (normalized === TERMINAL_FONT_SIZE_DEFAULT) storage.removeItem(FONT_SIZE_STORAGE_KEY)
    else storage.setItem(FONT_SIZE_STORAGE_KEY, String(normalized))
  } catch {
    // localStorage 不可用时静默忽略，仅当前会话内生效
  }
  return normalized
}

export function normalizeTerminalThemePreference(value: unknown): TerminalThemePreference {
  return value === 'light' || value === 'dark' || value === 'auto' ? value : 'auto'
}

export function readTerminalThemePreference(): TerminalThemePreference {
  try {
    if (typeof window === 'undefined') return 'auto'
    const storage = window.localStorage
    if (!storage) return 'auto'
    return normalizeTerminalThemePreference(storage.getItem(THEME_STORAGE_KEY))
  } catch {
    return 'auto'
  }
}

function notifyTerminalThemeChanged(): void {
  try {
    if (typeof window === 'undefined') return
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT))
  } catch {
    // 事件派发不可用时忽略
  }
}

export function saveTerminalThemePreference(preference: TerminalThemePreference): TerminalThemePreference {
  const normalized = normalizeTerminalThemePreference(preference)
  try {
    if (typeof window !== 'undefined') {
      const storage = window.localStorage
      if (storage) {
        if (normalized === 'auto') storage.removeItem(THEME_STORAGE_KEY)
        else storage.setItem(THEME_STORAGE_KEY, normalized)
      }
    }
  } catch {
    // localStorage 不可用时静默忽略，仅当前会话内生效
  }
  notifyTerminalThemeChanged()
  return normalized
}

/** 订阅终端主题变化（同窗口自定义事件 + 跨窗口 storage 事件）。 */
export function subscribeTerminalThemePreference(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) listener()
  }
  window.addEventListener(THEME_CHANGE_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** 终端实际生效的明暗：auto 跟随应用主题，显式选择则独立于应用。 */
export function resolveTerminalThemeMode(preference: TerminalThemePreference, appTheme: TerminalResolvedThemeMode): TerminalResolvedThemeMode {
  return preference === 'auto' ? appTheme : preference
}
