import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { normalizeRememberedDirectories } from '../../../shared/rememberedDirectories'
import type { ProjectFileNode, ProjectFileNodeKind, ProjectTreeChangedEvent } from '../../../shared/types'
import { canRestoreChild, collectDescendantPaths, collectRememberedChildrenOf, collectRestorableExpanded, isRestoreParentActive, mergeRememberedInit } from './code.expandedDirectories'
import { collectParentDirectories } from './code.helpers'
import { collectTopLevelDirectories, expandTreePath, findDirectoryNode, mergeKnownFilePaths, replaceDirectoryNodes, sortProjectNodes } from './code.tree'
import { type DirectoryLoadReason, type RootLoadReason, shouldRefreshLoadedDirectory, shouldRefreshRootOnSidebarReveal } from './code.treeRefresh'
import type { FileTreeState } from './code.types'

const RESTORE_LOAD_CONCURRENCY = 8

type LoadTreeOptions = {
  reason?: RootLoadReason
}

type LoadDirectoryOptions = {
  force?: boolean
  reason?: DirectoryLoadReason
  suppressError?: boolean
}

export type UseProjectTreeExplorerOptions = {
  projectPath: string
  /**
   * 暂缓派生加载链（展开目录自愈）：视图不可见时置 true，回到可见再补。
   */
  loadPaused?: boolean
  /** 自动加载上限（配置值）：变化时解除既有 block 并重置为 idle，交上层重新决策。 */
  autoLoadFileLimit?: number
  /**
   * Store 中的 remembered 展开集合，仅作初值来源：快照缺失时回退 store（D30 三态），之后 state 为权威。
   */
  rememberedDirectories?: string[]
  /** remembered 持久化回调。省略 = 只在会话内记忆（如需求页），不落盘。 */
  onPersistRememberedDirectories?: (paths: string[]) => void
  /** 根加载启动通知：供消费方复位与树内容绑定的临时错误态。 */
  onRootLoadStart?: () => void
  /** 手动刷新（重置式重放已展开目录）通知。 */
  onManualRootRefresh?: () => void
  /** 树被清空通知（根加载失败且无既有内容 / 自动加载被上限拦截）。 */
  onTreeEmptied?: () => void
}

export type ProjectTreeExplorer = ReturnType<typeof useProjectTreeExplorer>

function expandParentDirectories(previous: Set<string>, relativePath: string): Set<string> {
  const next = new Set(previous)
  let changed = false
  for (const parent of collectParentDirectories(relativePath)) {
    if (next.has(parent)) continue
    next.add(parent)
    changed = true
  }
  return changed ? next : previous
}

function directoryRefreshDepth(relativePath: string): number {
  return relativePath.split('/').filter(Boolean).length
}

function sortDirectoryPathsForRefresh(paths: Iterable<string>): string[] {
  return Array.from(new Set(paths))
    .map((item) => item.trim())
    .filter(Boolean)
    .sort((left, right) => directoryRefreshDepth(left) - directoryRefreshDepth(right) || left.localeCompare(right))
}

type TreeSnapshot = {
  nodes: ProjectFileNode[]
  /** 只存 remembered（D25）：存 active 会用陈旧 active 覆盖 Store 完整 remembered */
  rememberedDirectories: Set<string>
  lastRootLoadedAtMs: number | null
  savedAtMs: number
}

// 同会话内的树快照（仅内存，不落盘）：路由往返会整棵重挂载工作区，树状态全部归零；
// 快照让返回时即时呈现上次的树，而不是重新走 rg 决策空窗。
// 新鲜度由挂载时陈旧检查 + refreshRootIfStale（sidebar reveal 15s TTL）、文件树 watch 增量刷新与手动刷新兜底。
const TREE_SNAPSHOT_TTL_MS = 5 * 60_000
const TREE_SNAPSHOT_CACHE_LIMIT = 8
const treeSnapshotCacheByProjectPath = new Map<string, TreeSnapshot>()

function readTreeSnapshot(projectPath: string): TreeSnapshot | null {
  const snapshot = treeSnapshotCacheByProjectPath.get(projectPath)
  if (!snapshot) return null
  if (Date.now() - snapshot.savedAtMs > TREE_SNAPSHOT_TTL_MS) {
    treeSnapshotCacheByProjectPath.delete(projectPath)
    return null
  }
  return snapshot
}

function saveTreeSnapshot(projectPath: string, snapshot: TreeSnapshot): void {
  if (treeSnapshotCacheByProjectPath.has(projectPath)) {
    treeSnapshotCacheByProjectPath.delete(projectPath)
  }
  treeSnapshotCacheByProjectPath.set(projectPath, snapshot)
  while (treeSnapshotCacheByProjectPath.size > TREE_SNAPSHOT_CACHE_LIMIT) {
    const oldestKey = treeSnapshotCacheByProjectPath.keys().next().value
    if (oldestKey === undefined) break
    treeSnapshotCacheByProjectPath.delete(oldestKey)
  }
}

