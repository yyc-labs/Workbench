import { useCallback, useEffect, useState } from 'react'

/** md 预览项目链接的全局打开方式（跨项目、跨重启记忆，与右键菜单的模式切换共用）。 */
export type MarkdownLinkOpenMode = 'workspace' | 'workspace-replace-last' | 'content-area'

export const MARKDOWN_LINK_OPEN_MODE_DEFAULT: MarkdownLinkOpenMode = 'workspace'
const STORAGE_KEY = 'app:markdown-link-open-mode'
const CHANGE_EVENT = 'app:markdown-link-open-mode-changed'

export function normalizeMarkdownLinkOpenMode(value: unknown): MarkdownLinkOpenMode {
  if (value === 'workspace-replace-last') return 'workspace-replace-last'
  return value === 'content-area' ? 'content-area' : MARKDOWN_LINK_OPEN_MODE_DEFAULT
}

export function readMarkdownLinkOpenMode(): MarkdownLinkOpenMode {
  try {
    if (typeof window === 'undefined') return MARKDOWN_LINK_OPEN_MODE_DEFAULT
    const storage = window.localStorage
    if (!storage) return MARKDOWN_LINK_OPEN_MODE_DEFAULT
    return normalizeMarkdownLinkOpenMode(storage.getItem(STORAGE_KEY))
  } catch {
    return MARKDOWN_LINK_OPEN_MODE_DEFAULT
  }
}

export function saveMarkdownLinkOpenMode(mode: MarkdownLinkOpenMode): MarkdownLinkOpenMode {
  const normalized = normalizeMarkdownLinkOpenMode(mode)
  try {
    if (typeof window !== 'undefined') {
      const storage = window.localStorage
      if (storage) {
        if (normalized === MARKDOWN_LINK_OPEN_MODE_DEFAULT) storage.removeItem(STORAGE_KEY)
        else storage.setItem(STORAGE_KEY, normalized)
      }
    }
  } catch {
    // localStorage 不可用时静默忽略，仅当前会话内生效
  }
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT))
  } catch {
    // 事件派发不可用时忽略
  }
  return normalized
}

/** 订阅打开方式变化（同窗口自定义事件 + 跨窗口 storage 事件）。 */
export function subscribeMarkdownLinkOpenMode(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener()
  }
  window.addEventListener(CHANGE_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useMarkdownLinkOpenMode(): [MarkdownLinkOpenMode, (next: MarkdownLinkOpenMode) => void] {
  const [mode, setMode] = useState<MarkdownLinkOpenMode>(() => readMarkdownLinkOpenMode())
  useEffect(() => subscribeMarkdownLinkOpenMode(() => setMode(readMarkdownLinkOpenMode())), [])

  const updateMode = useCallback((next: MarkdownLinkOpenMode) => {
    const normalized = saveMarkdownLinkOpenMode(next)
    setMode(normalized)
  }, [])

  return [mode, updateMode]
}
