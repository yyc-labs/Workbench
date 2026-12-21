import { Search } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { ProjectFileNode } from '../../../shared/types'
import { CodeFileTree } from './CodeFileTree'
import { buildManagedTree, filterManagedTree } from './code.managedTree'
import { findDirectoryNode, replaceDirectoryNodes } from './code.tree'
import { DebouncedSearchInput } from './DebouncedSearchInput'

export type ManagedTreePaneProps = {
  /** 完整项目树快照（未受工作集裁剪）。 */
  nodes: readonly ProjectFileNode[]
  /** 已知文件路径补集（来自 tree.knownFilePaths）。 */
  extraPaths?: readonly string[] | ReadonlySet<string>
  /** 项目根路径：展开未加载目录时用它走 IPC 懒加载子节点。 */
  projectPath: string
  title: string
  searchPlaceholder: string
  hint: string
}

const noop = () => {}

/**
 * 管理弹窗左侧：复用 CodeFileTree 渲染完整树快照，行可拖拽到右侧列表项。
 *
 * 传入的 nodes 是懒加载快照——目录只有 hasChildren/isLoaded 标记、children 为空，
 * 子内容要展开时才通过 IPC 拉取。因此这里维护弹窗内部的展开态与节点副本：
 * 展开未加载目录时补拉子节点，行为与主文件树一致，但不写回主树、不落持久化。
 */
export function ManagedTreePane({ nodes, extraPaths, projectPath, title, searchPlaceholder, hint }: ManagedTreePaneProps) {
  const [query, setQuery] = useState('')
  // 弹窗每次打开都是新挂载：本地树从 props 快照初始化，展开/加载只改这份副本。
  const [treeNodes, setTreeNodes] = useState<ProjectFileNode[]>(() => buildManagedTree(nodes, extraPaths))
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(() => new Set())
  const treeNodesRef = useRef(treeNodes)
  treeNodesRef.current = treeNodes
  const loadingDirectoriesRef = useRef<Set<string>>(new Set())
  const visible = useMemo(() => filterManagedTree(treeNodes, query), [treeNodes, query])

  const handleToggleDirectory = useCallback(
    (relativePath: string) => {
      setExpandedDirectories((prev) => {
        const next = new Set(prev)
        if (next.has(relativePath)) next.delete(relativePath)
        else next.add(relativePath)
        return next
      })
      // 折叠、已加载、在途目录都只切换展开态；未加载目录展开时补拉子节点。
      const target = findDirectoryNode(treeNodesRef.current, relativePath)
      if (!target || target.isLoaded || loadingDirectoriesRef.current.has(relativePath)) return
      loadingDirectoriesRef.current.add(relativePath)
      void window.electronAPI
        .listProjectDirectoryFiles(projectPath, relativePath)
        .then((result) => {
          setTreeNodes((prev) => replaceDirectoryNodes(prev, result.directoryRelativePath ?? relativePath, result.nodes))
        })
        .catch(() => {
          // 与主文件树一致：加载失败静默，再次展开可重试。
        })
        .finally(() => {
          loadingDirectoriesRef.current.delete(relativePath)
        })
    },
    [projectPath],
  )

  return (
    <div className="flex min-h-0 min-w-0 flex-col rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/40">
      <div className="shrink-0 border-b border-[color:var(--color-border)] px-2.5 py-2">
        <p className="mb-1.5 text-[11px] font-semibold text-[color:var(--color-foreground)]">{title}</p>
        <div className="flex items-center gap-2">
          <DebouncedSearchInput placeholder={searchPlaceholder} inputClassName="code-search-input" debounceMs={160} leadingIcon={<Search className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />} onQueryChange={setQuery} />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <CodeFileTree
          nodes={visible}
          activeRelativePath={null}
          expandedDirectories={expandedDirectories}
          onToggleDirectory={handleToggleDirectory}
          draggableNodes
          onSelectFile={noop}
          onOpenNodeFolder={noop}
          onOpenNodeTerminal={noop}
          onCopyNodeName={noop}
          onCopyNodeRelativePath={noop}
          onCopyNodeAbsolutePath={noop}
          onCopyNodeRelativePathWithoutSlashes={noop}
        />
      </div>
      <p className="shrink-0 border-t border-[color:var(--color-border)] px-2.5 py-1.5 text-[10px] text-[color:var(--color-muted-foreground)]">{hint}</p>
    </div>
  )
}
