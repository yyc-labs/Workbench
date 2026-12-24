import { Type } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useI18n } from '../i18n'
import { MARKDOWN_PREVIEW_FONT_SIZE_MAX, MARKDOWN_PREVIEW_FONT_SIZE_MIN, MARKDOWN_PREVIEW_FONT_SIZE_STEP, normalizeMarkdownPreviewFontSize, readMarkdownPreviewFontSize, saveMarkdownPreviewFontSize } from '../lib/markdownPreviewFontSize'
import { showScaleChange } from './ScaleChangeCapsule'
import { MarkdownPreviewNumberControl } from './MarkdownPreviewNumberControl'

/**
 * markdown 预览字号偏好：写入即持久化到 localStorage，
 * Code 页 md 预览与 Markdown 文档预览共用同一份设置。
 */
export function useMarkdownPreviewFontSize(): [number, (fontSize: number) => void] {
  const [fontSize, setFontSize] = useState<number>(() => readMarkdownPreviewFontSize())
  const commit = useCallback((next: number) => {
    const normalized = normalizeMarkdownPreviewFontSize(next)
    setFontSize(normalized)
    saveMarkdownPreviewFontSize(normalized)
    showScaleChange({ kind: 'font', preview: normalized })
  }, [])
  return [fontSize, commit]
}

type MarkdownPreviewFontSizeControlProps = {
  value: number
  onChange: (fontSize: number) => void
  /** 额外类名：用于跟随宿主工具栏的控件尺寸（如文件预览页头部卡片的 32px 按钮）。 */
  className?: string
}

/** 预览顶部字号入口，行为与观感沿用通用数值控件。 */
export function MarkdownPreviewFontSizeControl({ value, onChange, className }: MarkdownPreviewFontSizeControlProps) {
  const { t } = useI18n()
  return <MarkdownPreviewNumberControl icon={Type} label={t('codeWorkspace.markdownFontSize')} hint={t('codeWorkspace.markdownFontSizeHint')} value={value} min={MARKDOWN_PREVIEW_FONT_SIZE_MIN} max={MARKDOWN_PREVIEW_FONT_SIZE_MAX} step={MARKDOWN_PREVIEW_FONT_SIZE_STEP} onChange={onChange} className={className} />
}
