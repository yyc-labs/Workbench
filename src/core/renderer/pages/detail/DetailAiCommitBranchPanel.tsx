import { Loader2 } from 'lucide-react'
import { useMemo } from 'react'
import { Combobox, type ComboboxGroup } from '../../components/ui/combobox'
import { useI18n } from '../../i18n'
import type { IndexedBranchCandidate } from './detail.aiCommitPanel.types'
import { getGitOperationItems, type OperationCardState, type PanelGitOperationKind } from './detail.gitOperations'
import type { GitOperationKind } from './detail.types'

type DetailAiCommitBranchPanelProps = {
  localMergeCandidates: IndexedBranchCandidate[]
  remoteMergeCandidates: IndexedBranchCandidate[]
  mergeTarget: string
  mergeSearchValue: string
  onChangeMergeSearchValue: (value: string) => void
  onRequestGitOperation: (operation: PanelGitOperationKind) => void
  onSelectMergeTarget: (branchName: string) => void
  operationStates: Record<PanelGitOperationKind, OperationCardState>
  runningOperation: GitOperationKind | null
}

function SectionLabel({ children }: { children: string }) {
  return <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]/85">{children}</p>
}

export function DetailAiCommitBranchPanel({ localMergeCandidates, remoteMergeCandidates, mergeTarget, mergeSearchValue, onChangeMergeSearchValue, onRequestGitOperation, onSelectMergeTarget, operationStates, runningOperation }: DetailAiCommitBranchPanelProps) {
  const { t } = useI18n()
  const targetOperations = getGitOperationItems().filter((item) => item.key === 'switch' || item.key === 'merge')
  const mergeSearchQuery = mergeSearchValue.trim().toLowerCase()
  const mergeGroups = useMemo<ComboboxGroup[]>(
    () =>
      [
        {
          key: 'local',
          label: t('detail.branchPanelLocalBranches'),
          options: localMergeCandidates.map((candidate) => ({
            value: candidate.name,
            label: candidate.name,
          })),
        },
        {
          key: 'remote',
          label: t('detail.branchPanelRemoteBranches'),
          options: remoteMergeCandidates.map((candidate) => ({
            value: candidate.name,
            label: candidate.name,
          })),
        },
      ].filter((group) => group.options.length > 0),
    [localMergeCandidates, remoteMergeCandidates, t],
  )
  const filteredLocalCount = useMemo(() => localMergeCandidates.filter((candidate) => !mergeSearchQuery || candidate.searchText.includes(mergeSearchQuery)).length, [localMergeCandidates, mergeSearchQuery])
  const filteredRemoteCount = useMemo(() => remoteMergeCandidates.filter((candidate) => !mergeSearchQuery || candidate.searchText.includes(mergeSearchQuery)).length, [remoteMergeCandidates, mergeSearchQuery])
  const mergeSearchResultCount = filteredLocalCount + filteredRemoteCount
  const mergeTargetLabel = mergeTarget || t('detail.mergeTargetPlaceholder')
  const disabledItem = targetOperations.find((item) => operationStates[item.key].disabled)
  const disabledHint = disabledItem ? operationStates[disabledItem.key].hint : null

  return (
    <div className="flex w-full flex-col gap-3">
      <div>
        <SectionLabel>{t('detail.branchPanelTargetLabel')}</SectionLabel>
        <Combobox
          ariaLabel={t('detail.branchPanelTargetLabel')}
          value={mergeTarget}
          searchValue={mergeSearchValue}
          onSearchValueChange={onChangeMergeSearchValue}
          options={[]}
          groups={mergeGroups}
          onChange={onSelectMergeTarget}
          editable="open"
          clearSearchOnClose
          triggerPlaceholder={mergeTargetLabel}
          inputPlaceholder={mergeTarget || t('detail.branchPanelSearchPlaceholder')}
          toggleAriaLabel={t('detail.branchPanelCloseList')}
          emptyText={mergeSearchQuery ? t('detail.branchPanelNoMatch') : t('detail.branchPanelNoBranches')}
          inputClassName="h-9 rounded-[12px] px-3 font-mono"
          textSize={12}
          triggerClassName="h-9 rounded-[12px] px-3 hover:border-[color:var(--color-border-hover)]"
          contentClassName="surface-card rounded-[14px] p-1"
          optionClassName="rounded-[10px] px-2.5 py-1.5"
          groupLabelClassName="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em]"
          renderDisplayValue={() => <span className={mergeTarget ? 'font-mono text-[12px] text-[color:var(--color-foreground)]' : 'font-sans text-[12px] text-[color:var(--color-muted-foreground)]'}>{mergeTargetLabel}</span>}
          renderOption={(option, state) => (
            <>
              <span className="truncate font-mono">{option.label}</span>
              {state.selected ? <span className="h-3.5 w-3.5 shrink-0 rounded-full bg-[color:var(--color-primary)]" /> : null}
            </>
          )}
          filterOption={(option, query) => option.value.toLowerCase().includes(query.trim().toLowerCase())}
        />
        <p className="mt-1 text-[10px] text-[color:var(--color-muted-foreground)]/85">
          {t('detail.branchPanelSelectedCount', {
            localCount: localMergeCandidates.length,
            remoteCount: remoteMergeCandidates.length,
            matchCount: mergeSearchQuery ? t('detail.branchPanelMatchCount', { count: mergeSearchResultCount }) : '',
          })}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {targetOperations.map((item) => {
          const Icon = item.icon
          const opState = operationStates[item.key]
          const running = runningOperation === item.key
          return (
            <button
              key={item.key}
              type="button"
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/55 px-2.5 text-[11.5px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-background-sunken)] disabled:cursor-not-allowed disabled:opacity-45"
              title={`${item.description} · ${opState.hint}`}
              disabled={opState.disabled}
              onClick={() => onRequestGitOperation(item.key)}
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[color:var(--color-warning)]" /> : <Icon className="h-3.5 w-3.5 text-[color:var(--color-primary)]" />}
              {running ? `${item.label}...` : item.label}
            </button>
          )
        })}
      </div>
      {disabledHint && (
        <p className="-mt-1.5 truncate text-[10px] leading-3.5 text-[color:var(--color-muted-foreground)]/85" title={disabledHint}>
          {disabledHint}
        </p>
      )}
    </div>
  )
}
