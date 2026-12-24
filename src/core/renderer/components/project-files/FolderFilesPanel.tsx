import { ArrowLeft, FileCode2, FolderOpen, FolderTree, RefreshCw, Search } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileNode, ProjectFileNodeKind } from '../../../shared/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { CodeFileTree } from '../../pages/code/CodeFileTree'
import { CodeFileTreeSkeleton } from '../../pages/code/CodeFileTreeSkeleton'
import { parentDirectory } from '../../pages/code/code.helpers'
import { resolveMarkdownLinkTargetWithRootFallback } from '../../pages/code/code.markdownLinkTarget'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../../pages/code/code.treeDrag'
import { buildSelectionScopedTreeNodes, normalizeWorkspaceEntryPath } from '../../pages/code/code.workspaceRailModel'
import { DebouncedSearchInput } from '../../pages/code/DebouncedSearchInput'
import { ProjectTreeActionOverlays } from '../../pages/code/ProjectTreeActionOverlays'
import type { TranscriptContentDrawerTarget } from '../../pages/code/TranscriptContentDrawer'
import { treeDiag } from '../../pages/code/treeDiag'
import { type EmbeddedTerminalTarget, useCodeTreePathActions } from '../../pages/code/useCodeTreePathActions'
import { WorkspaceFileEditor, type WorkspaceFileEditorHandle, type WorkspaceFileSaveState } from '../../pages/code/WorkspaceFileEditor'
import { WorkspaceFileSaveIndicator } from '../../pages/code/WorkspaceFileSaveIndicator'
import { RequirementFilePreview } from '../../pages/requirements/RequirementFilePreview'
import { useRequirementFileTree } from '../../pages/requirements/useRequirementFileTree'
import { ToolbarPopover } from '../../pages/sessions/ToolbarPopover'

export type FolderFilesFocusRequest = {
  relativePath: string
  kind: 'file' | 'directory'
  /** 引用里带的源码行号（`path:行号`）：文件预览打开后定位到该行。 */
  line: number | null
  token: number
}

type FolderFilesPanelProps = {
  projectId: string
  projectPath: string
  /**
   * 面板入口路径：
   * - 空数组：整项目树（Agent 右栏）；
   * - 单目录（尾斜杠）：整项目树并展开定位到该目录；
   * - 多路径 / 混合多选：按所选项裁剪的入口树（文件为叶子行、目录可展开子树）。
   */
  relativePaths?: readonly string[]
  /** 面板实例标识：隔离不同面板的树内选择上下文。 */
  scopeId?: string
  /** 行显示名覆盖（转录标题等）；必须稳定引用。 */
  displayLabelByPath?: ReadonlyMap<string, string>
  transcriptDirDisplayMode?: 'title' | 'default'
  onToggleTranscriptDirDisplayMode?: () => void
  showPreviewTreePicker?: boolean
  /** 预览内导航是否保留返回栈（Code 工作区面板 true；Agent 右栏 false 保持替换语义）。 */
  historyNavigation?: boolean
  /** 外部聚焦请求：文件=直接打开预览；文件夹=树内展开并定位高亮（token 单调递增）。 */
  focusRequest?: FolderFilesFocusRequest | null
  onFocusConsumed?: (token: number) => void
  previewFont?: { markdownSize: number; sourceSize: number } | null
  /** Code 工作区面板传入：用可编辑的 WorkspaceFileEditor 替代只读预览（agent 右栏不传，保持只读）。 */
  editorInstanceId?: string
  /** 把内部编辑实例 ref 提升给外层，供关闭面板时判断 dirty / 请求关闭。 */
  editorHandleRef?: (handle: WorkspaceFileEditorHandle | null) => void
  /** 把内部编辑实例的变更状态上报给外层。 */
  onEditorSaveStateChange?: (state: WorkspaceFileSaveState) => void
  onPreviewContextMenuCapture?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onRevealFolder: (relativePath: string) => void
  onOpenInCodePage: (relativePath: string, line?: number) => void
  onOpenFileInWorkspace?: (relativePath: string, line?: number) => void
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
  /** 代码页工作区面板传入：右键「在内置终端中打开」/脚本运行落到页内终端面板（不传沿用全局浮层）。 */
  openEmbeddedTerminal?: EmbeddedTerminalTarget
}

