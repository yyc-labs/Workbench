import { Activity, Eye, GitCompare, History, ScrollText, Undo2 } from 'lucide-react'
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
  title?: string
  status?: LocalAgentRunStatus
}

export function AgentRunHeader({ summary, onOpenChanges, onOpenJournal, onOpenContext, onOpenStats, onUndo, title, status }: AgentRunHeaderProps) {
  const { t } = useI18n()
  const [checkpointOpen, setCheckpointOpen] = useState(false)
  const retrying = useAppStore((s) => Boolean(s.localAgentRetryByRunId[summary.id]))
  const canUndo = isLocalAgentRunFinal(summary.status) && (summary.changeCount ?? 0) > 0
  const canRestoreCheckpoint = isLocalAgentRunFinal(summary.status) && Boolean(summary.checkpointRef)
  return (
    <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
      <div className="min-w-0 max-w-[760px] flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[color:var(--color-foreground)]">{title ?? summary.title ?? t('localAgent.runTitleFallback')}</h2>
          <AgentStatusPill status={retrying ? 'retrying' : (status ?? summary.status)} className="shrink-0 whitespace-nowrap" />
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
      </div>
      {canRestoreCheckpoint ? <AgentCheckpointRestoreDialog open={checkpointOpen} projectId={summary.projectId} runId={summary.id} onClose={() => setCheckpointOpen(false)} onRestored={() => setCheckpointOpen(false)} /> : null}
    </div>
  )
}
