import { Check, ChevronDown, Code2, Columns2, Eye, type LucideIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import type { TranscriptViewerMode } from '../../../shared/types'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, useDropdownLayer } from '../../components/ui/dropdown'
import type { InterpolationValues, MessageKey } from '../../i18n/messages'

type TranscriptModeMenuProps = {
  mode: TranscriptViewerMode
  /** 窄视口下分栏不可用：与正文的隐藏逻辑保持一致，菜单里以禁用态展示。 */
  isNarrowViewport: boolean
  onChange: (mode: TranscriptViewerMode) => void
  t: (key: MessageKey, values?: InterpolationValues) => string
}

type ModeOption = {
  value: TranscriptViewerMode
  icon: LucideIcon
  labelKey: MessageKey
}

const MODE_OPTIONS: ModeOption[] = [
  { value: 'preview', icon: Eye, labelKey: 'transcript.preview' },
  { value: 'editor', icon: Code2, labelKey: 'transcript.editor' },
  { value: 'split', icon: Columns2, labelKey: 'transcript.split' },
]

const MENU_MIN_WIDTH = 172

/** 转录正文的查看方式入口：三档合成一个下拉，窄栏里不再挤占头部一行。 */
export function TranscriptModeMenu({ mode, isNarrowViewport, onChange, t }: TranscriptModeMenuProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const { layout } = useDropdownLayer({
    open,
    onClose: () => setOpen(false),
    triggerRef,
    contentRef,
    align: 'end',
    matchTriggerWidth: false,
    minWidth: MENU_MIN_WIDTH,
    preferredMaxHeight: 240,
  })

  const activeOption = MODE_OPTIONS.find((option) => option.value === mode) ?? MODE_OPTIONS[0]
  const ActiveIcon = activeOption.icon

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t(activeOption.labelKey)}
        className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors ${
          open ? 'border-[color:var(--color-primary)]/45 bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'border-[color:var(--color-border)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
        }`}
      >
        <ActiveIcon className="h-3.5 w-3.5" />
        {t(activeOption.labelKey)}
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open ? (
        <div
          ref={contentRef}
          role="menu"
          className={dropdownSurfaceClassName}
          style={{
            ...dropdownSurfaceStyle,
            top: layout?.top ?? 0,
            left: layout?.left ?? 0,
            width: layout?.width ?? MENU_MIN_WIDTH,
            maxHeight: layout?.maxHeight ?? 240,
            visibility: layout ? 'visible' : 'hidden',
          }}
        >
          <div className="max-h-[inherit] overflow-y-auto">
            {MODE_OPTIONS.map((option) => {
              const OptionIcon = option.icon
              const isActive = option.value === mode
              const disabled = option.value === 'split' && isNarrowViewport
              return (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isActive}
                  disabled={disabled}
                  onClick={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                  className={`flex w-full items-center gap-2 rounded-[13px] px-3 py-2 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    isActive ? 'bg-[color:var(--color-accent)] font-medium text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'
                  }`}
                >
                  <OptionIcon className="h-3.5 w-3.5 shrink-0" />
                  <span className="flex-1">{t(option.labelKey)}</span>
                  {isActive ? <Check className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" /> : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </>
  )
}
