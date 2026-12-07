import { Type } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { MARKDOWN_PREVIEW_FONT_SIZE_MAX, MARKDOWN_PREVIEW_FONT_SIZE_MIN, MARKDOWN_PREVIEW_FONT_SIZE_STEP, normalizeMarkdownPreviewFontSize, readMarkdownPreviewFontSize, saveMarkdownPreviewFontSize } from '../lib/markdownPreviewFontSize'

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
  }, [])
  return [fontSize, commit]
}

type MarkdownPreviewFontSizeControlProps = {
  value: number
  onChange: (fontSize: number) => void
  /** 额外类名：用于跟随宿主工具栏的控件尺寸（如文件预览页头部卡片的 32px 按钮）。 */
  className?: string
}

/**
 * 预览顶部字号入口：默认只有一个按钮，点开后出现输入框，
 * 输入框上滚轮即逐级增减（与表格弹窗宽度控件同一手感）。
 */
export function MarkdownPreviewFontSizeControl({ value, onChange, className }: MarkdownPreviewFontSizeControlProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(() => String(value))
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [open])

  // 外部（滚轮 / 打开面板）改动字号时同步输入框文案。
  useEffect(() => {
    setDraft(String(value))
  }, [value])

  // React 对 wheel 合成事件使用 passive listener，无法 preventDefault，
  // 因此用原生 listener 实现滚轮步进并阻止外层滚动。
  useEffect(() => {
    const input = inputRef.current
    if (!open || !input) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const step = event.deltaY < 0 ? MARKDOWN_PREVIEW_FONT_SIZE_STEP : -MARKDOWN_PREVIEW_FONT_SIZE_STEP
      onChange(normalizeMarkdownPreviewFontSize(value + step))
    }
    input.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      input.removeEventListener('wheel', onWheel)
    }
  }, [onChange, open, value])

  // 输入过程中不做范围钳制，否则「1」会被立刻改写成「12」；越界值等回车/失焦再兜。
  const handleDraftChange = (raw: string) => {
    setDraft(raw)
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed) || parsed < MARKDOWN_PREVIEW_FONT_SIZE_MIN || parsed > MARKDOWN_PREVIEW_FONT_SIZE_MAX) return
    onChange(parsed)
  }

  const flushDraft = () => {
    const parsed = Number.parseInt(draft, 10)
    onChange(Number.isFinite(parsed) ? parsed : value)
  }

  const close = (revert: boolean) => {
    if (revert) setDraft(String(value))
    else flushDraft()
    setOpen(false)
  }

  const hint = t('codeWorkspace.markdownFontSizeHint')

  return (
    <div
      className={['code-editor-preview-mode-btn', 'gap-1.5', 'whitespace-nowrap', open ? 'is-active' : '', className].filter(Boolean).join(' ')}
      title={hint}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        close(false)
      }}
    >
      <button type="button" className="inline-flex items-center gap-1.5 text-inherit" aria-expanded={open} aria-label={t('codeWorkspace.markdownFontSize')} title={hint} onClick={() => (open ? close(false) : setOpen(true))}>
        <Type className="h-3.5 w-3.5" />
        {t('codeWorkspace.markdownFontSize')}
      </button>
      {open && (
        <>
          <input
            ref={inputRef}
            type="number"
            min={MARKDOWN_PREVIEW_FONT_SIZE_MIN}
            max={MARKDOWN_PREVIEW_FONT_SIZE_MAX}
            step={MARKDOWN_PREVIEW_FONT_SIZE_STEP}
            value={draft}
            spellCheck={false}
            aria-label={t('codeWorkspace.markdownFontSize')}
            onChange={(event) => handleDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                close(true)
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                close(false)
              }
            }}
            className="w-9 bg-transparent text-right text-xs tabular-nums text-[color:var(--color-foreground)] outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <span className="text-[11px] opacity-70">px</span>
        </>
      )}
    </div>
  )
}
