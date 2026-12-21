import { Layers, Settings2 } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, type ReactNode, memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import type { WorkingSet } from './code.workingSets.model'

type WorkingSetQuickCardProps = {
  sets: WorkingSet[]
  activeId: string | null
  onActivate: (id: string) => void
  onManage: () => void
  children: ReactNode
}

const VIEWPORT_PADDING = 12
const TRIGGER_GAP = 6
const CARD_WIDTH = 320
const CARD_MAX_HEIGHT = 400

function WorkingSetQuickCardInner({ sets, activeId, onActivate, onManage, children }: WorkingSetQuickCardProps) {
  const { t } = useI18n()
  const [show, setShow] = useState(false)
  const [layout, setLayout] = useState({ top: 0, left: 0, width: CARD_WIDTH, maxHeight: CARD_MAX_HEIGHT })
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)

  const isWithin = useCallback((target: EventTarget | null) => target instanceof Node && Boolean(triggerRef.current?.contains(target) || cardRef.current?.contains(target)), [])

  const updateLayout = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.min(CARD_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2)
    const top = Math.max(VIEWPORT_PADDING, Math.min(rect.bottom + TRIGGER_GAP, window.innerHeight - VIEWPORT_PADDING - 120))
    const maxHeight = Math.max(96, Math.min(CARD_MAX_HEIGHT, window.innerHeight - top - VIEWPORT_PADDING))
    const left = Math.max(VIEWPORT_PADDING, Math.min(rect.left - width + rect.width, window.innerWidth - VIEWPORT_PADDING - width))
    setLayout((prev) => (prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight ? prev : { top, left, width, maxHeight }))
  }, [])

  const handleLeftClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (show) {
        setShow(false)
        return
      }
      updateLayout()
      setShow(true)
    },
    [show, updateLayout],
  )

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      event.preventDefault()
      event.stopPropagation()
      setShow(false)
      onManage()
    },
    [onManage],
  )

  useEffect(() => {
    if (!show) return
    const handleReposition = () => updateLayout()
    const handlePointerDown = (event: globalThis.MouseEvent) => {
      if (!isWithin(event.target)) setShow(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShow(false)
    }
    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isWithin, show, updateLayout])

  return (
    <div ref={triggerRef} data-working-set-strip="" className="relative inline-flex" onClick={handleLeftClick} onContextMenu={handleContextMenu}>
      {children}
      {show
        ? createPortal(
            <div
              ref={cardRef}
              data-app-route-card-extension=""
              className="fixed flex flex-col overflow-hidden rounded-[16px]"
              style={{
                top: layout.top,
                left: layout.left,
                width: layout.width,
                maxHeight: layout.maxHeight,
                zIndex: 9999,
                background: 'var(--color-popover)',
                border: '1px solid var(--color-border)',
                boxShadow: 'var(--shadow-popover)',
                backdropFilter: 'saturate(145%) blur(14px)',
                WebkitBackdropFilter: 'saturate(145%) blur(14px)',
              }}
              aria-label={t('codeWorkspace.workingSetsTitle')}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onContextMenu={(event) => event.preventDefault()}
            >
              <div className="flex shrink-0 items-center gap-2 border-b border-[color:var(--color-border)] px-3 py-2">
                <Layers className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
                <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.workingSetsTitle')}</span>
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  onClick={onManage}
                  title={t('codeWorkspace.workingSetManage')}
                  aria-label={t('codeWorkspace.workingSetManage')}
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-1.5 py-1.5" style={{ overscrollBehavior: 'contain' }}>
                {sets.length === 0 ? (
                  <p className="px-2 py-3 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.workingSetStripEmpty')}</p>
                ) : (
                  <div className="grid min-w-0 gap-0.5">
                    {sets.map((set) => (
                      <button
                        type="button"
                        key={set.id}
                        className={`flex min-w-0 items-center gap-2 rounded-[13px] px-2.5 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]${activeId === set.id ? ' bg-[color:var(--color-primary)]/8' : ''}`}
                        onClick={() => {
                          onActivate(set.id)
                          setShow(false)
                        }}
                        title={set.paths.join('\n')}
                        aria-pressed={activeId === set.id}
                      >
                        <span className="shrink-0 text-[color:var(--color-muted-foreground)]">
                          <Layers className="h-3.5 w-3.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] text-[color:var(--color-foreground)]">{set.name}</span>
                          <span className="block truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.workingSetPathCount', { count: set.paths.length })}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

export const WorkingSetQuickCard = memo(WorkingSetQuickCardInner)
