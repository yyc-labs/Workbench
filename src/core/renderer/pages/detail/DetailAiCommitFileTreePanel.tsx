import { ChevronRight, Files, Loader2, Minus, Plus, RefreshCw } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { buildChangedFileTree, type ChangedFileTreeNode } from './detail.changedFileTree'
import { formatGitBadgeCount, getChangeMeta } from './detail.gitOperations'
import type { DetailGitSnapshot } from './detail.types'

type GitChangedFile = DetailGitSnapshot['changedFiles'][number]

type DetailAiCommitFileTreePanelProps = {
  activeFilePath: string | null
  bulkStageAction: 'stage' | 'unstage' | null
  changedFileCount: number
  changedFiles: DetailGitSnapshot['changedFiles']
  changedFilesSuppressed: boolean
  conflictedCount: number
  fileActionError: string | null
  gitSnapshotLoading: boolean
  lastViewedFilePath: string | null
  onRefresh: () => void
  onSelectFile: (filePath: string) => void
  onSetAllFilesStaged: (stage: boolean) => Promise<void> | void
  onSetFileStaged: (file: GitChangedFile, stage: boolean) => Promise<void> | void
  stagingFilePath: string | null
}

const CHANGE_LETTER: Record<GitChangedFile['kind'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'U',
  conflicted: '!',
  typechanged: 'T',
  unknown: '?',
}

const CHANGE_CLASS: Record<GitChangedFile['kind'], string> = {
  added: 'text-[color:var(--color-success)]',
  untracked: 'text-[color:var(--color-success)]',
  deleted: 'text-[color:var(--color-destructive)]',
  conflicted: 'text-[color:var(--color-destructive)]',
  modified: 'text-[color:var(--color-warning)]',
  typechanged: 'text-[color:var(--color-warning)]',
  renamed: 'text-[color:var(--color-primary)]',
  copied: 'text-[color:var(--color-primary)]',
  unknown: 'text-[color:var(--color-muted-foreground)]',
}

function FileTreeStatCell({ colorClassName, label, loading, value }: { colorClassName: string; label: string; loading: boolean; value: number }) {
  return (
    <div className={`rounded-[9px] px-1.5 py-1 ${colorClassName}`}>
      {loading ? (
        <>
          <div className="git-panel-skeleton h-3.5 w-6 rounded" />
          <div className="git-panel-skeleton mt-1 h-2.5 w-8 rounded" />
        </>
      ) : (
        <>
          <p className="font-mono text-[12px] font-semibold leading-4 text-[color:var(--color-foreground)]">{formatGitBadgeCount(value)}</p>
          <p className="truncate text-[9.5px] leading-3.5 text-[color:var(--color-muted-foreground)]">{label}</p>
        </>
      )}
    </div>
  )
}

