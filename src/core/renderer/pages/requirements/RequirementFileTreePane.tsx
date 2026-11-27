import { FolderOpen, FolderSearch, RefreshCw, X } from 'lucide-react'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { joinProjectPath } from '../../lib/projectPaths'
import { CodeFileTree } from '../code/CodeFileTree'
import { copyTextToClipboard } from '../code/code.clipboard'
import { normalizeRelativePathForCopy, removeRelativePathSlashes, resolveTreeNodeFolderPath } from '../code/code.pathActions'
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
 * 左栏：直接复用代码页文件树（含 Ctrl/Shift 多选与右键菜单），
 * 但只接本页用得到的能力——不提供「在文件夹中搜索」，因此该项不渲染。
 * 树常驻挂载，loading/error/empty 走覆盖层：换进换出会丢展开与滚动位置，也会反复拆装虚拟列表。
 */
export function RequirementFileTreePane({ projectId, projectPath, tree, locateRequest, activeRelativePath, onOpenFile, onCollapse }: RequirementFileTreePaneProps) {
  const { t } = useI18n()

  const handleCopy = async (text: string) => {
    const ok = await copyTextToClipboard(text)
    if (ok) toast.success(t('codeFileTree.copiedToClipboard'))
    else toast.error(t('codeFileTree.copyFailed'))
  }

  // 已有内容时不打扰：只有「树是空的」才铺状态层，后台刷新保持原样继续可见。
  const hasTreeContent = tree.nodes.length > 0
  const showBlocked = tree.treeAutoLoadBlocked
  const showLoading = !showBlocked && !hasTreeContent && (tree.status === 'loading' || tree.status === 'idle')
  const showError = !showBlocked && !hasTreeContent && tree.status === 'error'
  const showEmpty = !showBlocked && !hasTreeContent && tree.status === 'ready'
  const showOverlay = showBlocked || showLoading || showError || showEmpty

  return (
    <section className="surface-card flex h-full min-h-0 flex-col overflow-hidden rounded-[20px]">
      <header className="flex shrink-0 items-center gap-1 border-b border-[color:var(--color-border)]/60 px-3 py-2.5">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.tree.title')}</span>
        <button
          type="button"
          onClick={() => void tree.refreshTree()}
          disabled={tree.isRefreshing}
          title={t('requirement.tree.refresh')}
          aria-label={t('requirement.tree.refresh')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-45"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${tree.isRefreshing ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={onCollapse}
          title={t('requirement.tree.collapse')}
          aria-label={t('requirement.tree.collapse')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </header>

      {/* CodeFileTree 的容器靠 .code-tree-virtual-wrap 的 flex:1 撑高，父层必须是 flex-col。 */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <CodeFileTree
          nodes={tree.nodes}
          projectPath={projectPath}
          selectionScopeKey={`requirements:${projectId}`}
          expandedDirectories={tree.expandedDirectories}
          onToggleDirectory={tree.toggleDirectory}
          activeRelativePath={activeRelativePath ?? ''}
          draggableNodes
          locateFolderRequest={locateRequest}
          selectedRelativePaths={tree.selectedPaths}
          onSelectFile={(relativePath) => onOpenFile(relativePath)}
          onOpenNodeFolder={(relativePath, nodeKind) => {
            void window.electronAPI.openFolder(resolveTreeNodeFolderPath(projectPath, relativePath, nodeKind), nodeKind === 'file' ? joinProjectPath(projectPath, relativePath) : undefined)
          }}
          onOpenNodeTerminal={(relativePath, nodeKind) => {
            void window.electronAPI.openPathTerminal(resolveTreeNodeFolderPath(projectPath, relativePath, nodeKind))
          }}
          onCopyNodeName={(name) => void handleCopy(name)}
          onCopyNodeRelativePath={(relativePath) => void handleCopy(normalizeRelativePathForCopy(relativePath))}
          onCopyNodeRelativePathWithoutSlashes={(relativePath) => void handleCopy(removeRelativePathSlashes(relativePath))}
        />

        {showOverlay ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[color:var(--color-background-sunken)]/54 px-4 text-center backdrop-blur-[5px]">
            {showBlocked ? (
              <>
                <FolderSearch className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
                <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.tree.largeProjectHint')}</p>
                <p className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('requirement.tree.largeProjectCount', { count: tree.treeAutoLoadFileCountSample || tree.treeAutoLoadLimit })}</p>
                <button type="button" onClick={() => void tree.refreshTree()} className="mt-1 inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
                  <RefreshCw className="h-3 w-3" />
                  {t('requirement.tree.largeProjectAction')}
                </button>
              </>
            ) : showLoading ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin text-[color:var(--color-muted-foreground)]" />
                <p className="text-xs text-[color:var(--color-muted-foreground)]">{t('requirement.tree.loading')}</p>
              </>
            ) : showError ? (
              <>
                <p className="text-xs leading-relaxed text-[color:var(--color-destructive)]">{tree.error ?? t('requirement.tree.error')}</p>
                <button type="button" onClick={() => void tree.refreshTree()} className="mt-1 inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
                  <RefreshCw className="h-3 w-3" />
                  {t('requirement.tree.retry')}
                </button>
              </>
            ) : (
              <>
                <FolderOpen className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
                <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.tree.empty')}</p>
              </>
            )}
          </div>
        ) : null}
      </div>
    </section>
  )
}
