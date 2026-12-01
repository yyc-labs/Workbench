import { Bot, GitCommitHorizontal, Loader2, type LucideIcon, RotateCcw, X } from 'lucide-react'
import { type MutableRefObject, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip } from '../../components/ui/tooltip'
import { useFloatingAnchorRect } from '../../hooks/useFloatingAnchorRect'
import { useI18n } from '../../i18n'
import type { AiCommitStatus } from './detail.types'

type RailSection = {
  id: string
  icon: LucideIcon
  title: string
  /** 折叠卡片按钮下的短文字标签（title 是弹层/tooltip 用的全称）。 */
  railLabel: string
  content: ReactNode
  /** 卡片内点击（如跳转改动位置）后自动收起浮层，让用户立刻看到目标位置。 */
  dismissOnContentClick?: boolean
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
  /** 所在 pane 未激活时（页面只是被隐藏、组件仍挂载），悬浮卡必须退出 portal，否则会盖在其他页面上。 */
  visible: boolean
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
  visible,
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
  // 会话页操作轨同款按钮：图标 + 短文字竖排，w-12 圆角小块。
  const railButtonClass = 'inline-flex w-12 shrink-0 flex-col items-center gap-0.5 rounded-2xl px-1 py-1.5 text-[10px] leading-none transition-colors'

  const { ref: columnRef, rect: columnRect } = useFloatingAnchorRect<HTMLDivElement>()

  return (
    <>
      {/* 布局占位列保持宽度与位置；卡片本体 portal 到 body 用 fixed 渲染，阴影不再被 overflow-hidden 容器截断。 */}
      <div ref={columnRef} className="h-full w-[72px] shrink-0" aria-hidden="true" />
      {visible && columnRect
        ? createPortal(
            <div className="fixed flex items-center justify-center" style={{ top: columnRect.top, left: columnRect.left, width: columnRect.width, height: columnRect.height, zIndex: 40 }}>
              <div className="flex max-h-[86%] min-h-0 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto rounded-[22px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] px-1.5 py-2 shadow-[var(--shadow-popover)] backdrop-blur-md [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {sections.map((section) => {
                  const Icon = section.icon
                  const active = openSectionId === section.id
                  return (
                    <Tooltip key={section.id} content={section.title} side="left">
                      <button
                        type="button"
                        aria-label={section.title}
                        className={`${railButtonClass} ${active ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'}`}
                        onClick={(event) => toggleSection(event, section)}
                      >
                        <Icon className="h-4 w-4" strokeWidth={1.8} />
                        <span className="max-w-full truncate">{section.railLabel}</span>
                      </button>
                    </Tooltip>
                  )
                })}

                <span className="mx-1.5 my-1 h-px shrink-0 self-stretch bg-[color:var(--color-border)]/60" aria-hidden="true" />

                <Tooltip content={aiTitle} side="left">
                  <button
                    ref={buttonRef}
                    type="button"
                    aria-label={aiTitle}
                    className={`${railButtonClass} disabled:cursor-not-allowed disabled:opacity-70 ${aiToneClassName}`}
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
                  >
                    {aiCommitUndoRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : aiCommitUndoAvailable ? <RotateCcw className="h-4 w-4" /> : aiCommitStatus === 'running' ? aiCommitCanceling ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                    <span className="max-w-full truncate">{aiCommitUndoAvailable ? t('detail.rail.aiUndo') : aiCommitStatus === 'running' ? t('detail.rail.aiCancel') : t('detail.rail.aiRun')}</span>
                  </button>
                </Tooltip>
                <Tooltip content={commitBlockedReason || t('detail.commitStagedActionHint')} side="left">
                  <button
                    type="button"
                    aria-label={t('detail.rail.commit')}
                    className={`${railButtonClass} text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-40`}
                    disabled={commitDisabled}
                    onClick={onOpenCommit}
                  >
                    {commitPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCommitHorizontal className="h-4 w-4" strokeWidth={1.8} />}
                    <span className="max-w-full truncate">{t('detail.rail.commit')}</span>
                  </button>
                </Tooltip>
              </div>
            </div>,
            document.body,
          )
        : null}

      {visible && openSection && anchorRect ? (
        <RailSectionPopover anchorRect={anchorRect} title={openSection.title} onClose={() => setOpenSectionId(null)} dismissOnContentClick={openSection.dismissOnContentClick}>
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
  dismissOnContentClick?: boolean
}

function RailSectionPopover({ anchorRect, title, children, onClose, dismissOnContentClick }: RailSectionPopoverProps) {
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
      <div className="min-h-0 space-y-2.5 overflow-y-auto p-2.5 pt-1" onClick={dismissOnContentClick ? onClose : undefined}>
        {children}
      </div>
    </div>,
    document.body,
  )
}
