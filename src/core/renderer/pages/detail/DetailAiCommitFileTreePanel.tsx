import { AlertTriangle, ChevronRight, Files, Loader2, Minus, Plus, RefreshCw } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileNodeKind } from '../../../shared/types'
import { Select, type SelectOption } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from '../../lib/clipboard'
import { fileNameFromRelativePath, joinProjectPath } from '../../lib/projectPaths'
import { useAppStore } from '../../stores/appStore'
import { CodeTreeContextMenu } from '../code/CodeTreeContextMenu'
import { normalizeRelativePathForCopy, removeRelativePathSlashes, resolveTreeNodeFolderPath } from '../code/code.pathActions'
import { buildChangedFileTree, type ChangedFileTreeNode } from './detail.changedFileTree'
import { formatGitBadgeCount, getChangeMeta } from './detail.gitOperations'
import type { DetailGitSnapshot } from './detail.types'

/** 文件树首屏渲染行数：超过部分等滚动接近底部再续渲，避免快照到达时一次长任务卡住输入。 */
const FILE_TREE_CHUNK_SIZE = 200

type GitChangedFile = DetailGitSnapshot['changedFiles'][number]

type FileTreeContextTarget = {
  x: number
  y: number
  nodeKind: ProjectFileNodeKind
  nodeName: string
  relativePath: string
}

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
  /** 工作树路径的根：快照 changedFiles.path 均相对于该仓库根。 */
  repoRoot: string
  /** 内置终端归属项目（右键「在内置终端中打开」用）。 */
  projectId: string
  stagingFilePath: string | null
}

