import { Activity, Check, Eye, GitCompare, History, Lock, Pencil, ScrollText, Trash2, Undo2, X } from 'lucide-react'
import { useState } from 'react'
import type { LocalAgentRunStatus, LocalAgentRunSummary } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { AgentCheckpointRestoreDialog } from './AgentCheckpointRestoreDialog'
import { AgentStatusPill } from './AgentStatusPill'
import { isLocalAgentRunFinal } from './agent.ui'

type AgentRunHeaderProps = {
  summary: LocalAgentRunSummary
  onOpenChanges: () => void
  onOpenJournal: () => void
  onOpenContext: () => void
  onOpenStats: () => void
  onUndo: () => void
  /** 删除本次运行：需要上层二次确认；运行中禁用。 */
  onDeleteRun?: () => void
  title?: string
  status?: LocalAgentRunStatus
  /** 标题是否已由用户手动设定（展示锁标识，自动标题不再覆盖）。 */
  titleLocked?: boolean
  /** 提供后标题支持内联重命名（回车保存 / Esc 取消）。 */
  onRename?: (next: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string }
}

export function AgentRunHeader({ summary, onOpenChanges, onOpenJournal, onOpenContext, onOpenStats, onUndo, onDeleteRun, title, status, titleLocked = false, onRename }: AgentRunHeaderProps) {
  const { t } = useI18n()
  const [checkpointOpen, setCheckpointOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const retrying = useAppStore((s) => Boolean(s.localAgentRetryByRunId[summary.id]))
  const canUndo = isLocalAgentRunFinal(summary.status) && (summary.changeCount ?? 0) > 0
  const canRestoreCheckpoint = isLocalAgentRunFinal(summary.status) && Boolean(summary.checkpointRef)
  const canDeleteRun = isLocalAgentRunFinal(summary.status) || summary.status === 'undone'
  const displayTitle = title ?? summary.title ?? t('localAgent.runTitleFallback')

  const startRename = () => {
    setDraft(displayTitle)
    setRenaming(true)
  }

  const commitRename = async () => {
    if (!onRename) return
    const next = draft.trim()
    if (!next || next === displayTitle) {
      setRenaming(false)
      return
    }
    setRenameSaving(true)
    const result = await onRename(next)
    setRenameSaving(false)
    if (result.ok) setRenaming(false)
  }

  return (
    <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
      <div className="min-w-0 max-w-[760px] flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {renaming ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <input
                autoFocus
                value={draft}
                maxLength={80}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void commitRename()
                  if (event.key === 'Escape') setRenaming(false)
                }}
                placeholder={t('localAgent.rename.placeholder')}
                className="quiet-control h-7 min-w-0 flex-1 rounded-[8px] px-2 text-sm text-[color:var(--color-foreground)]"
              />
              <button
                type="button"
                onClick={() => void commitRename()}
                disabled={renameSaving || !draft.trim()}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-success)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
                title={t('common.save')}
                aria-label={t('common.save')}
              >
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
              <button type="button" onClick={() => setRenaming(false)} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" title={t('common.cancel')} aria-label={t('common.cancel')}>
                <X className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            </div>
          ) : (
            <>
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[color:var(--color-foreground)]" title={titleLocked ? t('localAgent.rename.lockedHint') : undefined}>
                {displayTitle}
              </h2>
              {titleLocked ? <Lock className="h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]/60" strokeWidth={1.8} aria-label={t('localAgent.rename.lockedHint')} /> : null}
              {onRename ? (
                <button
                  type="button"
                  onClick={startRename}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  title={t('localAgent.rename.title')}
                  aria-label={t('localAgent.rename.title')}
                >
                  <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              ) : null}
              <AgentStatusPill status={retrying ? 'retrying' : (status ?? summary.status)} className="shrink-0 whitespace-nowrap" />
            </>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-40"
          onClick={onOpenChanges}
          disabled={(summary.changeCount ?? 0) === 0}
          title={t('localAgent.changes')}
          aria-label={t('localAgent.changes')}
        >
          <GitCompare className="h-4 w-4" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          onClick={onOpenJournal}
          title={t('localAgent.journal')}
          aria-label={t('localAgent.journal')}
        >
          <ScrollText className="h-4 w-4" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          onClick={onOpenContext}
          title={t('localAgent.contextView.title')}
          aria-label={t('localAgent.contextView.title')}
        >
          <Eye className="h-4 w-4" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          onClick={onOpenStats}
          title={t('localAgent.stats.title')}
          aria-label={t('localAgent.stats.title')}
        >
          <Activity className="h-4 w-4" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-40"
          onClick={() => setCheckpointOpen(true)}
          disabled={!canRestoreCheckpoint}
          title={t(summary.checkpointSkipped === 'not-a-git-repo' ? 'localAgent.checkpoint.notGit' : summary.checkpointSkipped === 'capture-failed' ? 'localAgent.checkpoint.failed' : 'localAgent.checkpoint.title')}
          aria-label={t('localAgent.checkpoint.title')}
        >
          <History className="h-4 w-4" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-40"
          onClick={onUndo}
          disabled={!canUndo}
          title={t('localAgent.undo')}
          aria-label={t('localAgent.undo')}
        >
          <Undo2 className="h-4 w-4" strokeWidth={1.8} />
        </button>
        {onDeleteRun ? (
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)] disabled:opacity-40"
            onClick={onDeleteRun}
            disabled={!canDeleteRun}
            title={t('localAgent.delete.runAction')}
            aria-label={t('localAgent.delete.runAction')}
          >
            <Trash2 className="h-4 w-4" strokeWidth={1.8} />
          </button>
        ) : null}
      </div>
      {canRestoreCheckpoint ? <AgentCheckpointRestoreDialog open={checkpointOpen} projectId={summary.projectId} runId={summary.id} onClose={() => setCheckpointOpen(false)} onRestored={() => setCheckpointOpen(false)} /> : null}
    </div>
  )
}