const NOOP_SET_ACTIVE_CONTENT_SEARCH_LOCATION = () => undefined
const NOOP_SET_IS_EXPLORER_OPEN = () => undefined
const EMPTY_RELATIVE_PATHS: readonly string[] = []

/**
 * 文件夹式工作区面板的共享实现：筛选框 + 刷新 + 文件树 + 只读预览（钻取）。
 * Agent 右栏与 Code 页工作区文件夹面板共用；支持单目录（整项目树定位）与多选合并（所选项裁剪）。
 */
export function FolderFilesPanel({
  projectId,
  projectPath,
  relativePaths = EMPTY_RELATIVE_PATHS,
  scopeId,
  displayLabelByPath,
  transcriptDirDisplayMode,
  onToggleTranscriptDirDisplayMode,
  showPreviewTreePicker = false,
  historyNavigation = false,
  focusRequest = null,
  onFocusConsumed,
  previewFont = null,
  editorInstanceId,
  editorHandleRef,
  onEditorSaveStateChange,
  onPreviewContextMenuCapture,
  onRevealFolder,
  onOpenInCodePage,
  onOpenFileInWorkspace,
  onOpenTranscriptReference,
  openEmbeddedTerminal,
}: FolderFilesPanelProps) {
  const { t } = useI18n()
  const tree = useRequirementFileTree({ projectPath })
  const [query, setQuery] = useState('')
  const [searchNodes, setSearchNodes] = useState<ProjectFileNode[] | null>(null)
  const [isSearching, setIsSearching] = useState(false)
  const [previewPath, setPreviewPath] = useState<string | null>(null)
  const previewPathRef = useRef<string | null>(null)
  previewPathRef.current = previewPath
  const [previewHistory, setPreviewHistory] = useState<string[]>([])
  const [previewLine, setPreviewLine] = useState<number | null>(null)
  const [revealToken, setRevealToken] = useState(0)
  const [previewExcludedKind, setPreviewExcludedKind] = useState<ProjectFileNodeKind | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [editorSaveState, setEditorSaveState] = useState<WorkspaceFileSaveState>({ isDirty: false, saveStatus: 'idle' })
  const handleEditorSaveStateChange = useCallback(
    (state: WorkspaceFileSaveState) => {
      setEditorSaveState(state)
      onEditorSaveStateChange?.(state)
    },
    [onEditorSaveStateChange],
  )
  const [locateFolderRequest, setLocateFolderRequest] = useState<{ relativePath: string; token: number } | null>(null)
  const locateTokenRef = useRef(0)
  const [fileTreeOpen, setFileTreeOpen] = useState(false)
  /** 文件树 picker 的「加载完再定位」令牌：父目录异步展开完成后递增，触发树滚到激活文件行。 */
  const [pickerRevealToken, setPickerRevealToken] = useState(0)
  const fileTreeAnchorRef = useRef<HTMLButtonElement | null>(null)
  const lastFocusTokenRef = useRef(0)
  const [pendingFolderFocus, setPendingFolderFocus] = useState<{ relativePath: string; token: number } | null>(null)
  const appliedEntryScopeRef = useRef('')
  /** 入口路径存在性校验结果：null = 尚未校验完成；数组 = 已确认不存在的入口。 */
  const [missingEntryPaths, setMissingEntryPaths] = useState<string[] | null>(null)

  const normalizedEntries = useMemo(() => relativePaths.map(normalizeWorkspaceEntryPath).filter(Boolean), [relativePaths])
  // 单目录 / 多选 / 混合一律按所选项裁剪：面板只渲染拖进来的路径本身，不再展示整棵项目树。
  const isScopedSelection = normalizedEntries.length > 0
  const entriesKey = normalizedEntries.join('\n')

  const flatMode = query.trim().length > 0
  const scopeBase = `${scopeId ? `panel:${scopeId}` : 'agent-rail'}:${projectId}${entriesKey ? `:${entriesKey}` : ''}`
  const selectionScopeKey = `${scopeBase}:${flatMode ? query.trim() : 'tree'}`

  const openPreview = useCallback(
    (relativePath: string, excludedKind: ProjectFileNodeKind | null = null, line: number | null = null) => {
      const current = previewPathRef.current
      if (historyNavigation && current && current !== relativePath) {
        setPreviewHistory((history) => [...history, current])
      }
      setPreviewExcludedKind(excludedKind)
      previewPathRef.current = relativePath
      setPreviewPath(relativePath)
      setPreviewLine(line)
      if (line !== null) setRevealToken((token) => token + 1)
    },
    [historyNavigation],
  )

  const closePreview = useCallback(() => {
    setPreviewExcludedKind(null)
    previewPathRef.current = null
    setPreviewPath(null)
    setPreviewHistory([])
    setPreviewLine(null)
  }, [])

  const handlePreviewBack = useCallback(() => {
    if (previewHistory.length === 0) {
      closePreview()
      return
    }
    const previous = previewHistory[previewHistory.length - 1]
    setPreviewHistory((history) => history.slice(0, -1))
    setPreviewExcludedKind(null)
    previewPathRef.current = previous
    setPreviewPath(previous)
    setPreviewLine(null)
  }, [closePreview, previewHistory])

  const revealLineRequest = useMemo(() => (previewLine === null ? null : { line: previewLine, token: revealToken }), [previewLine, revealToken])

  const openPreviewOnly = useCallback(
    (relativePath: string) => {
      openPreview(relativePath)
    },
    [openPreview],
  )
  const openPreviewExcluded = useCallback(
    (relativePath: string, nodeKind: ProjectFileNodeKind) => {
      openPreview(relativePath, nodeKind)
    },
    [openPreview],
  )

  const actions = useCodeTreePathActions({
    isNarrowViewport: false,
    openContentSearchMatch: openPreviewOnly,
    openFile: openPreviewOnly,
    openExcludedEntry: openPreviewExcluded,
    openFileWithTreeLocate: openPreviewOnly,
    projectId,
    projectPath,
    selectionScopeKey,
    setActiveContentSearchLocation: NOOP_SET_ACTIVE_CONTENT_SEARCH_LOCATION,
    setIsExplorerOpen: NOOP_SET_IS_EXPLORER_OPEN,
    transcriptDirDisplayMode,
    onToggleTranscriptDirDisplayMode,
    openEmbeddedTerminal,
  })

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed || !projectPath) {
      setSearchNodes(null)
      setIsSearching(false)
      return
    }
    let cancelled = false
    setIsSearching(true)
    void window.electronAPI
      .searchProjectFiles(projectPath, trimmed)
      .then((nodes) => {
        if (cancelled) return
        setSearchNodes(nodes)
        setIsSearching(false)
      })
      .catch(() => {
        if (cancelled) return
        setSearchNodes([])
        setIsSearching(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectPath, query, refreshNonce])

  const requestLocateFolder = useCallback((relativePath: string) => {
    locateTokenRef.current += 1
    setLocateFolderRequest({ relativePath, token: locateTokenRef.current })
  }, [])

  // 入口路径（单目录/多选）：树就绪后展开祖先并定位；多选裁剪还需加载所选项的父链。
  useEffect(() => {
    if (normalizedEntries.length === 0) return
    if (tree.status !== 'ready') return
    const key = `${projectPath}\n${entriesKey}`
    if (appliedEntryScopeRef.current === key) return
    appliedEntryScopeRef.current = key
    void (async () => {
      for (const entry of normalizedEntries) {
        const isDir = entry.endsWith('/')
        const path = isDir ? entry.slice(0, -1) : entry
        if (!path) continue
        await tree.revealRelativePath(path, isDir ? 'directory' : 'file')
      }
      const first = normalizedEntries[0]
      if (first) requestLocateFolder(first.endsWith('/') ? first.slice(0, -1) : first)
    })()
  }, [entriesKey, normalizedEntries, projectPath, requestLocateFolder, tree])

  // 恢复后的入口路径可能已被删除：逐条 stat，全部失效时显示错误态而不是空树提示。
  useEffect(() => {
    if (normalizedEntries.length === 0 || !projectPath) {
      setMissingEntryPaths(null)
      return
    }
    let cancelled = false
    setMissingEntryPaths(null)
    void (async () => {
      const missing: string[] = []
      for (const entry of normalizedEntries) {
        const isDir = entry.endsWith('/')
        const path = isDir ? entry.slice(0, -1) : entry
        if (!path) continue
        try {
          if (isDir) await window.electronAPI.listProjectDirectoryFiles(projectPath, path)
          else await window.electronAPI.statProjectFile(projectPath, path)
        } catch {
          missing.push(entry)
        }
      }
      if (!cancelled) setMissingEntryPaths(missing)
    })()
    return () => {
      cancelled = true
    }
  }, [entriesKey, normalizedEntries, projectPath, refreshNonce])

  useEffect(() => {
    if (!focusRequest || focusRequest.token === lastFocusTokenRef.current) return
    lastFocusTokenRef.current = focusRequest.token
    onFocusConsumed?.(focusRequest.token)
    if (focusRequest.kind === 'file') {
      setPendingFolderFocus(null)
      openPreview(focusRequest.relativePath, null, focusRequest.line)
      return
    }
    closePreview()
    setQuery('')
    setPendingFolderFocus({ relativePath: focusRequest.relativePath, token: focusRequest.token })
  }, [focusRequest, onFocusConsumed, openPreview, closePreview])

  useEffect(() => {
    if (!pendingFolderFocus) return
    if (tree.status === 'idle' || tree.status === 'loading') return
    if (tree.status === 'error') {
      setPendingFolderFocus(null)
      return
    }
    const { relativePath } = pendingFolderFocus
    setPendingFolderFocus(null)
    void (async () => {
      await tree.revealRelativePath(relativePath, 'directory')
      requestLocateFolder(relativePath)
    })()
  }, [pendingFolderFocus, requestLocateFolder, tree])

  const handleRefresh = useCallback(() => {
    void tree.refreshTree()
    setRefreshNonce((prev) => prev + 1)
  }, [tree])

  const handleToggleFileTree = useCallback(async () => {
    treeDiag('DIAG toggle-click', { fileTreeOpen, previewPath, expanded: tree.expandedDirectories.size, nodes: tree.nodes.length })
    if (!fileTreeOpen && previewPath) {
      // 先等父目录逐层加载+展开完成，再递增定位令牌——确保 picker 里的树挂载时目标行已在可视树里。
      await tree.revealRelativePath(previewPath, 'file')
      treeDiag('DIAG reveal-awaited', { previewPath, expanded: tree.expandedDirectories.size, nodes: tree.nodes.length })
      setPickerRevealToken((token) => {
        treeDiag('DIAG token-bump', { next: token + 1 })
        return token + 1
      })
    }
    setFileTreeOpen((prev) => !prev)
  }, [fileTreeOpen, previewPath, tree])

  useEffect(() => {
    if (!previewPath) setFileTreeOpen(false)
  }, [previewPath])

  const locateNodeFolderInTree = useCallback(
    async (relativePath: string) => {
      const normalized = relativePath.trim()
      if (!normalized) return
      const folderPath = parentDirectory(normalized)
      if (!folderPath) {
        requestLocateFolder('')
        return
      }
      await tree.revealRelativePath(folderPath, 'directory')
      requestLocateFolder(folderPath)
    },
    [requestLocateFolder, tree],
  )

  const revealDirectoryInTree = useCallback(
    async (relativePath: string) => {
      await tree.revealRelativePath(relativePath, 'directory')
      requestLocateFolder(relativePath)
    },
    [requestLocateFolder, tree],
  )

  const handleLocateNodeFolder = useCallback(
    (relativePath: string) => {
      void locateNodeFolderInTree(relativePath)
    },
    [locateNodeFolderInTree],
  )
  const handleCopyNodeToClipboard = useCallback(
    (relativePath: string) => {
      void actions.handleCopyTreeNodeToClipboard(relativePath)
    },
    [actions.handleCopyTreeNodeToClipboard],
  )
  const handleZipNodeFolder = useCallback(
    (relativePath: string, nodeName: string, zipName?: string) => {
      void actions.handleZipTreeNode(relativePath, nodeName, zipName)
    },
    [actions.handleZipTreeNode],
  )
  const handleCopyNodeZipToClipboard = useCallback(
    (relativePath: string, nodeName: string) => {
      void actions.handleCopyTreeNodeZipToClipboard(relativePath, nodeName)
    },
    [actions.handleCopyTreeNodeZipToClipboard],
  )
  const handlePickerSelectFile = useCallback(
    (relativePath: string) => {
      openPreview(relativePath)
      setFileTreeOpen(false)
    },
    [openPreview],
  )

  const visibleNodes = flatMode ? (searchNodes ?? []) : tree.nodes
  const renderedTreeNodes = useMemo(() => (flatMode || !isScopedSelection ? visibleNodes : buildSelectionScopedTreeNodes(visibleNodes, normalizedEntries)), [flatMode, isScopedSelection, normalizedEntries, visibleNodes])
  const hasContent = renderedTreeNodes.length > 0
  const showLoading = !flatMode && !hasContent && (tree.status === 'loading' || tree.status === 'idle')
  const showError = !flatMode && !hasContent && tree.status === 'error'
  const showTreeEmpty = !flatMode && !hasContent && tree.status === 'ready'
  const showNoResults = flatMode && !isSearching && visibleNodes.length === 0
  const allEntriesMissing = missingEntryPaths !== null && normalizedEntries.length > 0 && missingEntryPaths.length === normalizedEntries.length

  return (
    <section className="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div className={`min-h-0 flex-1 flex-col ${previewPath ? 'invisible' : 'flex'}`} aria-hidden={previewPath ? true : undefined}>
        <div className="code-panel-header">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-[color:var(--color-secondary-foreground)]" strokeWidth={2} />
            <DebouncedSearchInput
              placeholder={t('localAgent.rail.filterFiles')}
              debounceMs={250}
              onQueryChange={(value) => {
                setQuery(value)
                closePreview()
              }}
              leadingIcon={null}
              inputClassName="quiet-control h-8 w-full rounded-full pl-8 pr-7 text-[11px]"
            />
          </div>
          <Tooltip content={t('localAgent.rail.refreshTree')} delayMs={80}>
            <button
              type="button"
              aria-label={t('localAgent.rail.refreshTree')}
              onClick={handleRefresh}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${tree.isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </Tooltip>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          <CodeFileTree
            nodes={renderedTreeNodes}
            projectPath={projectPath}
            selectionScopeKey={selectionScopeKey}
            suppressEmptyState
            expandedDirectories={tree.expandedDirectories}
            onToggleDirectory={tree.toggleDirectory}
            flatFileListMode={flatMode}
            activeRelativePath={previewPath ?? ''}
            draggableNodes
            locateFolderRequest={locateFolderRequest}
            onLocateNodeFolder={handleLocateNodeFolder}
            onSearchFoldersInFolder={actions.handleSearchFoldersInFolder}
            onSelectFile={openPreviewOnly}
            onSelectExcluded={actions.handleSelectExcluded}
            onOpenNodeFolder={actions.handleOpenTreeNodeFolder}
            onOpenNodeTerminal={actions.handleOpenTreeNodeTerminal}
            onOpenNodeTerminalEmbedded={actions.handleOpenTreeNodeEmbeddedTerminal}
            onCopyNodeName={actions.handleCopyTreeNodeName}
            onCopyNodeRelativePath={actions.handleCopyTreeNodeRelativePath}
            onCopyNodeAbsolutePath={actions.handleCopyTreeNodeAbsolutePath}
            onCopyNodeRelativePathWithoutSlashes={actions.handleCopyTreeNodeRelativePathWithoutSlashes}
            onCopyNodeToClipboard={handleCopyNodeToClipboard}
            onZipNodeFolder={handleZipNodeFolder}
            onCopyNodeZipToClipboard={handleCopyNodeZipToClipboard}
            onRunNodeScriptInSystemTerminal={actions.handleExecuteScriptInSystemTerminal}
            onRunNodeScriptInEmbeddedTerminal={actions.handleExecuteScriptInEmbeddedTerminal}
            onResolveNodeRunnableScript={actions.resolveTreeNodeRunnableScript}
            onFindNodeFilesByName={actions.handleFindTreeNodeFilesByName}
            onCopySelectedRelativePaths={actions.handleCopySelectedRelativePaths}
            onCopySelectedAbsolutePaths={actions.handleCopySelectedAbsolutePaths}
            onCopySelectedNames={actions.handleCopySelectedNames}
            onCopySelectedFiles={actions.handleCopySelectedFiles}
            onCopySelectedZipToClipboard={actions.handleCopySelectedZipToClipboard}
            displayLabelByPath={displayLabelByPath}
            transcriptDirDisplayActionLabel={actions.transcriptDirDisplayActionLabel}
            onTranscriptDirDisplayToggle={onToggleTranscriptDirDisplayMode ? actions.handleToggleTranscriptDirDisplayMode : undefined}
          />

          {allEntriesMissing ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
              <FileCode2 className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
              <p className="text-xs leading-relaxed text-[color:var(--color-foreground)]">{t('requirement.viewer.readFailed')}</p>
              <p className="max-w-[420px] text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.workspaceMissingEntries')}</p>
              <p className="max-w-[420px] whitespace-pre-line break-all font-mono text-[10.5px] leading-relaxed text-[color:var(--color-muted-foreground)]">{normalizedEntries.join('\n')}</p>
            </div>
          ) : showLoading || isSearching ? (
            <div className="absolute inset-0 bg-[color:var(--color-background-sunken)]/54 backdrop-blur-[5px]">
              <CodeFileTreeSkeleton label={t('requirement.tree.loading')} />
            </div>
          ) : showError ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
              <p className="text-xs leading-relaxed text-[color:var(--color-destructive)]">{tree.error ?? t('requirement.tree.error')}</p>
              <button type="button" onClick={() => void tree.refreshTree()} className="mt-1 inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
                <RefreshCw className="h-3 w-3" />
                {t('requirement.tree.retry')}
              </button>
            </div>
          ) : showTreeEmpty || showNoResults ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
              <FolderOpen className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
              <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{showNoResults ? t('localAgent.rail.noSearchResults') : t('requirement.tree.empty')}</p>
            </div>
          ) : null}
        </div>
      </div>

      {previewPath ? (
        <div className="absolute inset-0 z-10 flex min-h-0 flex-col overflow-hidden bg-[color:var(--color-card-solid)]">
          <div className="code-panel-header">
            <Tooltip content={t('localAgent.rail.back')} delayMs={80}>
              <button
                type="button"
                aria-label={t('localAgent.rail.back')}
                onClick={handlePreviewBack}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
            <span
              draggable
              onDragStart={(event) => {
                if (writeProjectPathsToDataTransfer(event.dataTransfer, [previewPath]) === 0) event.preventDefault()
              }}
              onDragEnd={endProjectPathDrag}
              className="min-w-0 flex-1 cursor-grab truncate font-mono text-[11px] text-[color:var(--color-foreground)] active:cursor-grabbing"
              title={previewLine ? `${previewPath}:${previewLine}` : previewPath}
            >
              {previewPath}
              {previewLine ? <span className="text-[color:var(--color-muted-foreground)]">:{previewLine}</span> : null}
            </span>
            {editorInstanceId && !previewExcludedKind && <WorkspaceFileSaveIndicator isDirty={editorSaveState.isDirty} saveStatus={editorSaveState.saveStatus} />}
            {showPreviewTreePicker ? (
              <Tooltip content={t('localAgent.rail.openFileTree')} delayMs={80}>
                <button
                  ref={fileTreeAnchorRef}
                  type="button"
                  aria-label={t('localAgent.rail.openFileTree')}
                  aria-expanded={fileTreeOpen}
                  onClick={handleToggleFileTree}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                >
                  <FolderTree className="h-3.5 w-3.5" />
                </button>
              </Tooltip>
            ) : null}
            <Tooltip content={t('localAgent.rail.refreshTree')} delayMs={80}>
              <button
                type="button"
                aria-label={t('localAgent.rail.refreshTree')}
                onClick={handleRefresh}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${tree.isRefreshing ? 'animate-spin' : ''}`} />
              </button>
            </Tooltip>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden" onContextMenuCapture={onPreviewContextMenuCapture}>
            {editorInstanceId && !previewExcludedKind ? (
              <WorkspaceFileEditor
                key={editorInstanceId}
                ref={editorHandleRef}
                instanceId={editorInstanceId}
                projectId={projectId}
                projectPath={projectPath}
                initialRelativePath={previewPath ?? ''}
                revealLine={revealLineRequest}
                onSaveStateChange={handleEditorSaveStateChange}
                onOpenFileInWorkspace={onOpenFileInWorkspace}
                onOpenInContentArea={onOpenInCodePage}
                onOpenTranscriptReference={onOpenTranscriptReference}
              />
            ) : (
              <RequirementFilePreview
                key={`${previewPath}:${refreshNonce}`}
                projectId={projectId}
                projectPath={projectPath}
                relativePath={previewPath}
                excludedNodeKind={previewExcludedKind}
                revealLine={revealLineRequest}
                previewFont={previewFont}
                onRevealFolder={onRevealFolder}
                onOpenInCodePage={onOpenInCodePage}
                onOpenFile={(relativePath, line) => openPreview(relativePath, null, line ?? null)}
                onOpenFileInWorkspace={onOpenFileInWorkspace}
                onOpenInContentArea={(relativePath, _rootRelativeFallback, line) => onOpenInCodePage(relativePath, line)}
                onOpenTranscriptReference={onOpenTranscriptReference}
                t={t}
              />
            )}
          </div>
        </div>
      ) : null}

      {previewPath && fileTreeOpen && showPreviewTreePicker ? (
        <ToolbarPopover open={fileTreeOpen} onClose={() => setFileTreeOpen(false)} anchorRef={fileTreeAnchorRef} width={320} maxHeight={430} placement="left-top">
          <div className="flex shrink-0 items-center gap-1.5 px-3 pb-1 pt-2.5">
            <FolderTree className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
            <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.rail.tabFiles')}</span>
          </div>
          <div className="flex min-h-0 flex-col px-1 pb-1.5" style={{ height: 350 }}>
            <CodeFileTree
              nodes={tree.nodes}
              projectPath={projectPath}
              selectionScopeKey={`${selectionScopeKey}:picker`}
              expandedDirectories={tree.expandedDirectories}
              onToggleDirectory={tree.toggleDirectory}
              activeRelativePath={previewPath}
              revealActiveToken={pickerRevealToken}
              draggableNodes
              locateFolderRequest={locateFolderRequest}
              onLocateNodeFolder={handleLocateNodeFolder}
              onSearchFoldersInFolder={actions.handleSearchFoldersInFolder}
              onSelectFile={handlePickerSelectFile}
              onSelectExcluded={actions.handleSelectExcluded}
              onOpenNodeFolder={actions.handleOpenTreeNodeFolder}
              onOpenNodeTerminal={actions.handleOpenTreeNodeTerminal}
              onOpenNodeTerminalEmbedded={actions.handleOpenTreeNodeEmbeddedTerminal}
              onCopyNodeName={actions.handleCopyTreeNodeName}
              onCopyNodeRelativePath={actions.handleCopyTreeNodeRelativePath}
              onCopyNodeAbsolutePath={actions.handleCopyTreeNodeAbsolutePath}
              onCopyNodeRelativePathWithoutSlashes={actions.handleCopyTreeNodeRelativePathWithoutSlashes}
              onCopyNodeToClipboard={handleCopyNodeToClipboard}
              onZipNodeFolder={handleZipNodeFolder}
              onCopyNodeZipToClipboard={handleCopyNodeZipToClipboard}
              onRunNodeScriptInSystemTerminal={actions.handleExecuteScriptInSystemTerminal}
              onRunNodeScriptInEmbeddedTerminal={actions.handleExecuteScriptInEmbeddedTerminal}
              onResolveNodeRunnableScript={actions.resolveTreeNodeRunnableScript}
              onFindNodeFilesByName={actions.handleFindTreeNodeFilesByName}
              onCopySelectedRelativePaths={actions.handleCopySelectedRelativePaths}
              onCopySelectedAbsolutePaths={actions.handleCopySelectedAbsolutePaths}
              onCopySelectedNames={actions.handleCopySelectedNames}
              onCopySelectedFiles={actions.handleCopySelectedFiles}
              onCopySelectedZipToClipboard={actions.handleCopySelectedZipToClipboard}
              displayLabelByPath={displayLabelByPath}
              transcriptDirDisplayActionLabel={actions.transcriptDirDisplayActionLabel}
              onTranscriptDirDisplayToggle={onToggleTranscriptDirDisplayMode ? actions.handleToggleTranscriptDirDisplayMode : undefined}
            />
          </div>
        </ToolbarPopover>
      ) : null}

      <ProjectTreeActionOverlays projectPath={projectPath} actions={actions} onRevealDirectory={(relativePath) => void revealDirectoryInTree(relativePath)} onOpenFileFromSearch={(relativePath) => openPreview(relativePath)} />
    </section>
  )
}
