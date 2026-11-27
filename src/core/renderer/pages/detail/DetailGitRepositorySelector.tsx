import { GitFork } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Combobox, type ComboboxOption } from '../../components/ui/combobox'
import { useI18n } from '../../i18n'
import type { DetailGitRepositorySummary } from './detail.types'

type DetailGitRepositorySelectorProps = {
  repositories: DetailGitRepositorySummary[]
  selectedRepositoryId: string | null
  repositoriesLoading: boolean
  onChangeRepository: (repoId: string) => void
  onRefreshRepositories: () => void
}

function repositoryRootLabel(repo: DetailGitRepositorySummary, t: (key: string, values?: Record<string, number | string>) => string): string {
  return repo.isGitRepository === false ? t('detail.repositorySelectorRootNotGit') : t('detail.repositorySelectorRoot')
}

export function repositoryLabel(repo: DetailGitRepositorySummary, t: (key: string, values?: Record<string, number | string>) => string): string {
  return repo.relativePath === '.' ? `${repo.name} · ${repositoryRootLabel(repo, t)}` : `${repo.relativePath} · ${repo.isNested ? t('detail.repositorySelectorNested') : t('detail.repositorySelectorRepository')}`
}

export function DetailGitRepositorySelector({ repositories, selectedRepositoryId, repositoriesLoading, onChangeRepository, onRefreshRepositories }: DetailGitRepositorySelectorProps) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const selectedRepository = repositories.find((repo) => repo.id === selectedRepositoryId) ?? repositories[0]
  const repositoryOptions = useMemo<ComboboxOption[]>(
    () =>
      repositories.map((repo) => ({
        value: repo.id,
        label: repositoryLabel(repo, t),
        keywords: [repo.name, repo.relativePath, repo.repoRoot],
      })),
    [repositories, t],
  )

  return (
    <Combobox
      ariaLabel={t('detail.repositorySelectorListAria')}
      value={selectedRepository?.id ?? ''}
      searchValue={query}
      onSearchValueChange={setQuery}
      options={repositoryOptions}
      onChange={onChangeRepository}
      editable="open"
      clearSearchOnClose
      disabled={repositoriesLoading}
      triggerPlaceholder={t('detail.repositorySelectorNoRepository')}
      inputPlaceholder={selectedRepository ? repositoryLabel(selectedRepository, t) : t('detail.repositorySelectorRepository')}
      toggleAriaLabel={t('detail.repositorySelectorClose')}
      emptyText={repositoriesLoading ? t('detail.repositorySelectorLoading') : t('detail.repositorySelectorNoMatch')}
      minDropdownWidth={360}
      matchTriggerWidth={false}
      className="w-[210px] min-w-0"
      textSize="xs"
      inputClassName="h-8 rounded-full pl-3 pr-11"
      triggerClassName="h-8 rounded-full bg-[color:var(--color-card)]/72 pl-3 pr-11 hover:border-[color:var(--color-border-hover)] hover:bg-[color:var(--color-popover)]/82"
      contentClassName="w-[min(360px,calc(100vw-32px))]"
      renderDisplayValue={() => <span className="min-w-0 flex-1 truncate text-[color:var(--color-foreground)]">{selectedRepository ? repositoryLabel(selectedRepository, t) : t('detail.repositorySelectorNoRepository')}</span>}
      renderOption={(option, state) => {
        const repo = repositories.find((item) => item.id === option.value)
        if (!repo) return null
        return (
          <>
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-background-sunken)] text-[color:var(--color-muted-foreground)]">
              <GitFork className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium">{repo.relativePath === '.' ? repo.name : repo.relativePath}</span>
              <span className="block truncate text-[10.5px] text-[color:var(--color-muted-foreground)]">
                {repo.relativePath === '.' ? repositoryRootLabel(repo, t) : repo.isNested ? t('detail.repositorySelectorNested') : t('detail.repositorySelectorRepository')}
                {' · '}
                {repo.repoRoot}
              </span>
            </span>
            {state.selected ? <span className="h-4 w-4 shrink-0 rounded-full bg-[color:var(--color-primary)]" /> : null}
          </>
        )
      }}
      filterOption={(option, nextQuery) => {
        const normalizedQuery = nextQuery.trim().toLowerCase()
        if (!normalizedQuery) return true
        const repo = repositories.find((item) => item.id === option.value)
        if (!repo) return false
        return repo.name.toLowerCase().includes(normalizedQuery) || repo.relativePath.toLowerCase().includes(normalizedQuery) || repo.repoRoot.toLowerCase().includes(normalizedQuery)
      }}
      onOpenChange={(isOpen) => {
        if (isOpen) {
          if (repositories.length <= 0 && !repositoriesLoading) {
            onRefreshRepositories()
          }
          return
        }
        setQuery('')
      }}
    />
  )
}
