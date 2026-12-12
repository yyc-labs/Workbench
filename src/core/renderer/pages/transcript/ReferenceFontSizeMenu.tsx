import { Minus, Plus, RotateCcw } from 'lucide-react'
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import { referenceFontSizeSpec, type ReferenceFontKind } from '../../lib/referenceFontSize'

type ReferenceFontSizeMenuProps = {
  x: number
  y: number
  kind: ReferenceFontKind
  value: number
  onChange: (next: number) => void
  onClose: () => void
}

const MENU_WIDTH = 208
const MENU_HEIGHT = 186
const VIEWPORT_PADDING = 8

/** 「代码查看」面板的右键字号菜单：增减/重置即时生效，Ctrl+滚轮是同一套数值。 */
export function ReferenceFontSizeMenu({ x, y, kind, value, onChange, onClose }: ReferenceFontSizeMenuProps) {
  const { t } = useI18n()
  const spec = referenceFontSizeSpec(kind)
  const left = Math.min(Math.max(VIEWPORT_PADDING, x), window.innerWidth - MENU_WIDTH - VIEWPORT_PADDING)
  const top = Math.min(Math.max(VIEWPORT_PADDING, y), window.innerHeight - MENU_HEIGHT - VIEWPORT_PADDING)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = () => onClose()
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [onClose])

  // 滚动即关闭，scroll 不冒泡，需在 window 捕获阶段监听。
  useEffect(() => {
    const onScroll = () => onClose()
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [onClose])

  const actionClassName = 'flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[12px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent'

  return createPortal(
    <div
      className="fixed z-[9998] w-[208px] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-1.5 shadow-[var(--shadow-popover)]"
      style={{ top, left }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <span className="text-[10.5px] font-medium text-[color:var(--color-muted-foreground)]">{t('referenceDrawer.fontSizeTitle')}</span>
        <span className="font-mono text-[11px] text-[color:var(--color-foreground)]">{value}px</span>
      </div>
      <button type="button" className={actionClassName} onClick={() => onChange(value + spec.step)} disabled={value >= spec.max}>
        <Plus className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
        {t('referenceDrawer.fontSizeIncrease')}
      </button>
      <button type="button" className={`${actionClassName} mt-0.5`} onClick={() => onChange(value - spec.step)} disabled={value <= spec.min}>
        <Minus className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
        {t('referenceDrawer.fontSizeDecrease')}
      </button>
      <button type="button" className={`${actionClassName} mt-0.5`} onClick={() => onChange(spec.defaultValue)} disabled={value === spec.defaultValue}>
        <RotateCcw className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
        {t('referenceDrawer.fontSizeReset')}
      </button>
      <p className="px-2.5 pb-0.5 pt-1 text-[10px] text-[color:var(--color-muted-foreground)]">{t('referenceDrawer.fontSizeHint')}</p>
    </div>,
    document.body,
  )
}
