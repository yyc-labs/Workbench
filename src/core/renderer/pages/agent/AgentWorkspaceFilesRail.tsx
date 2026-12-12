import { ArrowLeft, FolderOpen, FolderTree, RefreshCw, Search } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileNode, ProjectFileNodeKind } from '../../../shared/types'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { CodeFileTree } from '../code/CodeFileTree'
import { CodeFileTreeSkeleton } from '../code/CodeFileTreeSkeleton'
import { parentDirectory } from '../code/code.helpers'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'
import { DebouncedSearchInput } from '../code/DebouncedSearchInput'
import { ProjectTreeActionOverlays } from '../code/ProjectTreeActionOverlays'
import { useCodeTreePathActions } from '../code/useCodeTreePathActions'
import { RequirementFilePreview } from '../requirements/RequirementFilePreview'
import { useRequirementFileTree } from '../requirements/useRequirementFileTree'
import { ToolbarPopover } from '../sessions/ToolbarPopover'
import { AgentPreviewFontMenu } from './AgentPreviewFontMenu'
import { useAgentPreviewFont } from './agentPreviewFont'

type AgentWorkspaceFilesRailProps = {
  projectId: string
  projectPath: string
  /** 外部聚焦请求：文件=直接打开预览；文件夹=树内展开并定位高亮（token 单调递增）。 */
  focusRequest?: AgentWorkspaceFilesFocusRequest | null
  /** 请求被消费后通知页面清空，避免切换 tab/重挂载时重放。 */
  onFocusConsumed?: (token: number) => void
}

export type AgentWorkspaceFilesFocusRequest = {
  relativePath: string
  kind: 'file' | 'directory'
  /** 引用里带的源码行号（`path:行号`）：文件预览打开后定位到该行。 */
  line: number | null
  token: number
}

/**
 * useCodeTreePathActions 的入参必须是稳定引用：它会把入参派生成一整批右键 handler，
 * 每次渲染换新会让 CodeFileTree 的 memo 失效，整棵文件树跟着无关渲染重渲染。
 * 本页没有搜索视图/窄屏抽屉，这两个 setter 用模块级空实现即可。
 */
const NOOP_SET_ACTIVE_CONTENT_SEARCH_LOCATION = () => undefined
const NOOP_SET_IS_EXPLORER_OPEN = () => undefined

/**
 * 右 rail「工作区文件」：筛选框 + 文件树 + 只读预览（drill-in）。
 * 树与代码页完全同款：CodeFileTree + useProjectTreeExplorer 共享数据层 + useCodeTreePathActions
 * 完整右键动作（复制/zip/终端/脚本/按名搜索/定位）；预览同样复用代码页查看器，各类型自带工具按钮。
 * 白底栏 + 卡片承载，树常驻挂载，预览态只隐藏不卸载。
 *
 * memo 是必需的：对话流式每帧都会换掉 localAgentThreadTurns 引用并重渲染 AgentWorkspacePage，
 * 本栏数据全来自文件树 hook、与流式内容无关，不拦一层就会每帧重建 arborist 可见节点、
 * 重渲染全部行与行内 Tooltip，鼠标悬停的行 hover 高亮被反复打断（行高亮闪烁）。
 */
