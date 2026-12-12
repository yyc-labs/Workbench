import { FolderOpen, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { CodeFileTree } from '../code/CodeFileTree'
import { CodeFileTreeSkeleton } from '../code/CodeFileTreeSkeleton'
import { parentDirectory } from '../code/code.helpers'
import { ProjectTreeActionOverlays } from '../code/ProjectTreeActionOverlays'
import { useCodeTreePathActions } from '../code/useCodeTreePathActions'
import type { useRequirementFileTree } from './useRequirementFileTree'

type RequirementFileTreeState = ReturnType<typeof useRequirementFileTree>

type RequirementFileTreePaneProps = {
  projectId: string
  projectPath: string
  tree: RequirementFileTreeState
  /** 递增 token 触发「滚动到这条路径并闪烁高亮」（复用 CodeFileTree 的定位链路）。 */
  locateRequest: { relativePath: string; token: number } | null
  /** 中间查看区正在看的文件：树里同名行需要高亮。 */
  activeRelativePath: string | null
  onOpenFile: (relativePath: string) => void
  onCollapse: () => void
}

/**
 * 左栏：与代码页完全同款文件树——CodeFileTree + useCodeTreePathActions 完整右键动作层
 * （复制/zip/终端/脚本/按名搜索/搜索文件夹/定位/批量复制）。
 * 「在文件夹中搜索」依赖代码页搜索视图，本页没有则该项不渲染（与既有口径一致）。
 * 树常驻挂载，loading/error/empty 走覆盖层：换进换出会丢展开与滚动位置，也会反复拆装虚拟列表。
 */
export function RequirementFileTreePane({ projectId, projectPath, tree, locateRequest, activeRelativePath, onOpenFile, onCollapse }: RequirementFileTreePaneProps) {
  const { t } = useI18n()
  const selectionScopeKey = `requirements:${projectId}`

  const actions = useCodeTreePathActions({
    isNarrowViewport: false,
    openContentSearchMatch: (relativePath) => onOpenFile(relativePath),
    openFile: (relativePath) => onOpenFile(relativePath),
    openExcludedEntry: (relativePath) => onOpenFile(relativePath),
    openFileWithTreeLocate: (relativePath) => onOpenFile(relativePath),
    projectId,
    projectPath,
    selectionScopeKey,
    setActiveContentSearchLocation: () => undefined,
    setIsExplorerOpen: () => undefined,
  })

  // 外部引用定位与右键「定位所在文件夹」共用一条单调序列：两路 token 各自计数会相撞，
  // CodeFileTree 按 token 等值去重会丢请求，这里统一换成 pane 内自增。
  const [treeLocateRequest, setTreeLocateRequest] = useState<{ relativePath: string; token: number } | null>(null)
  const locateSeqRef = useRef(0)
  useEffect(() => {
    if (!locateRequest) return
    locateSeqRef.current += 1
    setTreeLocateRequest({ relativePath: locateRequest.relativePath, token: locateSeqRef.current })
  }, [locateRequest])
  const requestLocateFolder = useCallback((relativePath: string) => {
    locateSeqRef.current += 1
    setTreeLocateRequest({ relativePath, token: locateSeqRef.current })
  }, [])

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

  // 已有内容时不打扰：只有「树是空的」才铺状态层，后台刷新保持原样继续可见。
  const hasTreeContent = tree.nodes.length > 0
  const showLoading = !hasTreeContent && (tree.status === 'loading' || tree.status === 'idle')
  const showError = !hasTreeContent && tree.status === 'error'
  const showEmpty = !hasTreeContent && tree.status === 'ready'

  return (
    <section className="project-flush-side surface-card flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[20px]">
      <header className="flex shrink-0 items-center gap-1 border-b border-[color:var(--color-border)]/60 px-3 py-2.5">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.tree.title')}</span>
        <Tooltip content={t('requirement.tree.refresh')} delayMs={80}>
          <button
            type="button"
            onClick={() => void tree.refreshTree()}
            disabled={tree.isRefreshing}
            aria-label={t('requirement.tree.refresh')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-45"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${tree.isRefreshing ? 'animate-spin' : ''}`} />
          </button>
        </Tooltip>
        <Tooltip content={t('requirement.tree.collapse')} delayMs={80}>
          <button type="button" onClick={onCollapse} aria-label={t('requirement.tree.collapse')} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
            <X className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </header>

      {/* CodeFileTree 的容器靠 .code-tree-virtual-wrap 的 flex:1 撑高，父层必须是 flex-col。 */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <CodeFileTree
          nodes={tree.nodes}
          projectPath={projectPath}
          selectionScopeKey={selectionScopeKey}
          suppressEmptyState
          expandedDirectories={tree.expandedDirectories}
          onToggleDirectory={tree.toggleDirectory}
          activeRelativePath={activeRelativePath}
          draggableNodes
          locateFolderRequest={treeLocateRequest}
          onLocateNodeFolder={(relativePath) => {
            void locateNodeFolderInTree(relativePath)
          }}
          onSearchFoldersInFolder={actions.handleSearchFoldersInFolder}
          onSelectFile={(relativePath) => onOpenFile(relativePath)}
          onSelectExcluded={actions.handleSelectExcluded}
          onOpenNodeFolder={actions.handleOpenTreeNodeFolder}
          onOpenNodeTerminal={actions.handleOpenTreeNodeTerminal}
          onOpenNodeTerminalEmbedded={actions.handleOpenTreeNodeEmbeddedTerminal}
          onCopyNodeName={actions.handleCopyTreeNodeName}
          onCopyNodeRelativePath={actions.handleCopyTreeNodeRelativePath}
          onCopyNodeAbsolutePath={actions.handleCopyTreeNodeAbsolutePath}
          onCopyNodeRelativePathWithoutSlashes={actions.handleCopyTreeNodeRelativePathWithoutSlashes}
          onCopyNodeToClipboard={(relativePath) => {
            void actions.handleCopyTreeNodeToClipboard(relativePath)
          }}
          onZipNodeFolder={(relativePath, nodeName, zipName) => {
            void actions.handleZipTreeNode(relativePath, nodeName, zipName)
          }}
          onCopyNodeZipToClipboard={(relativePath, nodeName) => {
            void actions.handleCopyTreeNodeZipToClipboard(relativePath, nodeName)
          }}
          onRunNodeScriptInSystemTerminal={actions.handleExecuteScriptInSystemTerminal}
          onRunNodeScriptInEmbeddedTerminal={actions.handleExecuteScriptInEmbeddedTerminal}
          onResolveNodeRunnableScript={actions.resolveTreeNodeRunnableScript}
          onFindNodeFilesByName={actions.handleFindTreeNodeFilesByName}
          onCopySelectedRelativePaths={actions.handleCopySelectedRelativePaths}
          onCopySelectedAbsolutePaths={actions.handleCopySelectedAbsolutePaths}
          onCopySelectedNames={actions.handleCopySelectedNames}
          onCopySelectedFiles={actions.handleCopySelectedFiles}
          onCopySelectedZipToClipboard={actions.handleCopySelectedZipToClipboard}
          selectedRelativePaths={tree.selectedPaths}
        />

        {showLoading ? (
          <div className="absolute inset-0 bg-[color:var(--color-background-sunken)]/54 backdrop-blur-[5px]">
            <CodeFileTreeSkeleton label={t('requirement.tree.loading')} />
          </div>
        ) : showError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[color:var(--color-background-sunken)]/54 px-4 text-center backdrop-blur-[5px]">
            <p className="text-xs leading-relaxed text-[color:var(--color-destructive)]">{tree.error ?? t('requirement.tree.error')}</p>
            <button type="button" onClick={() => void tree.refreshTree()} className="mt-1 inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
              <RefreshCw className="h-3 w-3" />
              {t('requirement.tree.retry')}
            </button>
          </div>
        ) : showEmpty ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[color:var(--color-background-sunken)]/54 px-4 text-center backdrop-blur-[5px]">
            <FolderOpen className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
            <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.tree.empty')}</p>
          </div>
        ) : null}
      </div>

      <ProjectTreeActionOverlays projectPath={projectPath} actions={actions} onRevealDirectory={(relativePath) => void revealDirectoryInTree(relativePath)} onOpenFileFromSearch={(relativePath) => onOpenFile(relativePath)} />
    </section>
  )
}
