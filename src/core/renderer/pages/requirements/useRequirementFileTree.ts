import { useCallback, useEffect, useRef, useState } from 'react'
import { useProjectTreeExplorer } from '../code/useProjectTreeExplorer'

type UseRequirementFileTreeOptions = {
  projectPath: string
}

/**
 * 需求页左栏文件树：树加载本身复用代码页的共享层 useProjectTreeExplorer
 * （目录懒加载去重/TTL、手动刷新重放、主进程 watch 增量刷新、同会话快照恢复），
 * 本页只保留「引用定位」与「外部多选高亮」两件事。
 * 展开状态只在会话内记忆（不传持久化回调），与代码页共用同一份内存快照。
 */
export function useRequirementFileTree({ projectPath }: UseRequirementFileTreeOptions) {
  const explorer = useProjectTreeExplorer({ projectPath })
  const { ensureTreePathLoaded, expandedDirectories, loadTree, toggleDirectory, tree } = explorer

  /**
   * 外部（输入框引用胶囊）点选后要把这组路径在树里高亮：只在数组引用变化时写一次树，
   * 之后用户自己的 Ctrl/Shift 多选不受回写影响。
   */
  const [selectedPaths, setSelectedPaths] = useState<string[] | null>(null)

  const expandedDirectoriesRef = useRef(expandedDirectories)
  expandedDirectoriesRef.current = expandedDirectories

  // 根加载只读顶层目录（懒加载子目录），不需要代码页那套「大项目先问能不能整树扫描」的决策——
  // 那个决策会跑全量 rg 扫描，从还在扫描的 code 页跳过来时会跟着排队，界面长时间停在占位。
  useEffect(() => {
    if (!projectPath) return
    if (tree.status !== 'idle') return
    if (tree.autoLoadBlocked) return
    void loadTree()
  }, [loadTree, projectPath, tree.autoLoadBlocked, tree.status])

  // 换项目同时清掉外部高亮请求，避免上一项目的路径继续写进新树。
  // biome-ignore lint/correctness/useExhaustiveDependencies: projectPath 是触发条件而不是读取值
  useEffect(() => {
    setSelectedPaths(null)
  }, [projectPath])

  /** 定位一条引用路径：祖先链按需加载并展开，目录顺带展开自己；滚动由调用方递增 locate token 触发。 */
  const revealRelativePath = useCallback(
    async (relativePath: string, kind: 'file' | 'directory') => {
      const normalized = relativePath.trim().replace(/\\/g, '/')
      if (!normalized) return
      await ensureTreePathLoaded(normalized)
      if (kind === 'directory' && !expandedDirectoriesRef.current.has(normalized)) void toggleDirectory(normalized)
    },
    [ensureTreePathLoaded, toggleDirectory],
  )

  /** 手动刷新：走共享层的重置式重放（保留已展开分支，带并发闸），不是整树重建。 */
  const refreshTree = useCallback(() => {
    void loadTree({ reason: 'manual-refresh' })
  }, [loadTree])

  return {
    error: tree.error,
    expandedDirectories,
    isRefreshing: tree.status === 'loading' || tree.isRefreshingRoot,
    nodes: tree.nodes,
    refreshTree,
    revealRelativePath,
    selectedPaths,
    setSelectedPaths,
    status: tree.status,
    toggleDirectory,
  }
}
