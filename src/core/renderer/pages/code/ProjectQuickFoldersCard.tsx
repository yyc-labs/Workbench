import { FolderOpen, ListEnd, ListStart, Settings2, Zap } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, type ReactNode, memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectQuickFolder } from '../../../shared/types'
import { useI18n } from '../../i18n'

type ProjectQuickFoldersCardProps = {
  folders: ProjectQuickFolder[]
  onActivate: (folder: ProjectQuickFolder) => void
  onManage: () => void
  children: ReactNode
}

const VIEWPORT_PADDING = 12
const TRIGGER_GAP = 6
const HIDE_DELAY_MS = 160
const CARD_WIDTH = 320
const CARD_MAX_HEIGHT = 400

function targetIcon(target: ProjectQuickFolder['target']) {
  if (target === 'first-child') return <ListStart className="h-3.5 w-3.5" />
  if (target === 'last-child') return <ListEnd className="h-3.5 w-3.5" />
  return <Zap className="h-3.5 w-3.5" />
}

function ProjectQuickFoldersCardInner({ folders, onActivate, onManage, children }: ProjectQuickFoldersCardProps) {
  const { t } = useI18n()
  const [show, setShow] = useState(false)
  const [layout, setLayout] = useState({ top: 0, left: 0, width: CARD_WIDTH, maxHeight: CARD_MAX_HEIGHT })
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverStateRef = useRef({ trigger: false, card: false })

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const isWithinCardArea = useCallback((target: EventTarget | null) => {
    return target instanceof Node && Boolean(triggerRef.current?.contains(target) || cardRef.current?.contains(target))
  }, [])

  const scheduleHide = useCallback(() => {
    clearHideTimer()
    hideTimerRef.current = setTimeout(() => {
      if (hoverStateRef.current.trigger || hoverStateRef.current.card) return
      if (cardRef.current?.contains(document.activeElement)) return
      setShow(false)
    }, HIDE_DELAY_MS)
  }, [clearHideTimer])

  const updateLayout = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.min(CARD_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2)
    const top = Math.max(VIEWPORT_PADDING, Math.min(rect.bottom + TRIGGER_GAP, window.innerHeight - VIEWPORT_PADDING - 120))
    const maxHeight = Math.max(96, Math.min(CARD_MAX_HEIGHT, window.innerHeight - top - VIEWPORT_PADDING))
    const left = Math.max(VIEWPORT_PADDING, Math.min(rect.left, window.innerWidth - VIEWPORT_PADDING - width))
    setLayout((prev) => (prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight ? prev : { top, left, width, maxHeight }))
  }, [])

  const handleTriggerEnter = useCallback(() => {
    hoverStateRef.current.trigger = true
    clearHideTimer()
    updateLayout()
    setShow(true)
  }, [clearHideTimer, updateLayout])

  const handleTriggerClick = useCallback(() => {
    clearHideTimer()
    setShow(false)
    onManage()
  }, [clearHideTimer, onManage])

  const handleTriggerLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.trigger = false
    if (event.relatedTarget instanceof Node && isWithinCardArea(event.relatedTarget)) return
    scheduleHide()
  }

  const handleCardEnter = () => {
    hoverStateRef.current.card = true
    clearHideTimer()
  }

  const handleCardLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.card = false
    if (event.relatedTarget instanceof Node && isWithinCardArea(event.relatedTarget)) return
    scheduleHide()
  }

  const activate = useCallback(
    (folder: ProjectQuickFolder) => {
      setShow(false)
      onActivate(folder)
    },
    [onActivate],
  )

  const manage = useCallback(() => {
    setShow(false)
    onManage()
  }, [onManage])

  useEffect(() => {
    if (!show) {
      hoverStateRef.current = { trigger: false, card: false }
      return
    }
    const handleReposition = () => updateLayout()
    const handlePointerDown = (event: globalThis.MouseEvent) => {
      if (isWithinCardArea(event.target)) return
      setShow(false)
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
  }, [isWithinCardArea, show, updateLayout])

  useEffect(() => {
    return () => {
      clearHideTimer()
    }
  }, [clearHideTimer])

  return (
    <div ref={triggerRef} className="relative inline-flex" onMouseEnter={handleTriggerEnter} onMouseLeave={handleTriggerLeave} onClick={handleTriggerClick}>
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
              aria-label={t('codeWorkspace.quickFoldersTitle')}
              onMouseEnter={handleCardEnter}
              onMouseLeave={handleCardLeave}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex shrink-0 items-center gap-2 border-b border-[color:var(--color-border)] px-3 py-2">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
                <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.quickFoldersCardTitle')}</span>
                <button
                  type="button"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  onClick={manage}
                  title={t('codeWorkspace.quickFoldersManage')}
                  aria-label={t('codeWorkspace.quickFoldersManage')}
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-1.5 py-1.5" style={{ overscrollBehavior: 'contain' }}>
                {folders.length === 0 ? (
                  <p className="px-2 py-3 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.quickFoldersEmpty')}</p>
                ) : (
                  <div className="grid min-w-0 gap-0.5">
                    {folders.map((folder) => (
                      <button type="button" key={folder.id} className="flex min-w-0 items-center gap-2 rounded-[13px] px-2.5 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => activate(folder)} title={folder.relativePath}>
                        <span className="shrink-0 text-[color:var(--color-muted-foreground)]">{targetIcon(folder.target)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] text-[color:var(--color-foreground)]">{folder.name}</span>
                          <span className="code-quick-card-path block truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">{folder.relativePath}</span>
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

export const ProjectQuickFoldersCard = memo(ProjectQuickFoldersCardInner)
