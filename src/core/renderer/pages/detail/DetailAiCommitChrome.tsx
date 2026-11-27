import { AppHeaderPortal } from '../../app/AppHeaderSlots'
import { useI18n } from '../../i18n'
import { DetailGitRepositorySelector, repositoryLabel } from './DetailGitRepositorySelector'
import { GitStatusOptimizationTrigger } from './DetailGitStatusOptimizationModal'
import type { DetailGitRepositorySummary, DetailGitSnapshot } from './detail.types'

type DetailAiCommitChromeProps = {
  activePane: 'code' | 'aicommit'
  changedFileCount: number
  changedFilesSuppressed: boolean
  gitSnapshot: DetailGitSnapshot | null
  gitRepositories: DetailGitRepositorySummary[]
  gitRepositoriesLoading: boolean
  selectedGitRepositoryId: string | null
  onChangeGitRepository: (repoId: string) => void
  onRefreshGitRepositories: () => void
  onOpenGitStatusOptimization: () => void
}

/**
 * AI 提交页的仓库控件上报到窗口头部：变更数进标题栏 meta，
 * 其余控件进悬浮操作卡；页面本体不再重复放置一行控件。
 */
export function DetailAiCommitChrome({ activePane, changedFileCount, changedFilesSuppressed, gitSnapshot, gitRepositories, gitRepositoriesLoading, selectedGitRepositoryId, onChangeGitRepository, onRefreshGitRepositories, onOpenGitStatusOptimization }: DetailAiCommitChromeProps) {
  const { t } = useI18n()
  if (activePane !== 'aicommit') return null

  const changesLabel = t('detail.repositorySelectorChanges', { count: changedFileCount })
  const selectedRepo = gitRepositories.find((repo) => repo.id === selectedGitRepositoryId) ?? gitRepositories[0] ?? null
  const repoDisplayName = selectedRepo ? (selectedRepo.relativePath === '.' ? selectedRepo.name : selectedRepo.relativePath) : null
  const chipLabel = repoDisplayName ? `${repoDisplayName} · ${changesLabel}` : changesLabel
  const changesTitle = changedFilesSuppressed ? t('detail.gitSnapshotSuppressed') : selectedRepo ? `${repositoryLabel(selectedRepo, t)} · ${selectedRepo.repoRoot}` : changesLabel

  return (
    <>
      {gitSnapshot?.isGitRepository && (
        <AppHeaderPortal slot="meta">
          <span
            className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[10.5px] font-medium ${
              changedFilesSuppressed ? 'border-[color:var(--color-warning)]/35 bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60 text-[color:var(--color-muted-foreground)]'
            }`}
            title={changesTitle}
          >
            {chipLabel}
          </span>
        </AppHeaderPortal>
      )}

      <AppHeaderPortal slot="actions">
        <DetailGitRepositorySelector repositories={gitRepositories} selectedRepositoryId={selectedGitRepositoryId} repositoriesLoading={gitRepositoriesLoading} onChangeRepository={onChangeGitRepository} onRefreshRepositories={onRefreshGitRepositories} />
        <GitStatusOptimizationTrigger onClick={onOpenGitStatusOptimization} disabled={!gitSnapshot?.repoRoot} />
      </AppHeaderPortal>
    </>
  )
}
