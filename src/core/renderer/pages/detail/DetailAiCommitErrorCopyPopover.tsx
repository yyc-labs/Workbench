import { Check, ClipboardCopy, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Checkbox } from '../../components/ui/checkbox'
import { useI18n } from '../../i18n'
import type { ErrorReportItem } from './detail.errorReport'

type DetailAiCommitErrorCopyPopoverProps = {
  x: number
  y: number
  items: ErrorReportItem[]
  initialPickedIds: string[]
  onCopy: (items: ErrorReportItem[]) => Promise<boolean>
  onClose: () => void
}

type CopyFeedback = 'idle' | 'copied' | 'failed'

const POPOVER_WIDTH = 360
const VIEWPORT_PADDING = 10
const POINTER_GAP = 8
const LIST_MAX_HEIGHT = 252
const ROW_ESTIMATED_HEIGHT = 46
const FEEDBACK_DURATION_MS = 1400
const CLOSE_AFTER_COPY_MS = 650

/** 右键「复制报错」的轻量浮层：勾选最近几条报错后合并复制。 */
export function DetailAiCommitErrorCopyPopover({ x, y, items, initialPickedIds, onCopy, onClose }: DetailAiCommitErrorCopyPopoverProps) {
  const { t } = useI18n()
  const [pickedIds, setPickedIds] = useState<string[]>(initialPickedIds)
  const [feedback, setFeedback] = useState<CopyFeedback>('idle')
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const feedbackTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && popoverRef.current?.contains(target)) return
      onClose()
    }
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [onClose])

  const estimatedHeight = 92 + Math.min(LIST_MAX_HEIGHT, items.length * ROW_ESTIMATED_HEIGHT)
  const height = measuredHeight ?? estimatedHeight
  const width = Math.min(POPOVER_WIDTH, Math.max(240, window.innerWidth - VIEWPORT_PADDING * 2))
  const left = Math.min(Math.max(VIEWPORT_PADDING, x), window.innerWidth - width - VIEWPORT_PADDING)
  const spaceBelow = window.innerHeight - y - POINTER_GAP - VIEWPORT_PADDING
  const opensUpward = spaceBelow < height && y > spaceBelow
  const top = opensUpward ? Math.max(VIEWPORT_PADDING, y - height - POINTER_GAP) : Math.min(y + POINTER_GAP, window.innerHeight - height - VIEWPORT_PADDING)

  useLayoutEffect(() => {
    const element = popoverRef.current
    if (!element) return
    const next = element.offsetHeight
    setMeasuredHeight((prev) => (prev === next ? prev : next))
  })

  const selectedItems = items.filter((item) => pickedIds.includes(item.id))
  const allPicked = items.length > 0 && selectedItems.length === items.length

  const flash = useCallback((next: Exclude<CopyFeedback, 'idle'>) => {
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
    setFeedback(next)
    feedbackTimerRef.current = window.setTimeout(() => setFeedback('idle'), FEEDBACK_DURATION_MS)
  }, [])

  const togglePicked = (id: string) => {
    setPickedIds((prev) => (prev.includes(id) ? prev.filter((itemId) => itemId !== id) : [...prev, id]))
  }

  const copySelected = async () => {
    const copied = await onCopy(selectedItems)
    if (!copied) {
      flash('failed')
      return
    }
    setFeedback('copied')
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, CLOSE_AFTER_COPY_MS)
  }

  return createPortal(
    <div
      ref={popoverRef}
      className="fixed rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/98 text-[color:var(--color-popover-foreground)] shadow-[var(--shadow-popover)] backdrop-blur-[18px]"
      style={{ top, left, width, zIndex: 9998, WebkitBackdropFilter: 'saturate(160%) blur(18px)' }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      role="dialog"
      aria-label={t('detail.middlePanelCopyErrors')}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 pb-1 pt-2">
        <span className="text-[11px] font-semibold text-[color:var(--color-foreground)]">{t('detail.middlePanelCopyErrors')}</span>
        <button type="button" className="text-[10.5px] font-medium text-[color:var(--color-primary)] transition-opacity hover:opacity-80" onClick={() => setPickedIds(allPicked ? [] : items.map((item) => item.id))}>
          {allPicked ? t('detail.middlePanelCopyErrorsClearSelection') : t('detail.middlePanelCopyErrorsSelectAll')}
        </button>
      </div>

      <div className="overflow-y-auto px-1.5" style={{ maxHeight: LIST_MAX_HEIGHT }}>
        {items.length === 0 && <p className="px-2 py-4 text-center text-[11.5px] text-[color:var(--color-muted-foreground)]">{t('detail.middlePanelCopyErrorsEmpty')}</p>}
        {items.map((item) => {
          const picked = pickedIds.includes(item.id)
          return (
            <label key={item.id} className="flex cursor-pointer items-start gap-2 rounded-[11px] px-1.5 py-1.5 transition-colors hover:bg-[color:var(--color-accent)]/60">
              <Checkbox className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={picked} onChange={() => togglePicked(item.id)} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 truncate text-[12px] font-medium text-[color:var(--color-foreground)]">{item.title}</span>
                  {item.time && <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]/70">{item.time}</span>}
                </span>
                {item.preview && (
                  <span className="mt-0.5 block truncate text-[10.5px] text-[color:var(--color-muted-foreground)]" title={item.preview}>
                    {item.preview}
                  </span>
                )}
              </span>
            </label>
          )
        })}
      </div>

      <div className="mt-0.5 flex items-center justify-between gap-2 border-t border-[color:var(--color-border)]/70 px-2.5 py-1.5">
        <span className="text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.middlePanelCopyErrorsSelectedCount', { count: selectedItems.length })}</span>
        <button
          type="button"
          className="inline-flex h-7 items-center justify-center gap-1.5 rounded-full bg-primary px-3 text-[11px] font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
          disabled={selectedItems.length === 0 || feedback !== 'idle'}
          onClick={() => {
            void copySelected()
          }}
        >
          <span key={feedback} className={feedback === 'idle' ? 'inline-flex' : 'log-error-copy-confirm inline-flex'}>
            {feedback === 'copied' ? <Check className="h-3 w-3" /> : feedback === 'failed' ? <X className="h-3 w-3" /> : <ClipboardCopy className="h-3 w-3" />}
          </span>
          {feedback === 'copied' ? t('detail.middlePanelCopyErrorsCopied') : feedback === 'failed' ? t('detail.middlePanelCopyErrorsFailedShort') : t('detail.middlePanelCopyErrorsConfirm')}
        </button>
      </div>
    </div>,
    document.body,
  )
}
