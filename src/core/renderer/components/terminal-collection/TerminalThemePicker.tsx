import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTerminalThemePreference } from '../../hooks/useTerminalThemePreference'
import { useI18n } from '../../i18n'
import type { MessageKey } from '../../i18n/messages'
import type { TerminalThemePreference } from '../../lib/terminalPreferences'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, useDropdownLayer } from '../ui/dropdown'

const THEME_OPTIONS: ReadonlyArray<{
  value: TerminalThemePreference
  icon: typeof Monitor
  labelKey: MessageKey
}> = [
  { value: 'auto', icon: Monitor, labelKey: 'terminalCollection.terminalThemeAuto' },
  { value: 'light', icon: Sun, labelKey: 'terminalCollection.terminalThemeLight' },
  { value: 'dark', icon: Moon, labelKey: 'terminalCollection.terminalThemeDark' },
]

const POPOVER_WIDTH = 168

/** 终端面板 header 的终端主题入口：auto 跟随应用，light/dark 独立覆盖终端配色。 */
export function TerminalThemePicker() {
  const { t } = useI18n()
  const [preference, setPreference] = useTerminalThemePreference()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  const { layout } = useDropdownLayer({
    open,
    onClose: close,
    triggerRef,
    contentRef,
    preferredMaxHeight: 180,
    minWidth: POPOVER_WIDTH,
    gap: 6,
    align: 'end',
    matchTriggerWidth: false,
  })

  const CurrentIcon = preference === 'light' ? Sun : preference === 'dark' ? Moon : Monitor

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="quiet-control inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
        title={t('terminalCollection.terminalTheme')}
        aria-label={t('terminalCollection.terminalTheme')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <CurrentIcon className="h-3.5 w-3.5" />
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={contentRef}
              role="menu"
              aria-label={t('terminalCollection.terminalTheme')}
              className={`${dropdownSurfaceClassName} flex flex-col gap-0.5`}
              style={{
                ...dropdownSurfaceStyle,
                ...(layout ? { top: layout.top, left: layout.left, width: layout.width, maxHeight: layout.maxHeight } : { top: -9999, left: -9999, width: POPOVER_WIDTH }),
              }}
            >
              <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('terminalCollection.terminalTheme')}</p>
              {THEME_OPTIONS.map((option) => {
                const active = option.value === preference
                const Icon = option.icon
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`flex items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-xs transition-colors ${
                      active ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]'
                    }`}
                    onClick={() => {
                      setPreference(option.value)
                      close()
                    }}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{t(option.labelKey)}</span>
                    {active ? <Check className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" /> : null}
                  </button>
                )
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