export const AgentWorkspaceFilesRail = memo(function AgentWorkspaceFilesRail({ projectId, projectPath, focusRequest = null, onFocusConsumed }: AgentWorkspaceFilesRailProps) {
  const { t } = useI18n()
  const tree = useRequirementFileTree({ projectPath })
  const [query, setQuery] = useState('')
  const [searchNodes, setSearchNodes] = useState<ProjectFileNode[] | null>(null)
  const [isSearching, setIsSearching] = useState(false)
  const [previewPath, setPreviewPath] = useState<string | null>(null)
  const [previewLine, setPreviewLine] = useState<number | null>(null)
  // 同一文件连点两个不同行号时，行号本身会重复，用 token 保证每次都能重新定位。
  const [revealToken, setRevealToken] = useState(0)
  const [previewExcludedKind, setPreviewExcludedKind] = useState<ProjectFileNodeKind | null>(null)
  // 刷新 = 直接重新获取：树重拉 + 当前预览文件重读（靠 key 重挂载走 readProjectFile）。
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [locateFolderRequest, setLocateFolderRequest] = useState<{ relativePath: string; token: number } | null>(null)
  const locateTokenRef = useRef(0)
  // 预览头「文件树」弹卡：不离开预览即可切文件；打开时先把当前文件所在目录展开。
  const [fileTreeOpen, setFileTreeOpen] = useState(false)
  const fileTreeAnchorRef = useRef<HTMLButtonElement | null>(null)
  // 输入框附件点击带来的聚焦请求：文件夹需要等树就绪后再展开定位。
  const lastFocusTokenRef = useRef(0)
  const [pendingFolderFocus, setPendingFolderFocus] = useState<{ relativePath: string; token: number } | null>(null)
  // 预览字号是页面级偏好（localStorage）：右键预览内容区弹卡片，Markdown 正文与源码分开存。
  const previewFontControls = useAgentPreviewFont()

  const flatMode = query.trim().length > 0
  const selectionScopeKey = `agent-rail:${projectId}:${flatMode ? query.trim() : 'tree'}`

  const openPreview = useCallback((relativePath: string, excludedKind: ProjectFileNodeKind | null = null, line: number | null = null) => {
    setPreviewExcludedKind(excludedKind)
    setPreviewPath(relativePath)
    setPreviewLine(line)
    if (line !== null) setRevealToken((token) => token + 1)
  }, [])

  const closePreview = useCallback(() => {
    setPreviewExcludedKind(null)
    setPreviewPath(null)
  }, [])

  // 保证只在行号/定位令牌真正变化时换对象，否则每次渲染都会让预览重新跳回该行。
  const revealLineRequest = useMemo(() => (previewLine === null ? null : { line: previewLine, token: revealToken }), [previewLine, revealToken])

  // openPreview 已用 useCallback 固定，这里再包一层：保持与 actions 入参签名一致且引用稳定。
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
    const startedAt = Date.now()
    console.log(`[agent-rail-tree] search start q=${trimmed}`)
    void window.electronAPI
      .searchProjectFiles(projectPath, trimmed)
      .then((nodes) => {
        if (cancelled) return
        console.log(`[agent-rail-tree] search done q=${trimmed} +${Date.now() - startedAt}ms count=${nodes.length}`)
        setSearchNodes(nodes)
        setIsSearching(false)
      })
      .catch((error) => {
        if (cancelled) return
        console.warn(`[agent-rail-tree] search failed q=${trimmed} +${Date.now() - startedAt}ms`, error)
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

  // 外部聚焦请求（输入框附件点击）：文件直接进预览；文件夹挂起，等树加载完再展开定位。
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
  }, [pendingFolderFocus, tree, requestLocateFolder])

  const handleRefresh = useCallback(() => {
    console.log(`[agent-rail-tree] refresh clicked status=${tree.status} isRefreshing=${tree.isRefreshing} isSearching=${isSearching}`)
    void tree.refreshTree()
    setRefreshNonce((prev) => prev + 1)
  }, [tree, isSearching])

  const handleToggleFileTree = useCallback(() => {
    if (!fileTreeOpen && previewPath) void tree.revealRelativePath(previewPath, 'file')
    setFileTreeOpen((prev) => !prev)
  }, [fileTreeOpen, previewPath, tree])

  // 回到树列表（预览关闭）时弹卡没有锚点场景，一并收起。
  useEffect(() => {
    if (!previewPath) setFileTreeOpen(false)
  }, [previewPath])

  // 诊断日志：状态每次迁移打一条；进入 busy 后 10s 未脱困打 warn。
  useEffect(() => {
    console.log(`[agent-rail-tree] state status=${tree.status} isRefreshing=${tree.isRefreshing} nodes=${tree.nodes.length} expanded=${tree.expandedDirectories.size} flat=${flatMode} searching=${isSearching} error=${tree.error ?? ''}`)
    if (tree.status !== 'loading' && !isSearching) return
    const timer = window.setTimeout(() => {
      console.warn(`[agent-rail-tree] busy >10s status=${tree.status} isRefreshing=${tree.isRefreshing} searching=${isSearching} flat=${flatMode}`)
    }, 10_000)
    return () => window.clearTimeout(timer)
  }, [tree.status, tree.isRefreshing, tree.nodes.length, tree.expandedDirectories.size, tree.error, flatMode, isSearching])

  /** 右键「定位所在文件夹」：与代码页同语义——根下文件滚到顶，其余展开并闪烁定位父目录。 */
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

  // 树的行/右键回调全部固定引用：CodeFileTree 是 memo 组件，内联箭头会在每次渲染换新引用，
  // 使 memo 失效并在流式增量下反复重建可见节点（行 hover 高亮跟着闪）。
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
  // 预览头「文件树」弹卡里选行后直接回预览，不回预览器则等同普通打开。
  const handlePickerSelectFile = useCallback(
    (relativePath: string) => {
      openPreview(relativePath)
      setFileTreeOpen(false)
    },
    [openPreview],
  )

  const visibleNodes = flatMode ? (searchNodes ?? []) : tree.nodes
  const hasContent = visibleNodes.length > 0
  const showLoading = !flatMode && !hasContent && (tree.status === 'loading' || tree.status === 'idle')
  const showError = !flatMode && !hasContent && tree.status === 'error'
  const showTreeEmpty = !flatMode && !hasContent && tree.status === 'ready'
  const showNoResults = flatMode && !isSearching && visibleNodes.length === 0

  return (
    <section className="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      {/* 预览开启时只让文件树不可见但保留布局：display:none 会把测量高度压成 0，
          CodeFileTree 退化成骨架屏并卸载 arborist 列表，返回时滚动位置清零。 */}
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

        {/* 容器靠 .code-tree-virtual-wrap 的 flex:1 撑高，父层必须是 flex-col；预览态由外层 invisible 保树状态与滚动位置。 */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <CodeFileTree
            nodes={visibleNodes}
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
          />

          {showLoading || isSearching ? (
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
                onClick={closePreview}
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

          <div className="min-h-0 flex-1 overflow-hidden" onContextMenuCapture={previewFontControls.handleContextMenuCapture}>
            <RequirementFilePreview
              key={`${previewPath}:${refreshNonce}`}
              projectId={projectId}
              projectPath={projectPath}
              relativePath={previewPath}
              excludedNodeKind={previewExcludedKind}
              revealLine={revealLineRequest}
              previewFont={previewFontControls.previewFont}
              onRevealFolder={(relativePath) => {
                void window.electronAPI.revealProjectFileInFileManager(projectPath, relativePath)
              }}
              onOpenInCodePage={(relativePath) => {
                void window.electronAPI.openProjectFilePath(projectPath, relativePath)
              }}
              onOpenFile={(relativePath) => openPreview(relativePath)}
              t={t}
            />
          </div>
        </div>
      ) : null}

      {previewPath ? (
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
            />
          </div>
        </ToolbarPopover>
      ) : null}

      <ProjectTreeActionOverlays projectPath={projectPath} actions={actions} onRevealDirectory={(relativePath) => void revealDirectoryInTree(relativePath)} onOpenFileFromSearch={(relativePath) => openPreview(relativePath)} />

      {previewFontControls.menu ? (
        <AgentPreviewFontMenu
          x={previewFontControls.menu.x}
          y={previewFontControls.menu.y}
          showMarkdown={previewFontControls.menu.showMarkdown}
          scrollRoot={previewFontControls.menu.scrollRoot}
          markdownSize={previewFontControls.steps.markdownSize}
          sourceSize={previewFontControls.steps.sourceSize}
          onMarkdownStep={previewFontControls.steps.onMarkdownStep}
          onSourceStep={previewFontControls.steps.onSourceStep}
          onClose={previewFontControls.closeMenu}
        />
      ) : null}
    </section>
  )
})