export const CHANGE_LETTER: Record<GitChangedFile['kind'], string> = {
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

export const CHANGE_CLASS: Record<GitChangedFile['kind'], string> = {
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
  onContextMenu,
  onSelectFile,
  onSetFileStaged,
  rowRef,
  stagingFilePath,
}: {
  active: boolean
  bulkStageAction: 'stage' | 'unstage' | null
  depth: number
  file: GitChangedFile
  lastViewed: boolean
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>, file: GitChangedFile) => void
  onSelectFile: (filePath: string) => void
  onSetFileStaged: (file: GitChangedFile, stage: boolean) => Promise<void> | void
  rowRef: (element: HTMLDivElement | null) => void
  stagingFilePath: string | null
}) {
  const { t } = useI18n()
  const meta = getChangeMeta(file.kind)
  const isBusy = stagingFilePath === file.path
  const canStage = (file.unstaged || file.scope === 'untracked') && file.scope !== 'conflicted'
  const canUnstage = file.staged && file.scope !== 'conflicted'
  const actionsLocked = Boolean(stagingFilePath) || Boolean(bulkStageAction)

  return (
    <div
      ref={rowRef}
      className={`group flex min-w-0 items-center gap-0.5 rounded-[8px] pr-0.5 transition-colors ${active ? 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : lastViewed ? 'bg-[color:var(--color-primary)]/5 hover:bg-[color:var(--color-primary)]/10' : 'hover:bg-[color:var(--color-accent)]'}`}
      onContextMenu={(event) => onContextMenu(event, file)}
    >
      <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 py-[5px] text-left" style={{ paddingLeft: depth * 12 + 6 }} onClick={() => onSelectFile(file.path)} title={file.originalPath ? `${file.path} ← ${file.originalPath}` : file.path}>
        <span className={`w-[13px] shrink-0 text-center font-mono text-[10.5px] font-semibold leading-5 ${CHANGE_CLASS[file.kind]}`} title={meta.label}>
          {CHANGE_LETTER[file.kind]}
        </span>
        <span className={`min-w-0 flex-1 truncate font-mono text-[12px] leading-5 ${active || lastViewed ? 'text-[color:var(--color-primary)]' : 'text-[color:var(--color-foreground)]'}`}>{file.path.split('/').pop() || file.path}</span>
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
  projectId,
  repoRoot,
  stagingFilePath,
}: DetailAiCommitFileTreePanelProps) {
  const { t } = useI18n()
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(() => new Set())
  const [contextTarget, setContextTarget] = useState<FileTreeContextTarget | null>(null)
  const tree = useMemo(() => buildChangedFileTree(changedFiles), [changedFiles])
  // 扁平化可见行（跳过折叠目录子树），配合 visibleCount 分块渲染，把快照到达时的单次长任务切碎。
  const rows = useMemo(() => {
    const out: { depth: number; node: ChangedFileTreeNode }[] = []
    const walk = (nodes: ChangedFileTreeNode[], depth: number) => {
      for (const node of nodes) {
        out.push({ depth, node })
        if (node.kind === 'dir' && !collapsedDirs.has(node.path)) walk(node.children, depth + 1)
      }
    }
    walk(tree, 0)
    return out
  }, [tree, collapsedDirs])
  const [visibleCount, setVisibleCount] = useState(FILE_TREE_CHUNK_SIZE)
  // 选中文件可能在轨上/树外被点选（如折叠状态位），需要把它滚回树的视口里。
  const treeScrollRef = useRef<HTMLDivElement | null>(null)
  const rowRefsRef = useRef(new Map<string, HTMLDivElement>())
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    setVisibleCount(FILE_TREE_CHUNK_SIZE)
  }, [rows])
  const activeRowIndex = activeFilePath ? rows.findIndex((row) => row.node.kind === 'file' && row.node.file.path === activeFilePath) : -1
  useEffect(() => {
    if (activeRowIndex >= visibleCount) setVisibleCount(activeRowIndex + FILE_TREE_CHUNK_SIZE)
  }, [activeRowIndex, visibleCount])
  useEffect(() => {
    if (!activeFilePath) return
    const row = rowRefsRef.current.get(activeFilePath)
    if (!row) return
    const scroller = treeScrollRef.current
    if (!scroller) return
    const rowBox = row.getBoundingClientRect()
    const scrollerBox = scroller.getBoundingClientRect()
    if (rowBox.top < scrollerBox.top || rowBox.bottom > scrollerBox.bottom) {
      scroller.scrollTop += rowBox.top - scrollerBox.top - (scrollerBox.height - rowBox.height) / 2
    }
  }, [activeFilePath, rows, visibleCount])
  const stagedCount = changedFiles.filter((file) => file.staged).length
  const unstagedCount = changedFiles.filter((file) => file.unstaged).length
  const untrackedCount = changedFiles.filter((file) => file.scope === 'untracked').length
  const canStageAll = changedFiles.some((file) => (file.unstaged || file.scope === 'untracked') && file.scope !== 'conflicted')
  const canUnstageAll = changedFiles.some((file) => file.staged && file.scope !== 'conflicted')
  const bulkLocked = Boolean(stagingFilePath) || Boolean(bulkStageAction) || gitSnapshotLoading
  const conflictFiles = useMemo(() => changedFiles.filter((file) => file.scope === 'conflicted'), [changedFiles])
  const conflictOptions = useMemo<SelectOption[]>(() => conflictFiles.map((file) => ({ value: file.path, label: file.path })), [conflictFiles])

  const toggleDir = (path: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const openContextMenu = (event: ReactMouseEvent, relativePath: string, nodeKind: ProjectFileNodeKind) => {
    event.preventDefault()
    event.stopPropagation()
    setContextTarget({ x: event.clientX, y: event.clientY, nodeKind, nodeName: fileNameFromRelativePath(relativePath), relativePath })
  }
  const closeContextMenu = () => setContextTarget(null)

  const copyWithToast = async (value: string) => {
    const ok = await copyTextToClipboard(value)
    if (ok) toast.success(t('codeFileTree.copiedToClipboard'))
    else toast.error(t('codeFileTree.copyFailed'))
  }

  const handleOpenNodeFolder = async (relativePath: string, nodeKind: ProjectFileNodeKind) => {
    const folderPath = resolveTreeNodeFolderPath(repoRoot, relativePath, nodeKind)
    const revealPath = nodeKind === 'file' ? joinProjectPath(repoRoot, relativePath) : undefined
    await window.electronAPI.openFolder(folderPath, revealPath)
  }

  const handleOpenNodeTerminal = async (relativePath: string, nodeKind: ProjectFileNodeKind) => {
    await window.electronAPI.openPathTerminal(resolveTreeNodeFolderPath(repoRoot, relativePath, nodeKind))
  }

  const handleOpenNodeTerminalEmbedded = async (relativePath: string, nodeKind: ProjectFileNodeKind) => {
    const folderPath = resolveTreeNodeFolderPath(repoRoot, relativePath, nodeKind)
    const opened = await useAppStore.getState().addCollectionTerminal(projectId, folderPath)
    if (!opened) toast.error(t('codeFileTree.terminalLaunchFailed'))
  }

  const handleCopyNodeFile = async (relativePath: string) => {
    try {
      const result = await window.electronAPI.copyProjectFileToClipboard(repoRoot, relativePath)
      toast.success(t('codeFileTree.fileCopiedToClipboard', { name: result.name }))
    } catch (error) {
      const reason = error instanceof Error && error.message ? error.message : String(error)
      toast.error(t('codeFileTree.fileClipboardFailed', { reason }))
    }
  }

  const hasMoreRows = rows.length > visibleCount
  useEffect(() => {
    if (!hasMoreRows) return
    const node = sentinelRef.current
    const root = treeScrollRef.current
    if (!node || !root) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisibleCount((prev) => prev + FILE_TREE_CHUNK_SIZE)
      },
      { root, rootMargin: '200px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMoreRows, rows])

  const renderRow = ({ depth, node }: { depth: number; node: ChangedFileTreeNode }) => {
    if (node.kind === 'file') {
      return (
        <FileTreeFileRow
          key={`f:${node.file.path}`}
          active={activeFilePath === node.file.path}
          bulkStageAction={bulkStageAction}
          depth={depth}
          file={node.file}
          lastViewed={lastViewedFilePath === node.file.path && activeFilePath !== node.file.path}
          onContextMenu={(event) => openContextMenu(event, node.file.path, 'file')}
          onSelectFile={onSelectFile}
          onSetFileStaged={onSetFileStaged}
          rowRef={(element) => {
            if (element) rowRefsRef.current.set(node.file.path, element)
            else rowRefsRef.current.delete(node.file.path)
          }}
          stagingFilePath={stagingFilePath}
        />
      )
    }
    const collapsed = collapsedDirs.has(node.path)
    return (
      <div key={`d:${node.path}`}>
        <button
          type="button"
          className="flex w-full min-w-0 items-center gap-1 rounded-[8px] py-[4px] pr-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]"
          style={{ paddingLeft: depth * 12 + 6 }}
          onClick={() => toggleDir(node.path)}
          onContextMenu={(event) => openContextMenu(event, node.path, 'directory')}
          aria-expanded={!collapsed}
          title={node.path}
        >
          <ChevronRight className={`h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${collapsed ? '' : 'rotate-90'}`} />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-5 text-[color:var(--color-foreground)]">{node.name}</span>
          <span className="shrink-0 font-mono text-[9.5px] text-[color:var(--color-muted-foreground)]">{node.fileCount}</span>
        </button>
      </div>
    )
  }

  return (
    <div className="project-flush-side flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]">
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
        <div className="mx-4 mb-2 shrink-0 rounded-[11px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)]/70 p-2.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-destructive)]/12 text-[color:var(--color-destructive)]">
              <AlertTriangle className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold text-[color:var(--color-destructive)]">{t('detail.workingTreeConflictQuickTitle', { count: conflictedCount })}</p>
              <p className="truncate text-[10px] text-[color:var(--color-muted-foreground)]">{t('detail.workingTreeConflictQuickDescription')}</p>
            </div>
          </div>
          <Select
            ariaLabel={t('detail.workingTreeConflictQuickPick')}
            className="mt-2"
            triggerClassName="h-8 rounded-[8px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-background)] px-2.5"
            textSize="xs"
            value={activeFilePath && conflictFiles.some((file) => file.path === activeFilePath) ? activeFilePath : ''}
            options={conflictOptions}
            onChange={(value) => onSelectFile(value)}
            placeholder={t('detail.workingTreeConflictQuickPick')}
            emptyText={t('detail.workingTreeConflictQuickEmpty')}
            maxHeight={240}
            matchTriggerWidth
            renderValue={(option) =>
              option ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 font-mono font-semibold text-[color:var(--color-destructive)]">!</span>
                  <span className="truncate font-mono">{option.value.split('/').pop() || option.value}</span>
                </span>
              ) : (
                <span className="truncate">{t('detail.workingTreeConflictQuickPick')}</span>
              )
            }
            renderOption={(option, state) => (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 font-mono font-semibold text-[color:var(--color-destructive)]">!</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono">{option.value.split('/').pop() || option.value}</span>
                  <span className="block truncate text-[10px] text-[color:var(--color-muted-foreground)]">{option.value}</span>
                </span>
                {state.selected ? <span className="shrink-0 text-[color:var(--color-primary)]">✓</span> : null}
              </span>
            )}
          />
        </div>
      )}
      {fileActionError && <div className="mx-4 mb-2 shrink-0 rounded-[10px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-2.5 py-1.5 text-[10.5px] text-[color:var(--color-destructive)]">{fileActionError}</div>}

      <div ref={treeScrollRef} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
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
        ) : rows.length > 0 ? (
          <>
            {rows.slice(0, visibleCount).map(renderRow)}
            {hasMoreRows ? <div ref={sentinelRef} aria-hidden className="h-1" /> : null}
          </>
        ) : (
          <div className="flex h-full items-center justify-center px-3 text-center">
            <div>
              <p className="text-[12px] font-semibold text-[color:var(--color-foreground)]">{t('detail.workingTreeCleanTitle')}</p>
              <p className="mt-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.workingTreeCleanDescription')}</p>
            </div>
          </div>
        )}
      </div>
      {contextTarget ? (
        <CodeTreeContextMenu
          x={contextTarget.x}
          y={contextTarget.y}
          relativePath={contextTarget.relativePath}
          nodeName={contextTarget.nodeName}
          nodeKind={contextTarget.nodeKind}
          onOpenFolder={() => void handleOpenNodeFolder(contextTarget.relativePath, contextTarget.nodeKind)}
          onOpenTerminal={() => void handleOpenNodeTerminal(contextTarget.relativePath, contextTarget.nodeKind)}
          onOpenTerminalEmbedded={() => void handleOpenNodeTerminalEmbedded(contextTarget.relativePath, contextTarget.nodeKind)}
          onCopyName={() => void copyWithToast(contextTarget.nodeName)}
          onCopyRelativePath={() => void copyWithToast(normalizeRelativePathForCopy(contextTarget.relativePath))}
          onCopyAbsolutePath={() => void copyWithToast(joinProjectPath(repoRoot, contextTarget.relativePath))}
          onCopyRelativePathWithoutSlashes={() => void copyWithToast(removeRelativePathSlashes(contextTarget.relativePath))}
          onCopyFileToClipboard={contextTarget.nodeKind === 'file' ? () => void handleCopyNodeFile(contextTarget.relativePath) : undefined}
          onClose={closeContextMenu}
        />
      ) : null}
    </div>
  )
}
