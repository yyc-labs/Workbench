import { useCallback, useEffect, useRef, useState } from 'react'
import { normalizePreviewFontSize, PREVIEW_FONT_SIZE_DEFAULT } from 'workbench-file-preview'

/**
 * 手机端文件预览字号偏好：Markdown / 代码 / CSV 共用一份，写入 localStorage。
 *
 * 双指手势会在短时间内连续提交，落盘做 150ms 合并；卸载前把最后一次待写入值补上，
 * 避免「调完字号立刻退出」丢掉设置。
 */
const STORAGE_KEY = 'workbenchRemote.preview-font-size'

export function readPreviewFontSize(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return PREVIEW_FONT_SIZE_DEFAULT
    return normalizePreviewFontSize(Number.parseFloat(raw))
  } catch {
    return PREVIEW_FONT_SIZE_DEFAULT
  }
}

function writePreviewFontSize(fontSize: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(normalizePreviewFontSize(fontSize)))
  } catch {
    // localStorage 不可用时只影响下次启动的默认值，不阻断预览。
  }
}

export function usePreviewFontSize(): [number, (next: number) => void] {
  const [fontSize, setFontSize] = useState<number>(readPreviewFontSize)
  const timerRef = useRef<number | null>(null)
  const pendingRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      if (pendingRef.current !== null) writePreviewFontSize(pendingRef.current)
    },
    [],
  )

  const commit = useCallback((next: number) => {
    const normalized = normalizePreviewFontSize(next)
    setFontSize(normalized)
    pendingRef.current = normalized
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      pendingRef.current = null
      writePreviewFontSize(normalized)
    }, 150)
  }, [])

  return [fontSize, commit]
}