function createInitialTreeState(projectPath: string): FileTreeState {
  const snapshot = readTreeSnapshot(projectPath)
  if (snapshot && snapshot.nodes.length > 0) {
    return {
      status: 'ready',
      nodes: snapshot.nodes,
      error: null,
      knownFilePaths: mergeKnownFilePaths(new Set(), snapshot.nodes),
      loadingDirectories: new Set(),
      isRefreshingRoot: false,
      lastRootLoadedAtMs: snapshot.lastRootLoadedAtMs,
      lastRootRefreshStartedAtMs: null,
      autoLoadBlocked: false,
      autoLoadFileCountSample: 0,
      autoLoadLimit: 0,
    }
  }
  return {
    status: 'idle',
    nodes: [],
    error: null,
    knownFilePaths: new Set(),
    loadingDirectories: new Set(),
    isRefreshingRoot: false,
    lastRootLoadedAtMs: null,
    lastRootRefreshStartedAtMs: null,
    autoLoadBlocked: false,
    autoLoadFileCountSample: 0,
    autoLoadLimit: 0,
  }
}

/**
 * 项目文件树的底层加载层（code 页与需求页同源）：树状态、目录懒加载（in-flight 去重 + TTL）、
 * 展开/折叠与 remembered 记忆、恢复链并发闸、手动刷新重放、主进程 watch 增量刷新、会话内快照。
 * 不含页面专属能力（文件搜索、内容搜索、自动加载上限决策、会话持久化）——那些留在各页面上层。
 */
