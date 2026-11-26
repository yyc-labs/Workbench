import { Bot, GitCommitHorizontal, Loader2, type LucideIcon, RotateCcw, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import type { AiCommitStatus } from './detail.types'

type RailSection = {
  id: string
  icon: LucideIcon
  title: string
  content: ReactNode
}

type DetailAiCommitRightRailProps = {
  aiCommitBlockedReason: string | null
  aiCommitCanceling: boolean
  aiCommitStatus: AiCommitStatus
  aiCommitUndoAuthActive: boolean
  aiCommitUndoAvailable: boolean
  aiCommitUndoRunning: boolean
  buttonRef: MutableRefObject<HTMLButtonElement | null>
  commitBlockedReason: string | null
  commitPending: boolean
  commitUndoRunning: boolean
  isAiEnabled: boolean
  onCancel: () => void
  onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onOpenCommit: () => void
  onRun: () => void
  onUndo: () => void
  sections: RailSection[]
}

const POPOVER_WIDTH = 340
const VIEWPORT_PADDING = 10
const ANCHOR_GAP = 8

/** 编辑器打开时的右侧极简窄条：卡片入口收进浮层，主提交动作常驻底部。 */
export function DetailAiCommitRightRail({
  aiCommitBlockedReason,
  aiCommitCanceling,
  aiCommitStatus,
  aiCommitUndoAuthActive,
  aiCommitUndoAvailable,
  aiCommitUndoRunning,
  buttonRef,
  commitBlockedReason,
  commitPending,
  commitUndoRunning,
  isAiEnabled,
  onCancel,
  onContextMenu,
  onOpenCommit,
  onRun,
  onUndo,
  sections,
}: DetailAiCommitRightRailProps) {
  const { t } = useI18n()
  const [openSectionId, setOpenSectionId] = useState<string | null>(null)
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null)
  const openSection = openSectionId ? (sections.find((section) => section.id === openSectionId) ?? null) : null

  const toggleSection = (event: ReactMouseEvent<HTMLButtonElement>, section: RailSection) => {
    if (openSectionId === section.id) {
      setOpenSectionId(null)
      return
    }
    setAnchorRect(event.currentTarget.getBoundingClientRect())
    setOpenSectionId(section.id)
  }

  const aiDisabled = aiCommitUndoRunning || Boolean(aiCommitBlockedReason) || (aiCommitStatus === 'running' && aiCommitCanceling)
  const aiToneClassName =
    aiCommitStatus === 'running' || aiCommitUndoAvailable
      ? 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)] hover:bg-[color:var(--color-warning-background)]/80'
      : aiCommitBlockedReason
        ? 'bg-[color:var(--color-warning-background)]/70 text-[color:var(--color-warning)] hover:bg-[color:var(--color-warning-background)]'
        : aiCommitStatus === 'error'
          ? 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]/80'
          : 'bg-primary text-[color:var(--color-primary-foreground)] hover:bg-primary-hover'
  const aiTitle = aiCommitUndoAvailable
    ? aiCommitUndoAuthActive
      ? t('detail.aiCommitUndoAuthActive')
      : t('detail.aiCommitUndoCurrent')
    : aiCommitStatus === 'running'
      ? aiCommitCanceling
        ? t('detail.aiCommitCancelling')
        : t('detail.aiCommitButtonHintRunning')
      : aiCommitBlockedReason
        ? t('detail.aiCommitButtonHintBlocked')
        : isAiEnabled
          ? t('detail.aiCommitButtonHintEnabled')
          : t('detail.aiCommitButtonHintDisabled')
  const commitDisabled = commitPending || commitUndoRunning || Boolean(commitBlockedReason)

  return (
    <>
      <div className="flex h-full w-[44px] shrink-0 flex-col items-center gap-1.5 overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-2">
        {sections.map((section) => {
          const Icon = section.icon
          const active = openSectionId === section.id
          return (
            <button
              key={section.id}
              type="button"
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${active ? 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
              onClick={(event) => toggleSection(event, section)}
              title={section.title}
            >
              <Icon className="h-4 w-4" />
            </button>
          )
        })}

        <div className="mt-auto flex flex-col items-center gap-1.5">
          <button
            ref={buttonRef}
            type="button"
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-70 ${aiToneClassName}`}
            disabled={aiDisabled}
            onClick={aiCommitUndoAvailable ? onUndo : aiCommitStatus === 'running' ? onCancel : onRun}
            onContextMenu={(event) => {
              if (aiCommitUndoAvailable || aiCommitBlockedReason || aiCommitStatus === 'running') {
                event.preventDefault()
                event.stopPropagation()
                return
              }
              onContextMenu(event)
            }}
            title={aiTitle}
          >
            {aiCommitUndoRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : aiCommitUndoAvailable ? <RotateCcw className="h-4 w-4" /> : aiCommitStatus === 'running' ? aiCommitCanceling ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
          </button>
          <button
            type="button"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
            disabled={commitDisabled}
            onClick={onOpenCommit}
            title={commitBlockedReason || t('detail.commitStagedActionHint')}
          >
            {commitPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCommitHorizontal className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {openSection && anchorRect ? (
        <RailSectionPopover anchorRect={anchorRect} title={openSection.title} onClose={() => setOpenSectionId(null)}>
          {openSection.content}
        </RailSectionPopover>
      ) : null}
    </>
  )
}

type RailSectionPopoverProps = {
  anchorRect: DOMRect
  title: string
  children: ReactNode
  onClose: () => void
}

function RailSectionPopover({ anchorRect, title, children, onClose }: RailSectionPopoverProps) {
  const { t } = useI18n()
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null)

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
      // Select 等浮层菜单挂在 body portal，点击它们不算「点外部」。
      if (target instanceof Element && target.closest('[role="listbox"]')) return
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

  const maxHeight = window.innerHeight - VIEWPORT_PADDING * 2
  const width = Math.min(POPOVER_WIDTH, Math.max(260, window.innerWidth - VIEWPORT_PADDING * 2))
  const height = Math.min(measuredHeight ?? 420, maxHeight)
  const left = Math.max(VIEWPORT_PADDING, anchorRect.left - width - ANCHOR_GAP)
  const top = Math.min(Math.max(VIEWPORT_PADDING, anchorRect.top - ANCHOR_GAP), window.innerHeight - height - VIEWPORT_PADDING)

  useLayoutEffect(() => {
    const element = popoverRef.current
    if (!element) return
    const next = element.offsetHeight
    setMeasuredHeight((prev) => (prev === next ? prev : next))
  })

  return createPortal(
    <div
      ref={popoverRef}
      className="fixed flex flex-col rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/98 text-[color:var(--color-popover-foreground)] shadow-[var(--shadow-popover)] backdrop-blur-[18px]"
      style={{ top, left, width, maxHeight, zIndex: 9998, WebkitBackdropFilter: 'saturate(160%) blur(18px)' }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      role="dialog"
      aria-label={title}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1 pt-2.5">
        <span className="min-w-0 truncate text-[11px] font-semibold text-[color:var(--color-foreground)]">{title}</span>
        <button type="button" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onClose} title={t('common.close')}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="min-h-0 space-y-2.5 overflow-y-auto p-2.5 pt-1">{children}</div>
    </div>,
    document.body,
  )
}
