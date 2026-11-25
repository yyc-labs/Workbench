import { Bot, Loader2, RefreshCw, RotateCcw, X } from 'lucide-react'
import type { MutableRefObject, MouseEvent as ReactMouseEvent } from 'react'
import type { AiCommitUndoState } from '../../../shared/types'
import { useI18n } from '../../i18n'
import type { AiCommitStatus } from './detail.types'

type DetailAiCommitActionButtonProps = {
  aiCommitStatus: AiCommitStatus
  aiCommitBlockedReason: string | null
  aiCommitUndo: AiCommitUndoState | null
  aiCommitUndoAuthActive: boolean
  aiCommitUndoAvailable: boolean
  aiCommitUndoRemainingSeconds: number
  aiCommitUndoGraceActive: boolean
  aiCommitUndoGraceRemainingSeconds: number
  aiCommitCanceling: boolean
  aiCommitUndoRunning: boolean
  isAiEnabled: boolean
  buttonRef: MutableRefObject<HTMLButtonElement | null>
  onRun: () => void
  onCancel: () => void
  onUndo: () => void
  onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void
}

export function DetailAiCommitActionButton({
  aiCommitStatus,
  aiCommitBlockedReason,
  aiCommitUndo,
  aiCommitUndoAuthActive,
  aiCommitUndoAvailable,
  aiCommitUndoRemainingSeconds,
  aiCommitUndoGraceActive,
  aiCommitUndoGraceRemainingSeconds,
  aiCommitCanceling,
  aiCommitUndoRunning,
  isAiEnabled,
  buttonRef,
  onRun,
  onCancel,
  onUndo,
  onContextMenu,
}: DetailAiCommitActionButtonProps) {
  const { t } = useI18n()
  const undoButtonLabel = aiCommitUndo?.commitCount && aiCommitUndo.commitCount > 1 ? t('detail.aiCommitUndoCommit', { count: aiCommitUndo.commitCount }) : t('detail.aiCommitUndoCommit', { count: 1 })
  const undoCountdownLabel = aiCommitUndoGraceActive ? `${undoButtonLabel} ${aiCommitUndoGraceRemainingSeconds}s` : `${undoButtonLabel} ${aiCommitUndoRemainingSeconds}s`
  const label = aiCommitUndoAvailable ? undoCountdownLabel : aiCommitBlockedReason ? t('detail.aiCommitBlockedTitle') : aiCommitStatus === 'running' ? (aiCommitCanceling ? t('detail.aiCommitCancelling') : t('detail.aiCommitCancel')) : t('common.aiAutoCommit')
  const title = aiCommitUndoAvailable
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
  const disabled = aiCommitUndoRunning || Boolean(aiCommitBlockedReason) || (aiCommitStatus === 'running' && aiCommitCanceling)

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-full border px-4 text-[13px] font-medium transition-colors ${
        aiCommitStatus === 'running'
          ? 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]'
          : aiCommitUndoAvailable
            ? 'border-[color:var(--color-warning)]/35 bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)] hover:bg-[color:var(--color-warning-background)]/80'
            : aiCommitBlockedReason
              ? 'border-[color:var(--color-warning)]/35 bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]'
              : aiCommitStatus === 'error'
                ? 'text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]'
                : 'border-[color:var(--color-border)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
      }`}
      style={aiCommitStatus === 'running' || aiCommitBlockedReason ? { borderColor: 'color-mix(in srgb, var(--color-warning) 34%, transparent)' } : aiCommitStatus === 'error' ? { borderColor: 'color-mix(in srgb, var(--color-destructive) 34%, transparent)' } : undefined}
      onClick={aiCommitUndoAvailable ? onUndo : aiCommitStatus === 'running' ? onCancel : onRun}
      onContextMenu={(event) => {
        if (aiCommitUndoAvailable || aiCommitBlockedReason || aiCommitStatus === 'running') {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        onContextMenu(event)
      }}
      disabled={disabled}
      title={title}
    >
      {aiCommitUndoRunning ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : aiCommitUndoAvailable ? (
        <RotateCcw className="h-3.5 w-3.5" />
      ) : aiCommitStatus === 'running' ? (
        aiCommitCanceling ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <X className="h-3.5 w-3.5" />
        )
      ) : aiCommitBlockedReason ? (
        <RefreshCw className="h-3.5 w-3.5" />
      ) : (
        <Bot className="h-3.5 w-3.5" />
      )}
      <span className="truncate">{label}</span>
    </button>
  )
}