export function useProjectTreeExplorer({ projectPath, loadPaused = false, autoLoadFileLimit, rememberedDirectories: rememberedDirectoriesProp, onPersistRememberedDirectories, onRootLoadStart, onManualRootRefresh, onTreeEmptied }: UseProjectTreeExplorerOptions) {
  const [tree, setTree] = useState<FileTreeState>(() => createInitialTreeState(projectPath))
  // remembered 初始化三态（D30）：快照字段缺失才回退 store；明确为空则空即权威；非法条目逐条剔除。
  const initialRememberedDirectories = mergeRememberedInit(readTreeSnapshot(projectPath)?.rememberedDirectories, rememberedDirectoriesProp)
  const [rememberedDirectories, setRememberedDirectories] = useState<Set<string>>(() => new Set(initialRememberedDirectories ?? []))
  // active 初值 = collectRestorableExpanded(remembered)（D20/D25 + 顶层断裂兜底）：
  // 快照不存 active，remount 时重新派生。
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(() => new Set(collectRestorableExpanded(new Set(initialRememberedDirectories ?? []))))
  const [expandedDirectoryRefreshRequest, setExpandedDirectoryRefreshRequest] = useState(0)

  const treeLoadRequestSeqRef = useRef(0)
  const treeStateRef = useRef<FileTreeState>(tree)
  const treeNodesRef = useRef<ProjectFileNode[]>([])
  const expandedDirectoriesRef = useRef<Set<string>>(new Set())
  const rememberedDirectoriesRef = useRef<Set<string>>(new Set(initialRememberedDirectories ?? []))
  const pendingExpandedDirectoryRefreshRef = useRef<string[]>([])
  const directoryLoadGenerationRef = useRef(0)
  const directoryLoadPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map())
  const directoryLoadedAtMsRef = useRef<Map<string, number>>(new Map())
  const restoreLoadSlotsRef = useRef<{ active: number; waiters: Array<() => void> }>({ active: 0, waiters: [] })
  // 展开目录自愈的尝试记录（path → 尝试时代次）：见下方自愈 effect，每代次每目录只试一次。
  const reconciledExpandedDirsRef = useRef<Map<string, number>>(new Map())

  treeStateRef.current = tree

  useEffect(() => {
    treeNodesRef.current = tree.nodes
  }, [tree.nodes])

  useEffect(() => {
    expandedDirectoriesRef.current = expandedDirectories
  }, [expandedDirectories])

  useEffect(() => {
    rememberedDirectoriesRef.current = rememberedDirectories
  }, [rememberedDirectories])

  // 通知回调经 latest-ref 间接调用：消费方多以内联箭头传入，直接进 deps 会让下游链路每轮换身份。
  const onRootLoadStartRef = useRef(onRootLoadStart)
  onRootLoadStartRef.current = onRootLoadStart
  const onManualRootRefreshRef = useRef(onManualRootRefresh)
  onManualRootRefreshRef.current = onManualRootRefresh
  const onTreeEmptiedRef = useRef(onTreeEmptied)
  onTreeEmptiedRef.current = onTreeEmptied

  // active 统一提交入口：setState 与 ref 同步，保证恢复链在同一异步任务内读到最新 active（D26/D31）。
  const commitExpandedDirectories = useCallback((next: Set<string>) => {
    expandedDirectoriesRef.current = next
    setExpandedDirectories(next)
  }, [])

  // remembered 持久化提交：归一化后经回调交消费方（code 页走 store action → 主进程协调器统一防抖落盘）。
  // 回调经 latest-ref 间接调用：若直接进 deps 会让 persistRememberedDirectories →
  // persistRevealDirectories → ensureTreePathLoaded 每轮渲染换新身份，locate effect 随之每轮重跑——
  // 折叠包含激活文件的文件夹时，ensureTreePathLoaded 会把刚折叠的祖先重新展开并再次持久化，
  // 与折叠互相触发形成死循环（2026-10-23 折叠卡死回归的根因）。
  const onPersistRememberedDirectoriesRef = useRef(onPersistRememberedDirectories)
  onPersistRememberedDirectoriesRef.current = onPersistRememberedDirectories
  const persistRememberedDirectories = useCallback((next: Set<string>) => {
    onPersistRememberedDirectoriesRef.current?.(normalizeRememberedDirectories(Array.from(next)) ?? [])
  }, [])

  // reveal 转正提交：文件 reveal（打开/定位文件带出的祖先展开）与手动展开同等持久化，
  // 直接写入 remembered 并提交落盘，不再维护运行时临时展开集合。
  const persistRevealDirectories = useCallback(
    (paths: string[]) => {
      const fresh = paths.filter((path) => !rememberedDirectoriesRef.current.has(path))
      if (fresh.length <= 0) return
      const nextRemembered = new Set(rememberedDirectoriesRef.current)
      for (const path of fresh) nextRemembered.add(path)
      rememberedDirectoriesRef.current = nextRemembered
      setRememberedDirectories(nextRemembered)
      persistRememberedDirectories(nextRemembered)
    },
    [persistRememberedDirectories],
  )

  const loadDirectory = useCallback(
    async (directoryRelativePath: string | null, options: LoadDirectoryOptions = {}): Promise<boolean> => {
      const loadingKey = directoryRelativePath ?? ''
      const reason = options.reason ?? 'initial-open'
      if (directoryRelativePath) {
        const targetNode = findDirectoryNode(treeNodesRef.current, directoryRelativePath)
        const shouldRefresh = shouldRefreshLoadedDirectory({
          force: options.force,
          isLoaded: Boolean(targetNode?.isLoaded),
          lastLoadedAtMs: directoryLoadedAtMsRef.current.get(loadingKey) ?? null,
          reason,
        })
        if (!shouldRefresh) return true
      }

      const existingLoad = directoryLoadPromisesRef.current.get(loadingKey)
      if (existingLoad) return existingLoad

      const loadGeneration = directoryLoadGenerationRef.current
      const loadPromise = (async () => {
        setTree((prev) => {
          if (directoryRelativePath) {
            const targetNode = findDirectoryNode(prev.nodes, directoryRelativePath)
            const shouldRefresh = shouldRefreshLoadedDirectory({
              force: options.force,
              isLoaded: Boolean(targetNode?.isLoaded),
              lastLoadedAtMs: directoryLoadedAtMsRef.current.get(loadingKey) ?? null,
              reason,
            })
            if (!shouldRefresh) return prev
          }
          if (prev.loadingDirectories.has(loadingKey)) return prev
          const nextLoadingDirectories = new Set(prev.loadingDirectories)
          nextLoadingDirectories.add(loadingKey)
          return {
            ...prev,
            loadingDirectories: nextLoadingDirectories,
          }
        })

        try {
          const result = await window.electronAPI.listProjectDirectoryFiles(projectPath, directoryRelativePath)
          const sortedNodes = sortProjectNodes(result.nodes)
          if (directoryLoadGenerationRef.current !== loadGeneration) return false
          directoryLoadedAtMsRef.current.set(loadingKey, Date.now())
          setTree((prev) => {
            const nextLoadingDirectories = new Set(prev.loadingDirectories)
            nextLoadingDirectories.delete(loadingKey)
            const nodes = replaceDirectoryNodes(prev.nodes, result.directoryRelativePath, sortedNodes)
            return {
              ...prev,
              status: 'ready',
              nodes,
              error: null,
              knownFilePaths: mergeKnownFilePaths(prev.knownFilePaths, nodes),
              loadingDirectories: nextLoadingDirectories,
              autoLoadBlocked: false,
            }
          })
          return true
        } catch (error) {
          if (directoryLoadGenerationRef.current !== loadGeneration) return false
          setTree((prev) => {
            const nextLoadingDirectories = new Set(prev.loadingDirectories)
            nextLoadingDirectories.delete(loadingKey)
            if (options.suppressError) {
              return {
                ...prev,
                loadingDirectories: nextLoadingDirectories,
              }
            }
            return {
              ...prev,
              status: prev.nodes.length > 0 ? 'ready' : 'error',
              error: error instanceof Error ? error.message : String(error),
              loadingDirectories: nextLoadingDirectories,
            }
          })
          return false
        }
      })()

      directoryLoadPromisesRef.current.set(loadingKey, loadPromise)
      try {
        return await loadPromise
      } finally {
        if (directoryLoadPromisesRef.current.get(loadingKey) === loadPromise) {
          directoryLoadPromisesRef.current.delete(loadingKey)
        }
      }
    },
    [projectPath],
  )

  // 恢复链并发闸：达到上限时排队；释放时槽位直接移交队首等待者（active 不变），
  // 避免唤醒与新到者在微任务间隙双重占用。
  const withRestoreLoadSlot = useCallback(async <T>(task: () => Promise<T>): Promise<T> => {
    const pool = restoreLoadSlotsRef.current
    if (pool.active >= RESTORE_LOAD_CONCURRENCY) {
      await new Promise<void>((resolve) => pool.waiters.push(resolve))
    } else {
      pool.active += 1
    }
    try {
      return await task()
    } finally {
      const next = pool.waiters.shift()
      if (next) next()
      else pool.active -= 1
    }
  }, [])

  /**
   * 逐级恢复（D20/D26/D31）：从 parentPath 的 remembered 直接子出发，
   * 代次匹配 + 父仍 active + 子在 remembered 三者皆真才展开并加载，加载完成再恢复下一级。
   * 同层兄弟并发：先批量提交全部可恢复子的展开，再并行加载（withRestoreLoadSlot 全局限流），
   * 每个子加载成功后各自递归；代次/父 active 在入槽前复查，语义与原逐项判定一致。
   * 代次过期（项目切换/手动刷新 bump）或父被用户折叠 → 停该分支；
   * 目录不存在/被排除 → loadDirectory(suppressError) 静默跳过，不写回清理（D23）。
   */
  const restoreReachableChildren = useCallback(
    async (parentPath: string): Promise<void> => {
      if (!isRestoreParentActive(parentPath, expandedDirectoriesRef.current)) return
      const generation = directoryLoadGenerationRef.current
      // 恢复种子：remembered 直接子 + 顶层断裂兜底补全的祖先（存量数据中这些路径不在
      // remembered 但 active 已展开，不加载就无法继续往下恢复记忆后代）。
      const restorableSet = new Set(collectRestorableExpanded(rememberedDirectoriesRef.current))
      const patchedAncestors = new Set(Array.from(restorableSet).filter((path) => !rememberedDirectoriesRef.current.has(path)))
      const children = Array.from(new Set([...collectRememberedChildrenOf(parentPath, rememberedDirectoriesRef.current), ...collectRememberedChildrenOf(parentPath, patchedAncestors)])).sort((left, right) => left.localeCompare(right))
      const restorableChildren = children.filter((childPath) =>
        canRestoreChild({
          generationMatch: directoryLoadGenerationRef.current === generation,
          parentActive: isRestoreParentActive(parentPath, expandedDirectoriesRef.current),
          childInRemembered: rememberedDirectoriesRef.current.has(childPath) || patchedAncestors.has(childPath),
        }),
      )
      if (restorableChildren.length === 0) return

      const batchedExpanded = new Set(expandedDirectoriesRef.current)
      for (const childPath of restorableChildren) batchedExpanded.add(childPath)
      commitExpandedDirectories(batchedExpanded)

      await Promise.all(
        restorableChildren.map(async (childPath) => {
          const loaded = await withRestoreLoadSlot(() => {
            if (directoryLoadGenerationRef.current !== generation) return Promise.resolve(false)
            if (!isRestoreParentActive(parentPath, expandedDirectoriesRef.current)) return Promise.resolve(false)
            return loadDirectory(childPath, { suppressError: true })
          })
          if (!loaded) return
          await restoreReachableChildren(childPath)
        }),
      )
    },
    [commitExpandedDirectories, loadDirectory, withRestoreLoadSlot],
  )

  /**
   * 用户点击展开/折叠（§7.3 三职责之一）：
   * - expand：remembered.add；active.add + 加载；加载完成 → restoreReachableChildren 带出记忆后代。
   * - collapse：remembered 只删父条目（后代记忆保留）；active 去掉该路径及全部后代；提交持久化。
   * reveal 展开（打开/定位文件带出的祖先）已由 persistRevealDirectories 同等持久化，此处无临时展开态。
   */
  const toggleDirectory = useCallback(
    async (relativePath: string) => {
      const path = relativePath.trim()
      if (!path) return
      const rememberedNow = rememberedDirectoriesRef.current
      if (expandedDirectoriesRef.current.has(path)) {
        if (rememberedNow.has(path)) {
          const nextRemembered = new Set(rememberedNow)
          nextRemembered.delete(path)
          rememberedDirectoriesRef.current = nextRemembered
          setRememberedDirectories(nextRemembered)
          persistRememberedDirectories(nextRemembered)
        }
        const nextActive = new Set(expandedDirectoriesRef.current)
        nextActive.delete(path)
        for (const descendant of collectDescendantPaths(path, expandedDirectoriesRef.current)) {
          nextActive.delete(descendant)
        }
        commitExpandedDirectories(nextActive)
        return
      }

      const nextRemembered = new Set(rememberedNow)
      nextRemembered.add(path)
      // 父级约束可达性兜底：顶层断裂兜底（collectRestorableExpanded）补入 active 的祖先
      // 不在 remembered 中，随本次展开一并转正——否则恢复时 effectivelyExpanded 会因祖先缺失失效。
      for (const ancestor of collectParentDirectories(path)) {
        if (expandedDirectoriesRef.current.has(ancestor)) nextRemembered.add(ancestor)
      }
      rememberedDirectoriesRef.current = nextRemembered
      setRememberedDirectories(nextRemembered)
      persistRememberedDirectories(nextRemembered)
      commitExpandedDirectories(new Set(expandedDirectoriesRef.current).add(path))
      const loaded = await loadDirectory(path)
      if (loaded) {
        await restoreReachableChildren(path)
      }
    },
    [commitExpandedDirectories, loadDirectory, persistRememberedDirectories, restoreReachableChildren],
  )

  const loadTree = useCallback(
    async (_options: LoadTreeOptions = {}) => {
      const reason = _options.reason ?? 'initial-load'
      const isManualRefresh = reason === 'manual-refresh'
      const requestSeq = treeLoadRequestSeqRef.current + 1
      treeLoadRequestSeqRef.current = requestSeq
      const refreshStartedAtMs = Date.now()
      const currentTree = treeStateRef.current
      const hasLoadedRoot = currentTree.status === 'ready' || currentTree.lastRootLoadedAtMs != null
      const shouldResetDirectoryLoads = !hasLoadedRoot || isManualRefresh
      // 手动刷新重放集合从 remembered 有效展开收集（D29 方案 A）；reveal 转正后其祖先也在
      // remembered 中，刷新后同样保留。
      const expandedDirectoriesToRefresh = isManualRefresh ? sortDirectoryPathsForRefresh(collectRestorableExpanded(rememberedDirectoriesRef.current)) : []

      if (shouldResetDirectoryLoads) {
        directoryLoadGenerationRef.current += 1
        directoryLoadPromisesRef.current.clear()
        directoryLoadedAtMsRef.current.clear()
        // 手动刷新同时清自愈尝试记录：本代次里失败过一次的目录，刷新后要允许再试。
        if (isManualRefresh) reconciledExpandedDirsRef.current.clear()
      }

      // 刷新重放信号：根 IPC 失败时也要发——错误分支保留旧节点（isLoaded 仍为 true），
      // 自愈链会把它们当已加载跳过，不重放就会停在「展开但内容陈旧/为空」，只能折叠再展开救回。
      const scheduleExpandedDirectoryRefresh = () => {
        if (!isManualRefresh || expandedDirectoriesToRefresh.length <= 0) return
        pendingExpandedDirectoryRefreshRef.current = expandedDirectoriesToRefresh
        setExpandedDirectoryRefreshRequest((prev) => prev + 1)
      }

      setTree((prev) => {
        if (hasLoadedRoot) {
          return {
            ...prev,
            error: null,
            loadingDirectories: shouldResetDirectoryLoads ? new Set() : new Set(prev.loadingDirectories),
            isRefreshingRoot: true,
            lastRootRefreshStartedAtMs: refreshStartedAtMs,
          }
        }

        return {
          status: 'loading',
          nodes: [],
          error: null,
          knownFilePaths: new Set(),
          loadingDirectories: new Set(),
          isRefreshingRoot: true,
          lastRootLoadedAtMs: null,
          lastRootRefreshStartedAtMs: refreshStartedAtMs,
          autoLoadBlocked: false,
          autoLoadFileCountSample: 0,
          autoLoadLimit: 0,
        }
      })
      if (!hasLoadedRoot) {
        commitExpandedDirectories(new Set())
      }
      if (isManualRefresh) {
        // 方案 A（D29）：刷新 = active 重置为 remembered 有效展开，
        // 由下方 pendingExpandedDirectoryRefreshRef 重放链路并发加载。
        commitExpandedDirectories(new Set(collectRestorableExpanded(rememberedDirectoriesRef.current)))
      }
      onRootLoadStartRef.current?.()

      try {
        const result = await window.electronAPI.listProjectFiles(projectPath, isManualRefresh ? { invalidateCache: true } : undefined)
        const sortedNodes = sortProjectNodes(result.nodes)
        if (treeLoadRequestSeqRef.current !== requestSeq) return
        const loadedAtMs = Date.now()
        setTree((prev) => {
          const mergedNodes = replaceDirectoryNodes(prev.nodes, null, sortedNodes, {
            preserveLoadedDescendants: !isManualRefresh,
          })
          return {
            ...prev,
            status: 'ready',
            nodes: mergedNodes,
            error: null,
            knownFilePaths: mergeKnownFilePaths(new Set(), mergedNodes),
            loadingDirectories: hasLoadedRoot && !shouldResetDirectoryLoads ? new Set(prev.loadingDirectories) : new Set(),
            isRefreshingRoot: false,
            lastRootLoadedAtMs: loadedAtMs,
            lastRootRefreshStartedAtMs: refreshStartedAtMs,
            autoLoadBlocked: false,
          }
        })
        if (isManualRefresh) {
          scheduleExpandedDirectoryRefresh()
          onManualRootRefreshRef.current?.()
        } else {
          // 初始加载（含项目切换后首次加载）完成：从根执行 remembered 恢复（D31 根节点父级恒真）。
          void restoreReachableChildren('')
        }
      } catch (error) {
        if (treeLoadRequestSeqRef.current !== requestSeq) return
        setTree((prev) => {
          if (prev.nodes.length > 0) {
            return {
              ...prev,
              status: 'ready',
              error: error instanceof Error ? error.message : String(error),
              loadingDirectories: hasLoadedRoot && !shouldResetDirectoryLoads ? new Set(prev.loadingDirectories) : new Set(),
              isRefreshingRoot: false,
              lastRootRefreshStartedAtMs: refreshStartedAtMs,
            }
          }

          return {
            status: 'error',
            nodes: [],
            error: error instanceof Error ? error.message : String(error),
            knownFilePaths: new Set(),
            loadingDirectories: new Set(),
            isRefreshingRoot: false,
            lastRootLoadedAtMs: null,
            lastRootRefreshStartedAtMs: refreshStartedAtMs,
            autoLoadBlocked: false,
            autoLoadFileCountSample: 0,
            autoLoadLimit: 0,
          }
        })
        // 根刷新失败也要重放已展开目录（旧节点保留、isLoaded 为真，自愈链会跳过它们）。
        scheduleExpandedDirectoryRefresh()
        if (!hasLoadedRoot) {
          onTreeEmptiedRef.current?.()
        }
      }
    },
    [commitExpandedDirectories, projectPath, restoreReachableChildren],
  )

  useEffect(() => {
    if (expandedDirectoryRefreshRequest <= 0) return
    if (tree.status !== 'ready' || tree.isRefreshingRoot) return

    const directoriesToRefresh = pendingExpandedDirectoryRefreshRef.current
    if (directoriesToRefresh.length <= 0) return

    let cancelled = false
    // 与恢复链同一并发闸：全量并行 force 加载（乱序挂载由 replaceDirectoryNodes 的
    // upsertDirectoryBranch 兜底），全部结束后再清理待重放集合。
    void Promise.all(
      directoriesToRefresh.map(async (directoryRelativePath) => {
        if (cancelled) return
        if (!expandedDirectoriesRef.current.has(directoryRelativePath)) return
        await withRestoreLoadSlot(() => {
          // 排队等待槽位期间状态可能已变：出队后按原逐项判定复查再加载。
          if (cancelled) return Promise.resolve(false)
          if (!expandedDirectoriesRef.current.has(directoryRelativePath)) return Promise.resolve(false)
          return loadDirectory(directoryRelativePath, {
            force: true,
            reason: 'manual-refresh',
            suppressError: true,
          })
        })
      }),
    ).then(() => {
      if (!cancelled && pendingExpandedDirectoryRefreshRef.current === directoriesToRefresh) {
        pendingExpandedDirectoryRefreshRef.current = []
      }
    })

    return () => {
      cancelled = true
    }
  }, [expandedDirectoryRefreshRequest, loadDirectory, tree.isRefreshingRoot, tree.status, withRestoreLoadSlot])

  const refreshRootIfStale = useCallback(() => {
    if (
      !shouldRefreshRootOnSidebarReveal({
        autoLoadBlocked: tree.autoLoadBlocked,
        hasLoadedRoot: tree.status === 'ready' || tree.lastRootLoadedAtMs != null,
        isRefreshingRoot: tree.isRefreshingRoot,
        lastRootLoadedAtMs: tree.lastRootLoadedAtMs,
        lastRootRefreshStartedAtMs: tree.lastRootRefreshStartedAtMs,
      })
    ) {
      return
    }

    void loadTree({ reason: 'sidebar-reveal' })
  }, [loadTree, tree.autoLoadBlocked, tree.isRefreshingRoot, tree.lastRootLoadedAtMs, tree.lastRootRefreshStartedAtMs, tree.nodes.length])

  // 结构变更增量刷新：主进程递归 watch 上报的受影响目录，只重拉「根 + 当前已加载的受影响目录」。
  // - 根重拉（loadDirectory(null)）走 mergeLoadedDirectoryChildren 保留已加载后代，用户展开/滚动不丢；
  //   新出现的顶层目录/文件由此带入。
  // - 深层展开目录的增删改名，靠重拉其在 event.directories 中命中的那个已加载目录补齐；
  //   未展开（未加载）目录不主动拉，留待用户展开时懒加载，避免整树扫描。
  // 全程 force + suppressError：无 loading 闪烁、失败静默，与手动刷新的重置式链路完全隔离。
  // 事件先进 pending 再排空：重新挂载时主进程会立即补交宽限期攒下的变更，
  // 此时初始加载/根刷新可能尚未完成，丢弃会重新引入空窗。
  const treeWatchPendingRef = useRef<{ rootChanged: boolean; directories: Set<string> } | null>(null)

  const drainTreeWatchPending = useCallback(async () => {
    const current = treeStateRef.current
    if (current.autoLoadBlocked) {
      treeWatchPendingRef.current = null
      return
    }
    const hasLoadedRoot = current.status === 'ready' || current.lastRootLoadedAtMs != null
    // 初始加载未完成或根刷新进行中：保留 pending，待状态落定后的排空重试再处理。
    if (!hasLoadedRoot || current.isRefreshingRoot) return
    const pending = treeWatchPendingRef.current
    if (!pending) return
    treeWatchPendingRef.current = null

    const targets = new Set<string>()
    if (pending.rootChanged) targets.add('')
    for (const directoryRelativePath of pending.directories) {
      // 只重拉当前已加载（用户展开过）的目录；其余目录展开时会走懒加载拿到最新内容。
      const node = findDirectoryNode(treeNodesRef.current, directoryRelativePath)
      if (node?.isLoaded) targets.add(directoryRelativePath)
    }
    await Promise.all(Array.from(targets).map((directoryRelativePath) => loadDirectory(directoryRelativePath || null, { force: true, reason: 'directory-refresh', suppressError: true })))
  }, [loadDirectory])

  const queueTreeWatchChange = useCallback(
    (event: ProjectTreeChangedEvent) => {
      const pending = treeWatchPendingRef.current ?? { rootChanged: false, directories: new Set<string>() }
      pending.rootChanged ||= event.rootChanged
      for (const directoryRelativePath of event.directories) pending.directories.add(directoryRelativePath)
      treeWatchPendingRef.current = pending
      void drainTreeWatchPending()
    },
    [drainTreeWatchPending],
  )

  // 打开当前项目期间挂载递归监听：同项目路由往返由主进程宽限期保活并在重挂时补交变更；
  // 切到别的项目则旧句柄即刻释放（全局至多一个 watcher），旧项目空窗由其挂载陈旧检查兜底。
  useEffect(() => {
    if (!projectPath) return
    treeWatchPendingRef.current = null
    // 先订阅再 watch：watch() 可能同步触发补交事件。
    const unsubscribe = window.electronAPI.onProjectTreeChanged((event) => {
      if (event.projectPath !== projectPath) return
      queueTreeWatchChange(event)
    })
    void window.electronAPI.watchProjectTree(projectPath)
    return () => {
      unsubscribe()
      void window.electronAPI.unwatchProjectTree(projectPath)
    }
  }, [projectPath, queueTreeWatchChange])

  // 加载/刷新链路状态落定后补排一次，消费排队期间攒下的变更。
  useEffect(() => {
    if (!treeWatchPendingRef.current) return
    void drainTreeWatchPending()
  }, [drainTreeWatchPending, tree.isRefreshingRoot, tree.status])

  // 路由往返（如需求页新增需求文件）期间若 watcher 失听，回来时树又从内存快照直接就绪，
  // 不触发任何加载链。故每项目首次挂载即静默增量刷一次，不做 TTL 判断——成本为根+已展开目录
  // 各一次 readdir（恢复链并发闸 8），毫秒级且保留展开/滚动；主要兜住跨项目切换（全局仅保留
  // 当前项目 watcher）与 watch 降级（如 WSL）的失听空窗。
  const mountStaleCheckedProjectRef = useRef<string | null>(null)
  useEffect(() => {
    if (mountStaleCheckedProjectRef.current === projectPath) return
    mountStaleCheckedProjectRef.current = projectPath
    if (treeStateRef.current.status !== 'ready') return
    void loadTree({ reason: 'tree-watch' })
  }, [loadTree, projectPath])

  const blockTreeAutoLoad = useCallback(
    (fileCountSample: number, limit: number) => {
      directoryLoadGenerationRef.current += 1
      directoryLoadPromisesRef.current.clear()
      setTree({
        status: 'idle',
        nodes: [],
        error: null,
        knownFilePaths: new Set(),
        loadingDirectories: new Set(),
        isRefreshingRoot: false,
        lastRootLoadedAtMs: null,
        lastRootRefreshStartedAtMs: null,
        autoLoadBlocked: true,
        autoLoadFileCountSample: fileCountSample,
        autoLoadLimit: limit,
      })
      commitExpandedDirectories(new Set())
      onTreeEmptiedRef.current?.()
      directoryLoadedAtMsRef.current.clear()
    },
    [commitExpandedDirectories],
  )

  const ensureTreePathLoaded = useCallback(
    async (relativePath: string) => {
      await expandTreePath(relativePath, collectParentDirectories(relativePath), {
        loadDirectory: (directoryRelativePath) => loadDirectory(directoryRelativePath, { reason: 'locate-path' }),
        setExpandedDirectories,
        // reveal 转正：成功展开的祖先目录写入 remembered 并持久化（expandTreePath 仅在
        // loadDirectory 成功后回调，加载失败的路径不会进入记忆）。
        onRevealDirectory: (directoryRelativePath) => {
          // 同步并入 ref：expandTreePath 用 raw setState 写展开集合，ref 的 effect 同步
          // 赶不上同一微任务内紧随其后的 toggleDirectory/commit——懒加载折叠目录时 commit
          // 会基于缺祖先的旧集合并把祖先覆盖掉，arborist diff 随即 close 祖先，定位滚动
          // 找不到目标行（搜索文件夹结果点击只展开不跳转的根因）。
          if (!expandedDirectoriesRef.current.has(directoryRelativePath)) {
            expandedDirectoriesRef.current = new Set(expandedDirectoriesRef.current).add(directoryRelativePath)
          }
          persistRevealDirectories([directoryRelativePath])
        },
      })
    },
    [loadDirectory, persistRevealDirectories],
  )

  const markFilePathKnown = useCallback(
    (relativePath: string) => {
      const normalizedPath = relativePath.trim()
      if (!normalizedPath) return

      const nextActive = expandParentDirectories(expandedDirectoriesRef.current, normalizedPath)
      if (nextActive !== expandedDirectoriesRef.current) {
        // reveal 转正：打开文件带出的祖先展开与手动展开同等持久化。
        persistRevealDirectories(collectParentDirectories(normalizedPath))
        commitExpandedDirectories(nextActive)
      }
      setTree((prev) => {
        if (prev.knownFilePaths.has(normalizedPath)) return prev
        return {
          ...prev,
          knownFilePaths: new Set(prev.knownFilePaths).add(normalizedPath),
        }
      })
    },
    [commitExpandedDirectories, persistRevealDirectories],
  )

  // 展开目录自愈：快照恢复路径（createInitialTreeState 直接 status='ready'）不会跑
  // loadTree/restoreReachableChildren，恢复链静默失败（suppressError + continue）与
  // 加载结果被代次丢弃也一样——都会留下「已展开但 children 未加载」的目录，树中渲染为
  // 空白占位行且此后没有任何链路再触发加载。对这些目录补一次 loadDirectory（自身有
  // in-flight 去重，不会与 toggle/restore 链双载）；每代次每目录只尝试一次，持久失败
  // 不无限重试（保留现状，可手动刷新兜底）。
  useEffect(() => {
    if (loadPaused) return
    if (tree.status !== 'ready') return
    if (tree.isRefreshingRoot) return
    const generation = directoryLoadGenerationRef.current
    for (const [path, recordedGeneration] of reconciledExpandedDirsRef.current) {
      if (recordedGeneration !== generation) reconciledExpandedDirsRef.current.delete(path)
    }
    const pending: string[] = []
    for (const path of expandedDirectoriesRef.current) {
      if (reconciledExpandedDirsRef.current.has(path)) continue
      const node = findDirectoryNode(tree.nodes, path)
      if (node?.isLoaded) {
        reconciledExpandedDirsRef.current.set(path, generation)
        continue
      }
      pending.push(path)
    }
    if (pending.length <= 0) return
    void (async () => {
      for (const path of pending) {
        // 先记录再加载：即使失败也不在本代次内反复重试。
        reconciledExpandedDirsRef.current.set(path, directoryLoadGenerationRef.current)
        await loadDirectory(path, { suppressError: true })
      }
    })()
  }, [expandedDirectories, loadDirectory, loadPaused, tree.isRefreshingRoot, tree.nodes, tree.status])

  // 被排除条目不应进入 tab / session / 最近打开等普通文件链路，收集其路径、类型与排除来源供上层拦截。
  const excludedPathKinds = useMemo(() => {
    const result = new Map<string, { kind: ProjectFileNodeKind; excludedBy?: 'global' | 'project' }>()
    const walk = (items: ProjectFileNode[]) => {
      for (const item of items) {
        if (item.isExcluded) {
          result.set(item.relativePath, { kind: item.kind, excludedBy: item.excludedBy })
          continue
        }
        if (item.children && item.children.length > 0) {
          walk(item.children)
        }
      }
    }
    walk(tree.nodes)
    return result
  }, [tree.nodes])

  // 配置里的自动加载上限变化后，解除既有 block 并重置为 idle，由上层决策 effect 用新配置重新判断。
  const autoLoadFileLimitRef = useRef(autoLoadFileLimit)
  useEffect(() => {
    if (autoLoadFileLimitRef.current === autoLoadFileLimit) return
    autoLoadFileLimitRef.current = autoLoadFileLimit
    setTree((prev) => {
      if (!prev.autoLoadBlocked) return prev
      directoryLoadGenerationRef.current += 1
      directoryLoadPromisesRef.current.clear()
      return {
        status: 'idle',
        nodes: [],
        error: null,
        knownFilePaths: new Set(),
        loadingDirectories: new Set(),
        isRefreshingRoot: false,
        lastRootLoadedAtMs: null,
        lastRootRefreshStartedAtMs: null,
        autoLoadBlocked: false,
        autoLoadFileCountSample: 0,
        autoLoadLimit: 0,
      }
    })
  }, [autoLoadFileLimit])

  // 快照随内容即时写：路由切换时新页面的 render（读快照）早于旧页面卸载 cleanup（写快照），
  // 只靠卸载保存会让 code → 需求 这类首次跳转读不到刚准备好的树，白跑一次整树扫描。
  // 只存 remembered（D25）：remount 时 active 由 collectEffectivelyExpanded 重新派生。
  useEffect(() => {
    if (tree.status !== 'ready' || tree.autoLoadBlocked || tree.nodes.length <= 0) return
    saveTreeSnapshot(projectPath, {
      nodes: tree.nodes,
      rememberedDirectories: new Set(rememberedDirectories),
      lastRootLoadedAtMs: tree.lastRootLoadedAtMs,
      savedAtMs: Date.now(),
    })
  }, [projectPath, rememberedDirectories, tree.autoLoadBlocked, tree.lastRootLoadedAtMs, tree.nodes, tree.status])

  const topLevelDirectorySet = useMemo(() => collectTopLevelDirectories(tree.nodes), [tree.nodes])

  return {
    blockTreeAutoLoad,
    ensureTreePathLoaded,
    excludedPathKinds,
    expandedDirectories,
    loadDirectory,
    loadTree,
    markFilePathKnown,
    refreshRootIfStale,
    setExpandedDirectories,
    toggleDirectory,
    topLevelDirectorySet,
    tree,
  }
}
