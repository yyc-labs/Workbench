import { Bot, GitCommitHorizontal, Loader2, RefreshCw, RotateCcw, X } from 'lucide-react'
import type { MutableRefObject, MouseEvent as ReactMouseEvent } from 'react'
import type { AiCommitUndoState } from '../../../shared/types'
import { useI18n } from '../../i18n'
import type { AiCommitStatus } from './detail.types'

type DetailAiCommitActionRowProps = {
  aiCommitBlockedReason: string | null
  aiCommitCanceling: boolean
  aiCommitStatus: AiCommitStatus
  aiCommitUndo: AiCommitUndoState | null
  aiCommitUndoAuthActive: boolean
  aiCommitUndoAvailable: boolean
  aiCommitUndoGraceActive: boolean
  aiCommitUndoGraceRemainingSeconds: number
  aiCommitUndoRemainingSeconds: number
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
  stagedFileCount: number
}

export function DetailAiCommitActionRow({
  aiCommitBlockedReason,
  aiCommitCanceling,
  aiCommitStatus,
  aiCommitUndo,
  aiCommitUndoAuthActive,
  aiCommitUndoAvailable,
  aiCommitUndoGraceActive,
  aiCommitUndoGraceRemainingSeconds,
  aiCommitUndoRemainingSeconds,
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
  stagedFileCount,
}: DetailAiCommitActionRowProps) {
  const { t } = useI18n()
  const undoButtonLabel = t('detail.aiCommitUndoCommit', { count: aiCommitUndo?.commitCount && aiCommitUndo.commitCount > 1 ? aiCommitUndo.commitCount : 1 })
  const undoCountdownLabel = aiCommitUndoGraceActive ? `${undoButtonLabel} ${aiCommitUndoGraceRemainingSeconds}s` : `${undoButtonLabel} ${aiCommitUndoRemainingSeconds}s`
  const aiLabel = aiCommitUndoAvailable ? undoCountdownLabel : aiCommitBlockedReason ? t('detail.aiCommitBlockedTitle') : aiCommitStatus === 'running' ? (aiCommitCanceling ? t('detail.aiCommitCancelling') : t('detail.aiCommitCancel')) : t('common.aiAutoCommit')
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
  const aiHint = aiCommitUndoAvailable
    ? aiCommitUndoAuthActive
      ? t('detail.aiCommitUndoAuthActive')
      : t('detail.aiCommitUndoCurrent')
    : aiCommitStatus === 'running'
      ? t('detail.aiCommitButtonHintRunning')
      : aiCommitBlockedReason
        ? aiCommitBlockedReason
        : isAiEnabled
          ? t('detail.aiCommitButtonHintEnabled')
          : t('detail.aiCommitButtonHintDisabled')
  const aiDisabled = aiCommitUndoRunning || Boolean(aiCommitBlockedReason) || (aiCommitStatus === 'running' && aiCommitCanceling)
  const aiToneClassName =
    aiCommitStatus === 'running' || aiCommitUndoAvailable
      ? 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)] hover:bg-[color:var(--color-warning-background)]/80'
      : aiCommitBlockedReason
        ? 'bg-[color:var(--color-warning-background)]/70 text-[color:var(--color-warning)] hover:bg-[color:var(--color-warning-background)]'
        : aiCommitStatus === 'error'
          ? 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]/80'
          : 'bg-primary text-[color:var(--color-primary-foreground)] hover:bg-primary-hover'
  const aiIconToneClassName = aiCommitStatus === 'running' || aiCommitUndoAvailable || aiCommitBlockedReason ? 'bg-[color:var(--color-warning)]/15' : aiCommitStatus === 'error' ? 'bg-[color:var(--color-destructive)]/12' : 'bg-white/18'

  const commitDisabled = commitPending || commitUndoRunning || Boolean(commitBlockedReason)
  const commitLabel = commitPending ? t('detail.commitStagedCommitting') : t('detail.commitStagedButton')

  return (
    <div className="flex w-full overflow-hidden rounded-[14px] border border-[color:var(--color-border)]">
      <button
        ref={buttonRef}
        type="button"
        className={`flex min-w-0 flex-[3] items-center gap-2 px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-70 ${aiToneClassName}`}
        onClick={aiCommitUndoAvailable ? onUndo : aiCommitStatus === 'running' ? onCancel : onRun}
        onContextMenu={(event) => {
          if (aiCommitUndoAvailable || aiCommitBlockedReason || aiCommitStatus === 'running') {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          onContextMenu(event)
        }}
        disabled={aiDisabled}
        title={aiTitle}
      >
        <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${aiIconToneClassName}`}>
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
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-semibold leading-4">{aiLabel}</span>
          <span className="block truncate text-[10px] leading-3.5 opacity-80">{aiHint}</span>
        </span>
      </button>

      <button
        type="button"
        className="flex min-w-0 flex-[2] flex-col items-center justify-center gap-0.5 border-l border-[color:var(--color-border)] px-2 py-2 text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
        onClick={onOpenCommit}
        disabled={commitDisabled}
        title={commitBlockedReason || t('detail.commitStagedActionHint')}
      >
        <span className="inline-flex min-w-0 items-center gap-1 text-[12px] font-medium">
          {commitPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitCommitHorizontal className="h-3.5 w-3.5" />}
          <span className="truncate">{commitLabel}</span>
        </span>
        <span className="max-w-full truncate text-[10px] leading-3.5 text-[color:var(--color-muted-foreground)]">{t('detail.commitComposerStaged', { count: stagedFileCount })}</span>
      </button>
    </div>
  )
}
