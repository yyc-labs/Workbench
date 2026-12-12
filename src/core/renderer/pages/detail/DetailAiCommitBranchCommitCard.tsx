import { ArrowDownToLine, ArrowUpFromLine, Cloud, CloudCog, CloudDownload, GitBranch, GitBranchPlus } from 'lucide-react'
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
  detached: boolean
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
  upstreamGone: boolean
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
  const hasDiff = props.branchAhead > 0 || props.branchBehind > 0
  const syncStatusPills = props.detached ? (
    <span className="rounded-full bg-[color:var(--color-warning-background)] px-2 py-px text-[10px] font-medium text-[color:var(--color-warning)]">{t('detail.branchDetached')}</span>
  ) : props.hasUpstream ? (
    props.upstreamGone ? (
      <span className="rounded-full bg-[color:var(--color-warning-background)] px-2 py-px text-[10px] font-medium text-[color:var(--color-warning)]">{t('detail.branchUpstreamGone')}</span>
    ) : hasDiff ? (
      <>
        <span className="rounded-full bg-[color:var(--color-success-background)] px-1.5 py-px text-[10px] font-medium text-[color:var(--color-success)]">↑ {props.branchAhead}</span>
        <span className="rounded-full bg-[color:var(--color-warning-background)] px-1.5 py-px text-[10px] font-medium text-[color:var(--color-warning)]">↓ {props.branchBehind}</span>
      </>
    ) : (
      <span className="rounded-full bg-[color:var(--color-success-background)] px-2 py-px text-[10px] font-medium text-[color:var(--color-success)]">{t('detail.branchSynced')}</span>
    )
  ) : null

  return (
    <section className="project-flush-rail-card shrink-0 rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-3">
      <div className="mb-1.5 flex items-center justify-between">
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]/85">{t('detail.branchSectionTitle')}</p>
        {!props.loading && syncStatusPills ? <span className="flex items-center gap-1">{syncStatusPills}</span> : null}
      </div>

      <div className="rounded-[12px] border border-[color:var(--color-border)]/70 bg-[color:var(--color-background-sunken)]/55 p-2.5">
        {props.loading ? (
          <div className="flex flex-col gap-1.5">
            <div className="git-panel-skeleton h-4.5 w-36 rounded-md" />
            <div className="git-panel-skeleton h-3.5 w-28 rounded-md" />
          </div>
        ) : (
          <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
            <button
              type="button"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-primary)]/20"
              onClick={props.onOpenGitGuide}
              onContextMenu={(event) => {
                event.preventDefault()
                props.onRunWorkflow()
              }}
              title={t('detail.branchPanelOpenGuide')}
            >
              <GitBranch className="h-3.5 w-3.5" />
            </button>
            <span className="text-[10px] font-medium text-[color:var(--color-muted-foreground)]/85">{t('detail.branchLabelLocal')}</span>
            <p className="min-w-0 break-all font-mono text-[14px] font-semibold leading-snug text-[color:var(--color-foreground)]" title={props.currentBranch}>
              {props.currentBranch}
            </p>
            <button
              type="button"
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={props.onOpenCurrentBranchManager}
              title={t('detail.branchPanelManageCurrent')}
              aria-label={t('detail.branchPanelManageCurrent')}
            >
              <GitBranchPlus className="h-3.5 w-3.5" />
            </button>

            {!props.detached && (
              <>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center text-[color:var(--color-muted-foreground)]/80" aria-hidden>
                  <Cloud className="h-3.5 w-3.5" />
                </span>
                <span className="text-[10px] font-medium text-[color:var(--color-muted-foreground)]/85">{t('detail.branchLabelRemote')}</span>
                {props.hasUpstream ? (
                  <p className="min-w-0 break-all font-mono text-[13px] leading-snug text-[color:var(--color-foreground)]/80" title={props.upstreamBranch}>
                    {props.upstreamBranch}
                  </p>
                ) : (
                  <p className="min-w-0 truncate text-[12px] leading-snug text-[color:var(--color-muted-foreground)]">{t('detail.noUpstream')}</p>
                )}
                <button
                  type="button"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  onClick={props.onOpenUpstreamManager}
                  title={t('detail.branchPanelManageUpstream')}
                  aria-label={t('detail.branchPanelManageUpstream')}
                >
                  <CloudCog className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        )}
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
