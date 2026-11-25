import { useEffect, useState } from 'react'
import { MONACO_EDITOR_FONT_SIZE_EVENT, readMonacoEditorFontSizePreference } from '../lib/monacoFontPreference'

// 与代码编辑器字号偏好保持同步：首次读取 localStorage，之后跟随编辑器字号变更事件热更新。
export function useMonacoEditorFontSize(): number {
  const [fontSize, setFontSize] = useState(() => readMonacoEditorFontSizePreference())

  useEffect(() => {
    const handleChange = () => setFontSize(readMonacoEditorFontSizePreference())
    window.addEventListener(MONACO_EDITOR_FONT_SIZE_EVENT, handleChange)
    return () => window.removeEventListener(MONACO_EDITOR_FONT_SIZE_EVENT, handleChange)
  }, [])

  return fontSize
}
