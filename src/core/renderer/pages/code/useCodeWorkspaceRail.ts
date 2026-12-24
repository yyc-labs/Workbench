import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { CODE_WORKSPACE_RAIL_PERSIST_DEBOUNCE_MS, readCodeWorkspaceRailState, writeCodeWorkspaceRailState } from './code.workspaceRail.storage'
import {
  appendPanelAtRoot,
  buildPanelFromPaths,
  type CodeWorkspacePanel,
  type CodeWorkspaceRailState,
  createRootPanelState,
  insertPanelIntoLayout,
  mergePathsIntoPanel,
  movePanelInLayout,
  removePanelFromLayout,
  replaceLastPanelWithFile,
  replaceLastPanelWithSnapshot,
  setLayoutSplitRatio,
  type WorkspaceDropZone,
} from './code.workspaceRailModel'

type UseCodeWorkspaceRailOptions = {
  projectId: string
  /** 工作区面板区容器：外部入口（md 链接在工作区打开）需要测量当前可用尺寸。 */
  panelAreaRef: RefObject<HTMLDivElement>
}

export type WorkspaceExternalPanelTarget = { kind: 'root' } | { kind: 'panel'; panelId: string; zone: WorkspaceDropZone }

export function useCodeWorkspaceRail({ projectId, panelAreaRef }: UseCodeWorkspaceRailOptions) {
  const [state, setState] = useState<CodeWorkspaceRailState>(() => readCodeWorkspaceRailState(projectId))
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [panelRevealLines, setPanelRevealLines] = useState<Record<string, { line: number; token: number }>>({})
  const revealTokenRef = useRef(0)
  const stateRef = useRef(state)
  stateRef.current = state
  const lastProjectIdRef = useRef(projectId)
  const panelCounterRef = useRef(0)

  const nextPanelId = useCallback(() => {
    panelCounterRef.current += 1
    return `wp-${Date.now().toString(36)}-${panelCounterRef.current}-${Math.random().toString(36).slice(2, 6)}`
  }, [])

  const commit = useCallback((next: CodeWorkspaceRailState) => {
    stateRef.current = next
    setState(next)
  }, [])

  const markPanelRevealLine = useCallback((panelId: string, line?: number | null) => {
    if (!line || !Number.isFinite(line) || line <= 0) return
    revealTokenRef.current += 1
    const entry = { line: Math.floor(line), token: revealTokenRef.current }
    setPanelRevealLines((previous) => ({ ...previous, [panelId]: entry }))
  }, [])

  // 新增/打开面板时始终展开：折叠态下 rail 不占宽度，无法在面板里渲染或定位行号。
  const commitExpanded = useCallback(
    (next: CodeWorkspaceRailState) => {
      commit({ ...next, collapsed: false })
    },
    [commit],
  )

  const setWorkspaceCollapsed = useCallback(
    (collapsed: boolean) => {
      const prev = stateRef.current
      if (prev.collapsed === collapsed) return
      commit({ ...prev, collapsed })
    },
    [commit],
  )

  useEffect(() => {
    if (lastProjectIdRef.current === projectId) return
    lastProjectIdRef.current = projectId
    const loaded = readCodeWorkspaceRailState(projectId)
    stateRef.current = loaded
    setState(loaded)
    setDrawerOpen(false)
  }, [projectId])

  useEffect(() => {
    if (lastProjectIdRef.current !== projectId) return
    const timer = window.setTimeout(() => {
      writeCodeWorkspaceRailState(projectId, state)
    }, CODE_WORKSPACE_RAIL_PERSIST_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [projectId, state])

  useEffect(() => {
    const flush = () => {
      if (lastProjectIdRef.current !== projectId) return
      writeCodeWorkspaceRailState(projectId, stateRef.current)
    }
    const onPageHide = () => flush()
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      flush()
    }
  }, [projectId])

  const addDroppedPaths = useCallback(
    (paths: readonly string[], target: WorkspaceExternalPanelTarget, line?: number | null): string | null => {
      const id = nextPanelId()
      const panel = buildPanelFromPaths(paths, id)
      if (!panel) return null
      const prev = stateRef.current
      const next = target.kind === 'root' ? createRootPanelState(prev, panel) : insertPanelIntoLayout(prev, panel, { panelId: target.panelId, zone: target.zone })
      if (!next) return null
      commitExpanded(next)
      markPanelRevealLine(id, line)
      return id
    },
    [commitExpanded, markPanelRevealLine, nextPanelId],
  )

  const appendDroppedPathsAtRoot = useCallback(
    (paths: readonly string[], containerWidth: number, containerHeight: number, line?: number | null): string | null => {
      const id = nextPanelId()
      const panel = buildPanelFromPaths(paths, id)
      if (!panel) return null
      const next = appendPanelAtRoot(stateRef.current, panel, containerWidth, containerHeight)
      if (!next) return null
      commitExpanded(next)
      markPanelRevealLine(id, line)
      return id
    },
    [commitExpanded, markPanelRevealLine, nextPanelId],
  )

  /** 把拖入面板中间区域的一批路径并入该面板（复用 id，布局不变）。 */
  const mergeWorkspacePanelPaths = useCallback(
    (panelId: string, paths: readonly string[]) => {
      const prev = stateRef.current
      const next = mergePathsIntoPanel(prev, panelId, paths)
      if (next && next !== prev) commit(next)
    },
    [commit],
  )

  const placePanelAtRoot = useCallback(
    (panel: CodeWorkspacePanel, line?: number | null): boolean => {
      const prev = stateRef.current
      if (!prev.layout) {
        commitExpanded(createRootPanelState(prev, panel))
        markPanelRevealLine(panel.id, line)
        return true
      }
      const rect = panelAreaRef.current?.getBoundingClientRect()
      // 折叠态没有面板区矩形：先展开再按展开后的尺寸追加（下一帧 rect 才有效，用宽度状态兜底）。
      const next = rect && rect.width > 0 ? appendPanelAtRoot(prev, panel, rect.width, rect.height) : appendPanelAtRoot(prev, panel, prev.workspaceWidth, window.innerHeight)
      if (!next) return false
      commitExpanded(next)
      markPanelRevealLine(panel.id, line)
      return true
    },
    [commitExpanded, markPanelRevealLine, panelAreaRef],
  )

  const openFileInWorkspace = useCallback(
    (relativePath: string, line?: number): boolean => {
      const panel = buildPanelFromPaths([relativePath], nextPanelId())
      if (!panel) return false
      return placePanelAtRoot(panel, line)
    },
    [nextPanelId, placePanelAtRoot],
  )

  /** 用单文件替换最后一个工作区面板（复用 id 与布局位置）；无面板时新建第一个。 */
  const replaceLastFileInWorkspace = useCallback(
    (relativePath: string, line?: number): boolean => {
      const prev = stateRef.current
      if (!prev.layout || prev.panels.length === 0) return openFileInWorkspace(relativePath, line)
      const next = replaceLastPanelWithFile(prev, relativePath)
      if (!next) return false
      commitExpanded(next)
      markPanelRevealLine(next.panels[next.panels.length - 1].id, line)
      return true
    },
    [commitExpanded, markPanelRevealLine, openFileInWorkspace],
  )

  /** 打开只读快照工作区面板：同一引用已打开则复用并展开；replaceLast 时替换最后一个面板而不新增。 */
  const openSnapshotInWorkspace = useCallback(
    (snapshot: { transcriptId: string; referenceId: string; relativePath: string }, replaceLast = false): boolean => {
      const existing = stateRef.current.panels.find((panel) => panel.kind === 'snapshot' && panel.transcriptId === snapshot.transcriptId && panel.referenceId === snapshot.referenceId)
      if (existing) {
        if (stateRef.current.collapsed) commitExpanded(stateRef.current)
        return true
      }
      const prev = stateRef.current
      if (replaceLast && prev.layout && prev.panels.length > 0) {
        const next = replaceLastPanelWithSnapshot(prev, snapshot)
        if (!next) return false
        commitExpanded(next)
        return true
      }
      const panel: CodeWorkspacePanel = {
        id: nextPanelId(),
        kind: 'snapshot',
        transcriptId: snapshot.transcriptId,
        referenceId: snapshot.referenceId,
        relativePath: snapshot.relativePath,
      }
      return placePanelAtRoot(panel)
    },
    [commitExpanded, nextPanelId, placePanelAtRoot],
  )

  /** 新增一个终端面板（绑定 processKey；null 为空终端面板），按根布局追加规则放入 rail。 */
  const addTerminalPanel = useCallback(
    (processKey: string | null): string | null => {
      const id = nextPanelId()
      const panel = { id, kind: 'terminal' as const, processKey }
      const prev = stateRef.current
      if (!prev.layout) {
        commitExpanded(createRootPanelState(prev, panel))
        return id
      }
      const rect = panelAreaRef.current?.getBoundingClientRect()
      const width = rect && rect.width > 0 ? rect.width : prev.workspaceWidth
      const height = rect && rect.height > 0 ? rect.height : window.innerHeight
      const next = appendPanelAtRoot(prev, panel, width, height)
      if (!next) return null
      commitExpanded(next)
      return id
    },
    [commitExpanded, nextPanelId, panelAreaRef],
  )

  /** 修改终端面板绑定的终端；同一 processKey 只允许绑定一个面板（其他占用该 key 的面板回落为空）。 */
  const setTerminalPanelProcessKey = useCallback(
    (panelId: string, processKey: string | null) => {
      const prev = stateRef.current
      const target = prev.panels.find((panel) => panel.id === panelId)
      if (!target || target.kind !== 'terminal' || target.processKey === processKey) return
      commit({
        ...prev,
        panels: prev.panels.map((panel) => {
          if (panel.id === panelId) return { ...panel, processKey }
          if (processKey && panel.kind === 'terminal' && panel.processKey === processKey) return { ...panel, processKey: null }
          return panel
        }),
      })
    },
    [commit],
  )

  const movePanel = useCallback(
    (panelId: string, targetPanelId: string, zone: WorkspaceDropZone) => {
      const prev = stateRef.current
      const next = movePanelInLayout(prev, panelId, targetPanelId, zone)
      if (next !== prev) commit(next)
    },
    [commit],
  )

  const removePanel = useCallback(
    (panelId: string) => {
      const prev = stateRef.current
      const next = removePanelFromLayout(prev, panelId)
      if (next !== prev) commit({ ...next, collapsed: next.layout ? next.collapsed : false })
      setPanelRevealLines((previous) => {
        if (!(panelId in previous)) return previous
        const nextLines = { ...previous }
        delete nextLines[panelId]
        return nextLines
      })
    },
    [commit],
  )

  const setWorkspaceWidth = useCallback(
    (width: number) => {
      if (!Number.isFinite(width)) return
      const rounded = Math.round(width)
      if (rounded <= 0) return
      const prev = stateRef.current
      if (prev.workspaceWidth === rounded) return
      commit({ ...prev, workspaceWidth: rounded })
    },
    [commit],
  )

  const setSplitRatio = useCallback(
    (splitId: string, ratio: number) => {
      const prev = stateRef.current
      const layout = setLayoutSplitRatio(prev.layout, splitId, ratio)
      if (layout === prev.layout) return
      commit({ ...prev, layout })
    },
    [commit],
  )

  return {
    state,
    hasPanels: state.layout !== null,
    drawerOpen,
    setDrawerOpen,
    panelRevealLines,
    addDroppedPaths,
    appendDroppedPathsAtRoot,
    mergeWorkspacePanelPaths,
    openFileInWorkspace,
    replaceLastFileInWorkspace,
    openSnapshotInWorkspace,
    addTerminalPanel,
    setTerminalPanelProcessKey,
    movePanel,
    removePanel,
    setWorkspaceWidth,
    setSplitRatio,
    setWorkspaceCollapsed,
  }
}

export type CodeWorkspaceRailController = ReturnType<typeof useCodeWorkspaceRail>