function FileTreeFileRow({
  active,
  bulkStageAction,
  depth,
  file,
  lastViewed,
  onSelectFile,
  onSetFileStaged,
  stagingFilePath,
}: {
  active: boolean
  bulkStageAction: 'stage' | 'unstage' | null
  depth: number
  file: GitChangedFile
  lastViewed: boolean
  onSelectFile: (filePath: string) => void
  onSetFileStaged: (file: GitChangedFile, stage: boolean) => Promise<void> | void
  stagingFilePath: string | null
}) {
  const { t } = useI18n()
  const meta = getChangeMeta(file.kind)
  const isBusy = stagingFilePath === file.path
  const canStage = (file.unstaged || file.scope === 'untracked') && file.scope !== 'conflicted'
  const canUnstage = file.staged && file.scope !== 'conflicted'
  const actionsLocked = Boolean(stagingFilePath) || Boolean(bulkStageAction)

  return (
    <div className={`group flex min-w-0 items-center gap-0.5 rounded-[8px] pr-0.5 transition-colors ${active ? 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'hover:bg-[color:var(--color-accent)]'}`}>
      <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 py-[5px] text-left" style={{ paddingLeft: depth * 12 + 6 }} onClick={() => onSelectFile(file.path)} title={file.originalPath ? `${file.path} ← ${file.originalPath}` : file.path}>
        <span className={`w-[13px] shrink-0 text-center font-mono text-[10.5px] font-semibold leading-5 ${CHANGE_CLASS[file.kind]}`} title={meta.label}>
          {CHANGE_LETTER[file.kind]}
        </span>
        <span className={`min-w-0 flex-1 truncate font-mono text-[12px] leading-5 ${active ? 'text-[color:var(--color-primary)]' : 'text-[color:var(--color-foreground)]'}`}>{file.path.split('/').pop() || file.path}</span>
        {lastViewed && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--color-primary)]/55" />}
        {isBusy && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[color:var(--color-muted-foreground)]" />}
      </button>
      <div className={`flex shrink-0 items-center gap-0.5 ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'}`}>
        <button
          type="button"
          className="inline-flex h-5 w-5 items-center justify-center rounded-[5px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-background)] hover:text-[color:var(--color-success)] disabled:cursor-not-allowed disabled:opacity-40"
          disabled={!canStage || actionsLocked}
          onClick={() => {
            void onSetFileStaged(file, true)
          }}
          title={canStage ? t('detail.workingTreeStage') : t('detail.workingTreeStageUnavailable')}
        >
          <Plus className="h-3 w-3" />
        </button>
        <button
          type="button"
          className="inline-flex h-5 w-5 items-center justify-center rounded-[5px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-background)] hover:text-[color:var(--color-warning)] disabled:cursor-not-allowed disabled:opacity-40"
          disabled={!canUnstage || actionsLocked}
          onClick={() => {
            void onSetFileStaged(file, false)
          }}
          title={canUnstage ? t('detail.workingTreeUnstage') : t('detail.workingTreeUnstageUnavailable')}
        >
          <Minus className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}

export function DetailAiCommitFileTreePanel({
  activeFilePath,
  bulkStageAction,
  changedFileCount,
  changedFiles,
  changedFilesSuppressed,
  conflictedCount,
  fileActionError,
  gitSnapshotLoading,
  lastViewedFilePath,
  onRefresh,
  onSelectFile,
  onSetAllFilesStaged,
  onSetFileStaged,
  stagingFilePath,
}: DetailAiCommitFileTreePanelProps) {
  const { t } = useI18n()
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(() => new Set())
  const tree = useMemo(() => buildChangedFileTree(changedFiles), [changedFiles])
  const stagedCount = changedFiles.filter((file) => file.staged).length
  const unstagedCount = changedFiles.filter((file) => file.unstaged).length
  const untrackedCount = changedFiles.filter((file) => file.scope === 'untracked').length
  const canStageAll = changedFiles.some((file) => (file.unstaged || file.scope === 'untracked') && file.scope !== 'conflicted')
  const canUnstageAll = changedFiles.some((file) => file.staged && file.scope !== 'conflicted')
  const bulkLocked = Boolean(stagingFilePath) || Boolean(bulkStageAction) || gitSnapshotLoading

  const toggleDir = (path: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const renderNodes = (nodes: ChangedFileTreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'file') {
        return (
          <FileTreeFileRow
            key={`f:${node.file.path}`}
            active={activeFilePath === node.file.path}
            bulkStageAction={bulkStageAction}
            depth={depth}
            file={node.file}
            lastViewed={lastViewedFilePath === node.file.path && activeFilePath !== node.file.path}
            onSelectFile={onSelectFile}
            onSetFileStaged={onSetFileStaged}
            stagingFilePath={stagingFilePath}
          />
        )
      }
      const collapsed = collapsedDirs.has(node.path)
      return (
        <div key={`d:${node.path}`}>
          <button type="button" className="flex w-full min-w-0 items-center gap-1 rounded-[8px] py-[4px] pr-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]" style={{ paddingLeft: depth * 12 + 6 }} onClick={() => toggleDir(node.path)} aria-expanded={!collapsed} title={node.path}>
            <ChevronRight className={`h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${collapsed ? '' : 'rotate-90'}`} />
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-5 text-[color:var(--color-foreground)]">{node.name}</span>
            <span className="shrink-0 font-mono text-[9.5px] text-[color:var(--color-muted-foreground)]">{node.fileCount}</span>
          </button>
          {!collapsed && renderNodes(node.children, depth + 1)}
        </div>
      )
    })

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]">
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-4">
        <div className="inline-flex min-w-0 items-center gap-2">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
            <Files className="h-4.5 w-4.5" />
          </span>
          <div className="min-w-0">
            <p className="text-base font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('detail.workingTreeTitle')}</p>
            <p className="truncate text-xs text-[color:var(--color-muted-foreground)]">{t('detail.workingTreeDescription')}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
            onClick={onRefresh}
            disabled={gitSnapshotLoading || Boolean(bulkStageAction)}
            title={t('detail.workingTreeRefresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${gitSnapshotLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-success)] transition-colors hover:bg-[color:var(--color-success-background)] disabled:cursor-not-allowed disabled:opacity-45"
            onClick={() => {
              void onSetAllFilesStaged(true)
            }}
            disabled={!canStageAll || bulkLocked}
            title={bulkStageAction === 'stage' ? t('detail.workingTreeStagingAll') : t('detail.workingTreeStageAll')}
          >
            {bulkStageAction === 'stage' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-warning)] transition-colors hover:bg-[color:var(--color-warning-background)] disabled:cursor-not-allowed disabled:opacity-45"
            onClick={() => {
              void onSetAllFilesStaged(false)
            }}
            disabled={!canUnstageAll || bulkLocked}
            title={bulkStageAction === 'unstage' ? t('detail.workingTreeUnstagingAll') : t('detail.workingTreeUnstageAll')}
          >
            {bulkStageAction === 'unstage' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Minus className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      <div className="grid shrink-0 grid-cols-4 gap-1 px-4 pb-2">
        <FileTreeStatCell colorClassName="bg-[color:var(--color-background-sunken)]/60" label={t('detail.workingTreeAll')} loading={gitSnapshotLoading} value={changedFileCount} />
        <FileTreeStatCell colorClassName="bg-[color:var(--color-success-background)]" label={t('detail.workingTreeStaged')} loading={gitSnapshotLoading} value={stagedCount} />
        <FileTreeStatCell colorClassName="bg-[color:var(--color-warning-background)]" label={t('detail.workingTreeUnstaged')} loading={gitSnapshotLoading} value={unstagedCount} />
        <FileTreeStatCell colorClassName="bg-[color:var(--color-background-sunken)]/60" label={t('detail.workingTreeUntracked')} loading={gitSnapshotLoading} value={untrackedCount} />
      </div>

      {!gitSnapshotLoading && conflictedCount > 0 && (
        <div className="mx-4 mb-2 shrink-0 rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-2.5 py-1.5 text-[10.5px] text-[color:var(--color-destructive)]">{t('detail.workingTreeConflictHint', { count: conflictedCount })}</div>
      )}
      {fileActionError && <div className="mx-4 mb-2 shrink-0 rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-2.5 py-1.5 text-[10.5px] text-[color:var(--color-destructive)]">{fileActionError}</div>}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {gitSnapshotLoading ? (
          <div className="git-panel-loading-surface flex flex-col gap-1 px-1.5 pt-1">
            <div className="git-panel-skeleton h-3 w-24 rounded" />
            <div className="git-panel-skeleton h-4 w-full rounded-[6px]" />
            <div className="git-panel-skeleton h-4 w-[86%] rounded-[6px]" />
            <div className="git-panel-skeleton h-4 w-[72%] rounded-[6px]" />
            <div className="git-panel-skeleton h-4 w-[80%] rounded-[6px]" />
          </div>
        ) : changedFilesSuppressed ? (
          <div className="flex h-full items-center justify-center px-3 text-center">
            <div>
              <p className="text-[12px] font-semibold text-[color:var(--color-foreground)]">{t('detail.workingTreeSuppressedTitle')}</p>
              <p className="mt-1 text-[10.5px] leading-4 text-[color:var(--color-muted-foreground)]">{t('detail.workingTreeSuppressedDescription')}</p>
            </div>
          </div>
        ) : changedFiles.length > 0 ? (
          renderNodes(tree, 0)
        ) : (
          <div className="flex h-full items-center justify-center px-3 text-center">
            <div>
              <p className="text-[12px] font-semibold text-[color:var(--color-foreground)]">{t('detail.workingTreeCleanTitle')}</p>
              <p className="mt-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.workingTreeCleanDescription')}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
