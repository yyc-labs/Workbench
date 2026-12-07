import type { LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

type MarkdownPreviewNumberControlProps = {
  icon: LucideIcon
  label: string
  hint: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  /** 额外类名：用于跟随宿主工具栏的控件尺寸。 */
  className?: string
}

/**
 * markdown 预览数值入口（字号、左右留白共用）：默认只有一个按钮，点开后出现输入框，
 * 输入框上滚轮即逐级增减（与表格弹窗宽度控件同一手感）。
 */
export function MarkdownPreviewNumberControl({ icon: Icon, label, hint, value, min, max, step, onChange, className }: MarkdownPreviewNumberControlProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(() => String(value))
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [open])

  // 外部（滚轮 / 打开面板）改动数值时同步输入框文案。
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
      const delta = event.deltaY < 0 ? step : -step
      onChange(Math.min(max, Math.max(min, Math.round(value + delta))))
    }
    input.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      input.removeEventListener('wheel', onWheel)
    }
  }, [max, min, onChange, open, step, value])

  // 输入过程中不做范围钳制，否则「1」会被立刻改写成「12」之类；越界值等回车/失焦再兜。
  const handleDraftChange = (raw: string) => {
    setDraft(raw)
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) return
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

  return (
    <div
      className={['code-editor-preview-mode-btn', 'gap-1.5', 'whitespace-nowrap', open ? 'is-active' : '', className].filter(Boolean).join(' ')}
      title={hint}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        close(false)
      }}
    >
      <button type="button" className="inline-flex items-center gap-1.5 text-inherit" aria-expanded={open} aria-label={label} title={hint} onClick={() => (open ? close(false) : setOpen(true))}>
        <Icon className="h-3.5 w-3.5" />
        {label}
      </button>
      {open && (
        <>
          <input
            ref={inputRef}
            type="number"
            min={min}
            max={max}
            step={step}
            value={draft}
            spellCheck={false}
            aria-label={label}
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
