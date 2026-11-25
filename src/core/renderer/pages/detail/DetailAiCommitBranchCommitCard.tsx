import { ArrowDownToLine, ArrowUpFromLine, CloudCog, CloudDownload, GitBranch, GitBranchPlus } from 'lucide-react'
import type { ReactNode } from 'react'
import { useI18n } from '../../i18n'
import type { IndexedBranchCandidate } from './detail.aiCommitPanel.types'
import type { OperationCardState, PanelGitOperationKind } from './detail.gitOperations'
import type { GitOperationKind } from './detail.types'
import { DetailAiCommitBranchPanel } from './DetailAiCommitBranchPanel'

type DetailAiCommitBranchCommitCardProps = {
  actionRow: ReactNode
  branchAhead: number
  branchBehind: number
  currentBranch: string
  hasUpstream: boolean
  localMergeCandidates: IndexedBranchCandidate[]
  loading: boolean
  mergeSearchValue: string
  mergeTarget: string
  onChangeMergeSearchValue: (value: string) => void
  onOpenCurrentBranchManager: () => void
  onOpenGitGuide: () => void
  onOpenUpstreamManager: () => void
  onRequestGitOperation: (operation: PanelGitOperationKind) => void
  onRunWorkflow: () => void
  onSelectMergeTarget: (branchName: string) => void
  operationStates: Record<PanelGitOperationKind, OperationCardState>
  remoteMergeCandidates: IndexedBranchCandidate[]
  runningOperation: GitOperationKind | null
  undoBanner?: ReactNode
  upstreamBranch: string
}

const QUICK_OPERATIONS: { key: 'fetch' | 'pull' | 'push'; icon: typeof CloudDownload }[] = [
  { key: 'fetch', icon: CloudDownload },
  { key: 'pull', icon: ArrowDownToLine },
  { key: 'push', icon: ArrowUpFromLine },
]

export function DetailAiCommitBranchCommitCard(props: DetailAiCommitBranchCommitCardProps) {
  const { t } = useI18n()
  const quickLabels: Record<'fetch' | 'pull' | 'push', string> = {
    fetch: t('detail.gitOpFetch'),
    pull: t('detail.gitOpPull'),
    push: t('detail.gitOpPush'),
  }

  return (
    <section className="shrink-0 rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-primary)]/18"
          onClick={props.onOpenGitGuide}
          onContextMenu={(event) => {
            event.preventDefault()
            props.onRunWorkflow()
          }}
          title={t('detail.branchPanelOpenGuide')}
        >
          <GitBranch className="h-3.5 w-3.5" />
        </button>

        {props.loading ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="git-panel-skeleton h-4 w-24 rounded-md" />
            <div className="git-panel-skeleton h-4 w-16 rounded-full" />
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-[12.5px] font-medium text-[color:var(--color-foreground)]" title={props.currentBranch}>
              {props.currentBranch}
            </p>
            <p className="mt-0.5 flex min-w-0 items-center gap-1 truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">
              <span aria-hidden>→</span>
              <span className="truncate">{props.hasUpstream ? props.upstreamBranch : t('detail.noUpstream')}</span>
            </p>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1">
          {!props.loading && (props.branchAhead > 0 || props.branchBehind > 0) && (
            <>
              <span className="rounded-full bg-[color:var(--color-success-background)] px-1.5 py-px text-[10px] font-medium text-[color:var(--color-success)]">↑ {props.branchAhead}</span>
              <span className="rounded-full bg-[color:var(--color-warning-background)] px-1.5 py-px text-[10px] font-medium text-[color:var(--color-warning)]">↓ {props.branchBehind}</span>
            </>
          )}
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={props.onOpenCurrentBranchManager}
            title={t('detail.branchPanelManageCurrent')}
            aria-label={t('detail.branchPanelManageCurrent')}
          >
            <GitBranchPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={props.onOpenUpstreamManager}
            title={t('detail.branchPanelManageUpstream')}
            aria-label={t('detail.branchPanelManageUpstream')}
          >
            <CloudCog className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-2 flex items-center gap-1">
        {QUICK_OPERATIONS.map(({ key, icon: Icon }) => {
          const state = props.operationStates[key]
          const running = props.runningOperation === key
          return (
            <button
              key={key}
              type="button"
              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-40"
              disabled={state.disabled || Boolean(props.runningOperation)}
              onClick={() => props.onRequestGitOperation(key)}
              title={`${quickLabels[key]} · ${state.hint}`}
            >
              <Icon className={`h-3.5 w-3.5 ${running ? 'animate-pulse text-[color:var(--color-warning)]' : ''}`} />
              <span>{quickLabels[key]}</span>
            </button>
          )
        })}
      </div>

      <div className="mt-2.5 border-t border-[color:var(--color-border)] pt-2.5">
        <DetailAiCommitBranchPanel
          localMergeCandidates={props.localMergeCandidates}
          mergeSearchValue={props.mergeSearchValue}
          mergeTarget={props.mergeTarget}
          onChangeMergeSearchValue={props.onChangeMergeSearchValue}
          onRequestGitOperation={props.onRequestGitOperation}
          onSelectMergeTarget={props.onSelectMergeTarget}
          operationStates={props.operationStates}
          remoteMergeCandidates={props.remoteMergeCandidates}
          runningOperation={props.runningOperation}
        />
      </div>

      {props.undoBanner ? <div className="mt-2">{props.undoBanner}</div> : null}

      <div className="mt-2.5">{props.actionRow}</div>
    </section>
  )
}
