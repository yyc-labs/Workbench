import { MoveHorizontal } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useI18n } from '../i18n'
import { MARKDOWN_PREVIEW_SIDE_GAP_MAX, MARKDOWN_PREVIEW_SIDE_GAP_MIN, MARKDOWN_PREVIEW_SIDE_GAP_STEP, normalizeMarkdownPreviewSideGap, readMarkdownPreviewSideGap, saveMarkdownPreviewSideGap } from '../lib/markdownPreviewSideGap'
import { MarkdownPreviewNumberControl } from './MarkdownPreviewNumberControl'

/**
 * markdown 预览左右留白偏好：写入即持久化到 localStorage，
 * 转录页预览、Code 页 md 预览与 Markdown 文档预览共用同一份设置。
 */
export function useMarkdownPreviewSideGap(): [number, (sideGap: number) => void] {
  const [sideGap, setSideGap] = useState<number>(() => readMarkdownPreviewSideGap())
  const commit = useCallback((next: number) => {
    const normalized = normalizeMarkdownPreviewSideGap(next)
    setSideGap(normalized)
    saveMarkdownPreviewSideGap(normalized)
  }, [])
  return [sideGap, commit]
}

type MarkdownPreviewSideGapControlProps = {
  value: number
  onChange: (sideGap: number) => void
  /** 额外类名：用于跟随宿主工具栏的控件尺寸。 */
  className?: string
}

/** 预览左右留白入口，决定正文两侧的横向内边距（px）。 */
export function MarkdownPreviewSideGapControl({ value, onChange, className }: MarkdownPreviewSideGapControlProps) {
  const { t } = useI18n()
  return <MarkdownPreviewNumberControl icon={MoveHorizontal} label={t('codeWorkspace.markdownSideGap')} hint={t('codeWorkspace.markdownSideGapHint')} value={value} min={MARKDOWN_PREVIEW_SIDE_GAP_MIN} max={MARKDOWN_PREVIEW_SIDE_GAP_MAX} step={MARKDOWN_PREVIEW_SIDE_GAP_STEP} onChange={onChange} className={className} />
}
