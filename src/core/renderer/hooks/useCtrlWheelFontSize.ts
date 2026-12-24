import { type RefObject, useEffect, useRef } from 'react'
import { ctrlWheelZoomDirection, isCtrlWheelZoomEvent } from '../../shared/guestGestureRelay'
import { showScaleChange } from '../components/ScaleChangeCapsule'
import { MARKDOWN_PREVIEW_FONT_SIZE_STEP, normalizeMarkdownPreviewFontSize } from '../lib/markdownPreviewFontSize'
import { clampMonacoEditorFontSize, readMonacoEditorFontSizePreference, writeMonacoEditorFontSizePreference } from '../lib/monacoFontPreference'

/**
 * Ctrl/Cmd+滚轮改字号的接入配置：按当前界面可见区域声明要调整哪几种字号。
 * 两种目标可单独启用，也可同时启用（如 Markdown 分屏预览）。
 */
export interface CtrlWheelFontSizeOptions {
  /** Markdown 预览可见：调整预览字号偏好。 */
  markdownPreview?: boolean
  /** Monaco 编辑器可见：调整编辑器字号偏好。 */
  monacoEditor?: boolean
  /** 当前 Markdown 预览字号，来自 `useMarkdownPreviewFontSize()`。 */
  markdownPreviewFontSize?: number
  /** 写入 Markdown 预览字号，来自 `useMarkdownPreviewFontSize()`。 */
  setMarkdownPreviewFontSize?: (fontSize: number) => void
}

/**
 * 一行接入 Ctrl/Cmd+滚轮调字号：捕获阶段拦下（passive: false），避免 Monaco
 * 或浏览器缩放抢走事件；只有声明了可见的字号目标时才拦截。
 * 具体字号偏好与边界由本 hook 统一处理，页面只需声明当前哪些区域可见。
 */
export function useCtrlWheelFontSize(targetRef: RefObject<HTMLElement | null>, options: CtrlWheelFontSizeOptions, resetKey?: unknown): void {
  const optionsRef = useRef(options)
  optionsRef.current = options
  useEffect(() => {
    const node = targetRef.current
    if (!node) return
    const handleWheel = (event: WheelEvent) => {
      if (!isCtrlWheelZoomEvent(event)) return
      const current = optionsRef.current
      if (!current.markdownPreview && !current.monacoEditor) return
      event.preventDefault()
      event.stopPropagation()
      const direction = ctrlWheelZoomDirection(event) === 'in' ? 1 : -1
      let nextEditor: number | undefined
      let nextPreview: number | undefined
      if (current.markdownPreview && current.markdownPreviewFontSize != null && current.setMarkdownPreviewFontSize) {
        nextPreview = normalizeMarkdownPreviewFontSize(current.markdownPreviewFontSize + direction * MARKDOWN_PREVIEW_FONT_SIZE_STEP)
        current.setMarkdownPreviewFontSize(nextPreview)
      }
      if (current.monacoEditor) {
        nextEditor = clampMonacoEditorFontSize(readMonacoEditorFontSizePreference() + direction)
        writeMonacoEditorFontSizePreference(nextEditor)
      }
      if (nextEditor != null || nextPreview != null) showScaleChange({ kind: 'font', editor: nextEditor, preview: nextPreview })
    }
    node.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    return () => node.removeEventListener('wheel', handleWheel, { capture: true })
  }, [targetRef, resetKey])
}
