import { File as FileIcon, Folder, Globe, PanelRight, SquareTerminal, X } from 'lucide-react'
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import type { ProjectFileContentMatch, ProjectFileNodeKind, ProjectFileReadResult, ProjectQuickFolder, TranscriptFileReference } from '../../../shared/types'
import { useBrowserPanelDockSlot } from '../../components/browser-panel/useBrowserPanelDockSlot'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import type { ProjectPanePreload } from '../../components/ProjectPaneTabs'
import { CollapsedSidebarRail, SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../../components/project-sidebar/SidebarEdgeDivider'
import { SidebarRailButton } from '../../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { useProjectTerminals } from '../../components/terminal-collection/useProjectTerminals'
import { openUrlPopoverItem, type UrlPopoverItem } from '../../components/UrlPopover'
import { toast } from '../../components/ui/toast'
import { Tooltip } from '../../components/ui/tooltip'
import { useSidebarGestureToggle } from '../../hooks/useSidebarGestureToggle'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { CodeFileTreeCard } from './CodeFileTreeCard'
import { CodeTreeContextMenu } from './CodeTreeContextMenu'
import { CodeWorkspaceChrome } from './CodeWorkspaceChrome'
import { CodeWorkspaceDropOverlay } from './CodeWorkspaceDropOverlay'
import { CodeWorkspaceEditorPane } from './CodeWorkspaceEditorPane'
import { CodeWorkspaceRail } from './CodeWorkspaceRail'
import { CodeWorkspaceSidebar } from './CodeWorkspaceSidebar'
import { readContentSearchHistory, recordContentSearchHistory } from './code.contentSearchHistory'
import { inferLanguageFromRelativePath, parentDirectory, pushRecentCodeFilePath, removeCodeFilePathFromDrawerState, toggleFavoriteCodeFilePath } from './code.helpers'
import { readMarkdownLinkOpenMode } from './code.markdownLinkOpenMode'
import { resolveMarkdownLinkTargetWithRootFallback } from './code.markdownLinkTarget'
import { revealMarkdownPreviewSourceLine } from './code.markdownShared'
import type { CodeWorkspaceNavigationState } from './code.navigation'
import { resolveTreeNodeSearchScope } from './code.pathActions'
import { buildTranscriptTitleByPath } from './code.transcriptProjectFiles'
import { buildKnownFilePathSet } from './code.tree'
import type { CodeTreeContextMenuSnapshot } from './code.treeSelection'
import type { FileSearchLineTarget } from './code.types'
import { collectPanelPaths, collectSelectionPaths } from './code.workingSets.model'
import { useCodeWorkspaceHtml5Drop, type WorkingSetDropSubZone, type WorkspaceExternalDropTarget } from './code.workspaceRailDrag'
import { CODE_WORKSPACE_DEFAULT_WIDTH, CODE_WORKSPACE_MIN_PANEL_SIZE, canCreateWorkspaceInEmpty } from './code.workspaceRailModel'
import { FolderFileSearchPopover } from './FolderFileSearchPopover'
import type { MonacoCodeEditorHandle } from './MonacoCodeEditor'
import { ProjectQuickFoldersDialog } from './ProjectQuickFoldersDialog'
import { TranscriptContentDrawer, type TranscriptContentDrawerTarget } from './TranscriptContentDrawer'
import { useCodeFileState } from './useCodeFileState'
import { type EmbeddedTerminalTarget, useCodeTreePathActions } from './useCodeTreePathActions'
import { useCodeWorkingSets } from './useCodeWorkingSets'
import { type ContentSearchScopePreset, parseFileSearchLineTarget, useCodeWorkspaceExplorerState } from './useCodeWorkspaceExplorerState'
import { useCodeWorkspaceRail } from './useCodeWorkspaceRail'
import { useCodeWorkspaceRestoreState } from './useCodeWorkspaceRestoreState'
import { useCodeWorkspaceScrollSync } from './useCodeWorkspaceScrollSync'
import { useEditorRunActions } from './useEditorRunActions'
import { useMarkdownPreviewModeState } from './useMarkdownPreviewModeState'
import { useMarkdownPreviewSearch } from './useMarkdownPreviewSearch'
import { appendProjectCodeTab, CODE_FILE_DRAWER_SECTION_LIMIT, MAX_PROJECT_CODE_SESSION_CURSOR_POSITIONS, normalizeProjectCodeSession } from './useProjectCodeSession'
import { useProjectCodeSessionState } from './useProjectCodeSessionState'
import { useTranscriptFileReferences } from './useTranscriptFileReferences'
import { WorkingSetsDialog } from './WorkingSetsDialog'

const NARROW_VIEWPORT_QUERY = '(max-width: 960px)'
const TRANSCRIPT_SUMMARY_LOAD_DELAY_MS = 160
// 文件树宽度约束（px）：保留最小树宽与最小编辑器可用宽度，避免拖拽到不可用比例
const CODE_TREE_MIN_WIDTH = 200
const CODE_TREE_MAX_WIDTH = 560
const CODE_TREE_MIN_EDITOR_WIDTH = 360
const CODE_TREE_DEFAULT_WIDTH = 280

const SMART_EMPTY_FILE_CANDIDATES = ['README.md', 'readme.md', 'AGENTS.md', 'AGENT.md', 'package.json', 'src/main.tsx', 'src/main.ts', 'src/index.tsx', 'src/index.ts', 'src/App.tsx', 'src/App.ts', 'app/page.tsx', 'pages/index.tsx', 'main.py']
const EMPTY_QUICK_FOLDERS: ProjectQuickFolder[] = []
const EMPTY_WORKING_SET_PATHS: readonly string[] = []
const EMPTY_TRANSCRIPT_LABEL_MAP: ReadonlyMap<string, string> = new Map()
type CodeWorkspacePanelProps = {
  projectId: string
  projectPath: string
  themeMode: 'system' | 'light' | 'dark'
  projectHeaderCollapsed?: boolean
  projectName?: string
  projectLinkItems?: UrlPopoverItem[]
  hasProjectDocLinks?: boolean
  projectLinkTagOptions?: ReadonlyArray<{ value: string; label: string }>
  projectDevUrlActionVisible?: boolean
  projectDevUrlPending?: boolean
  projectDevUrlReady?: boolean
  activePane?: 'code' | 'aicommit'
  onPreloadPane?: ProjectPanePreload
  onSwitchPane?: (pane: 'code' | 'aicommit') => void
  onStartAndOpenDevUrl?: () => void | Promise<unknown>
  onOpenStartupLogs?: () => void
  onOpenTranscript?: () => void
  onOpenSessions?: () => void
  onOpenProjectLinksManager?: () => void
  onOpenRunTasks?: () => void
  runTasksActive?: boolean
  onRequestProjectContextMenu?: (x: number, y: number) => void
}

type CodeViewMode = 'files' | 'search'

type EditorSearchMode = 'find' | 'replace'

export function CodeWorkspacePanel({
  projectId,
  projectPath,
  themeMode,
  projectHeaderCollapsed = false,
  projectName,
  projectLinkItems = [],
  hasProjectDocLinks = false,
  projectLinkTagOptions = [],
  projectDevUrlActionVisible = false,
  projectDevUrlPending = false,
  projectDevUrlReady = false,
  activePane = 'code',
  onPreloadPane,
  onSwitchPane,
  onStartAndOpenDevUrl,
  onOpenStartupLogs,
  onOpenTranscript,
  onOpenSessions,
  onOpenProjectLinksManager,
  onOpenRunTasks,
  runTasksActive,
  onRequestProjectContextMenu,
}: CodeWorkspacePanelProps) {
  const { t } = useI18n()
  const location = useLocation()
  const navigate = useNavigate()
  const projectCodeMeta = useAppStore((s) => {
    const found = s.projects.find((p) => p.id === projectId)
    return found
      ? {
          lastCodeFile: found.lastCodeFile,
          codeSession: found.codeSession,
          codeFileDrawerState: found.codeFileDrawerState,
        }
      : undefined
  }, shallow)
  const persistedLastCodeFile = projectCodeMeta?.lastCodeFile
  const rawPersistedProjectCodeSession = projectCodeMeta?.codeSession
  const persistedProjectCodeSession = useMemo(() => normalizeProjectCodeSession(rawPersistedProjectCodeSession), [rawPersistedProjectCodeSession])
  const persistedCodeFileDrawerState = projectCodeMeta?.codeFileDrawerState
  const setProjectCodeSession = useAppStore((s) => s.setProjectCodeSession)
  const setProjectLastCodeFile = useAppStore((s) => s.setProjectLastCodeFile)
  const setProjectCodeFileDrawerState = useAppStore((s) => s.setProjectCodeFileDrawerState)
  // 项目内快捷目录：卡片列表来自 store，增删改走 setProjectQuickFolders 落盘。
  const quickFolders = useAppStore((s) => s.projects.find((p) => p.id === projectId)?.quickFolders ?? EMPTY_QUICK_FOLDERS, shallow)
  const setProjectQuickFolders = useAppStore((s) => s.setProjectQuickFolders)
  const [quickFoldersDialogOpen, setQuickFoldersDialogOpen] = useState(false)
  // 终端集合面板（Ctrl+J）：chrome 入口按钮 + 运行中徽标（纯 store 派生，面板隐藏时也准确）。
  const revealTerminal = useAppStore((s) => s.revealTerminal)
  const terminalPanelActive = useAppStore((s) => !s.floatingPanel.hidden && s.collectionActiveProjectId === projectId)
  // 内置浏览器面板（Ctrl+B）：面板本体挂在 App 壳层（BrowserPanelLayer），这里只提供
  // 「第三列槽位」和头部开关；共享标签、几何都在 store。
  const browserPanelVisible = useAppStore((s) => s.browserPanelVisible)
  const toggleBrowserPanel = useAppStore((s) => s.toggleBrowserPanel)
  const terminalPanelProcesses = useAppStore((s) => s.processes)
  const terminalPanelRunTaskStates = useAppStore((s) => s.runTaskStates[projectId])
  const terminalRunningCount = useMemo(() => {
    let count = 0
    for (const [key, info] of Object.entries(terminalPanelProcesses)) {
      if (key !== projectId && !key.startsWith(`${projectId}::`)) continue
      if (info.status === 'running' || info.status === 'stopping') count += 1
    }
    for (const taskState of Object.values(terminalPanelRunTaskStates ?? {})) {
      if (taskState.state === 'ready' || taskState.state === 'running') count += 1
    }
    return count
  }, [projectId, terminalPanelProcesses, terminalPanelRunTaskStates])
  const transcriptSummaries = useAppStore((s) => s.transcriptSummariesByProjectId[projectId] ?? [], shallow)
  const treeAutoLoadFileLimit = useAppStore((s) => s.config.codeTreeAutoLoadFileLimit ?? 4000)
  const componentGapDistance = useAppStore((s) => s.config.componentGapDistance ?? 12)
  const isFlushLayout = componentGapDistance === 0
  const transcriptListStatus = useAppStore((s) => s.transcriptListStatusByProjectId[projectId] ?? 'idle')
  const loadProjectTranscripts = useAppStore((s) => s.loadProjectTranscripts)
  const openTranscript = useAppStore((s) => s.openTranscript)
  const openTranscriptReference = useAppStore((s) => s.openTranscriptReference)
  const loadTranscriptSession = useAppStore((s) => s.loadTranscriptSession)
  // 转录预热：code 工作区是默认页，空闲时把当前项目的转录列表与最新一条内容
  // 预取进 store（去重 + LRU 缓存），首次切「转录」tab 数据即取即用。
  useEffect(() => {
    if (!projectId) return
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
    }
    let cancelled = false
    const run = () => {
      if (cancelled) return
      void loadProjectTranscripts(projectId).then(() => {
        if (cancelled) return
        const summaries = useAppStore.getState().transcriptSummariesByProjectId[projectId]
        const first = summaries?.[0]
        if (first) void loadTranscriptSession(projectId, first.id)
      })
    }
    if (idleWindow.requestIdleCallback) {
      idleWindow.requestIdleCallback(run, { timeout: 3000 })
    } else {
      const timer = window.setTimeout(run, 1500)
      return () => {
        cancelled = true
        window.clearTimeout(timer)
      }
    }
    return () => {
      cancelled = true
    }
  }, [projectId, loadProjectTranscripts, loadTranscriptSession])
  const [isNarrowViewport, setIsNarrowViewport] = useState(() => window.matchMedia(NARROW_VIEWPORT_QUERY).matches)
  const [isExplorerOpen, setIsExplorerOpen] = useState(() => !window.matchMedia(NARROW_VIEWPORT_QUERY).matches)
  // 面板停靠：本页只提供第三列槽位与 grid track，面板本体挂在 App 壳层。
  // Code 页工作区已经贴窗全出血：停靠浏览器面板也按贴边处理，外侧不再留圆角。
  const { docked: browserPanelDocked, dockWidth: browserPanelDockWidth, slotRef: browserPanelDockSlotRef } = useBrowserPanelDockSlot({ enabled: activePane === 'code' && !isNarrowViewport, flush: true, gestureToggle: true })
  // 第三列的 grid track（停靠且非窄视口时参与布局）。放在这里是因为下面文件树拖拽的
  // apply 也要写同一列，否则拖拽期间面板会被挤到第二行。
  const {
    collapsed: isLeftSidebarCollapsed,
    setCollapsed: setIsLeftSidebarCollapsed,
    width: leftSidebarWidth,
    isResizing: isResizingTree,
    railWidth,
    startResize,
  } = useProjectSidebar({ pane: 'code', collapsedScopeKey: projectId, gestureToggle: false, defaultWidth: CODE_TREE_DEFAULT_WIDTH, minWidth: CODE_TREE_MIN_WIDTH, maxWidth: CODE_TREE_MAX_WIDTH, minRestWidth: CODE_TREE_MIN_EDITOR_WIDTH })
  // 折叠态文件树卡片的锚点（折叠轨上的触发按钮）：null = 卡片关闭。
  // 卡片靠它定位，因此侧栏展开/切页/窄视口等轨道按钮消失的场景必须回落 null（见下方同步 effect）。
  const [treeCardAnchor, setTreeCardAnchor] = useState<HTMLElement | null>(null)
  const [viewMode, setViewMode] = useState<CodeViewMode>('files')
  const [contentSearchScopeInput, setContentSearchScopeInput] = useState(() => persistedProjectCodeSession?.contentSearchScope ?? '')
  const [activeContentSearchLocation, setActiveContentSearchLocation] = useState<{
    relativePath: string
    lineNumber: number
    column: number
  } | null>(null)
  const [locateRequestToken, setLocateRequestToken] = useState(0)
  // 17：右键「定位所在文件夹」请求；token 单调递增，空 relativePath = 项目根下的文件（滚到顶部）。
  // target 由快捷目录扩展：first-child/last-child 时定位到目录首/末子项。
  const [locateFolderRequest, setLocateFolderRequest] = useState<{ relativePath: string; token: number; target?: 'self' | 'first-child' | 'last-child' } | null>(null)
  const editorRef = useRef<MonacoCodeEditorHandle | null>(null)
  const previewScrollRef = useRef<HTMLDivElement | null>(null)
  const fileSearchInputRef = useRef<HTMLInputElement | null>(null)
  const contentSearchInputRef = useRef<HTMLInputElement | null>(null)
  const layoutGridRef = useRef<HTMLDivElement | null>(null)
  const workspacePanelAreaRef = useRef<HTMLDivElement>(null)
  const [transcriptContentDrawer, setTranscriptContentDrawer] = useState<TranscriptContentDrawerTarget | null>(null)
  const [transcriptDefaultNameStyle, setTranscriptDefaultNameStyle] = useState(false)
  const handleToggleTranscriptDefaultNameStyle = useCallback(() => {
    setTranscriptDefaultNameStyle((previous) => !previous)
  }, [])
  const transcriptTitleByPath = useMemo(() => buildTranscriptTitleByPath(transcriptSummaries), [transcriptSummaries])
  const transcriptDisplayLabelByPath = transcriptDefaultNameStyle ? EMPTY_TRANSCRIPT_LABEL_MAP : transcriptTitleByPath
  const {
    state: workspaceRailState,
    hasPanels: hasWorkspacePanels,
    drawerOpen: workspaceDrawerOpen,
    setDrawerOpen: setWorkspaceDrawerOpen,
    panelRevealLines: workspacePanelRevealLines,
    addDroppedPaths: addWorkspaceDroppedPaths,
    appendDroppedPathsAtRoot: appendWorkspacePathsAtRoot,
    mergeWorkspacePanelPaths,
    openFileInWorkspace: openWorkspaceFile,
    replaceLastFileInWorkspace: replaceLastWorkspaceFile,
    openSnapshotInWorkspace,
    addTerminalPanel,
    setTerminalPanelProcessKey,
    movePanel: moveWorkspacePanel,
    removePanel: removeWorkspacePanel,
    setWorkspaceWidth: setWorkspaceRailWidth,
    setSplitRatio: setWorkspaceSplitRatio,
    setWorkspaceCollapsed: setWorkspaceCollapsed,
  } = useCodeWorkspaceRail({ projectId, panelAreaRef: workspacePanelAreaRef })
  const { state: workingSetsState, activeWorkingSet, createWorkingSet, appendWorkingSetPaths, setActiveWorkingSet, saveWorkingSets } = useCodeWorkingSets({ projectId })
  const [workingSetsDialogOpen, setWorkingSetsDialogOpen] = useState(false)
  const workspaceRailDockVisible = !isNarrowViewport && hasWorkspacePanels && !workspaceRailState.collapsed
  const workspaceRailCollapsed = !isNarrowViewport && hasWorkspacePanels && workspaceRailState.collapsed
  const railTrackWidth = workspaceRailDockVisible ? workspaceRailState.workspaceWidth + (browserPanelDocked ? componentGapDistance + browserPanelDockWidth : 0) : browserPanelDocked ? browserPanelDockWidth : 0
  const rightRailTrack = railTrackWidth > 0 ? ` ${railTrackWidth}px` : ''
  const getMaxWorkspaceWidth = useCallback(
    (minWidth: number) => {
      const grid = layoutGridRef.current
      if (!grid) return Math.max(minWidth, CODE_WORKSPACE_DEFAULT_WIDTH)
      const gridRect = grid.getBoundingClientRect()
      const editorRect = grid.querySelector('.code-editor-panel')?.getBoundingClientRect()
      const gap = isFlushLayout ? 0 : componentGapDistance
      const treeWidth = editorRect ? Math.max(0, editorRect.left - gridRect.left - gap) : 0
      const maxWidth = gridRect.width - treeWidth - CODE_TREE_MIN_EDITOR_WIDTH - (browserPanelDocked ? browserPanelDockWidth : 0) - gap * (browserPanelDocked ? 3 : 2)
      return Math.max(minWidth, Math.floor(maxWidth))
    },
    [browserPanelDocked, browserPanelDockWidth, componentGapDistance, isFlushLayout],
  )
  const getRailDropZone = useCallback(() => {
    const grid = layoutGridRef.current
    if (!grid) return null
    const gridRect = grid.getBoundingClientRect()
    const gap = isFlushLayout ? 0 : componentGapDistance
    const rightOffset = browserPanelDocked ? browserPanelDockWidth + gap : 0
    const preferredWidth = Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, workspaceRailState.workspaceWidth)
    if (isNarrowViewport) {
      if (hasWorkspacePanels && workspaceDrawerOpen) return null
      const width = Math.min(240, Math.max(120, gridRect.width * 0.34))
      const allowed = canCreateWorkspaceInEmpty(width, gridRect.height)
      return {
        rect: { left: gridRect.right - width, top: gridRect.top, width, height: gridRect.height },
        allowed,
        placement: hasWorkspacePanels ? ('append' as const) : ('root' as const),
      }
    }
    const editorRect = grid.querySelector('.code-editor-panel')?.getBoundingClientRect()
    const treeWidth = editorRect ? Math.max(0, editorRect.left - gridRect.left - gap) : 0
    const available = gridRect.width - treeWidth - CODE_TREE_MIN_EDITOR_WIDTH - (browserPanelDocked ? browserPanelDockWidth : 0) - gap * (browserPanelDocked ? 3 : 2)
    // 折叠态：面板还在但 rail 不占宽度，拖入直接追加下一列并展开，不走空工作区的容量守卫。
    if (hasWorkspacePanels && workspaceRailState.collapsed) {
      const width = Math.min(preferredWidth, Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, Math.floor(available)))
      return {
        rect: { left: gridRect.right - rightOffset - width, top: gridRect.top, width, height: gridRect.height },
        allowed: true,
        placement: 'append' as const,
      }
    }
    if (hasWorkspacePanels) return null
    const allowed = canCreateWorkspaceInEmpty(available, gridRect.height)
    // 空工作区也沿用按项目保存的宽度，避免清空面板后再拖入被重置成默认值。
    const width = allowed ? Math.min(preferredWidth, Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, Math.floor(available))) : Math.max(80, Math.min(preferredWidth, Math.floor(Math.max(available, 80))))
    return {
      rect: { left: gridRect.right - rightOffset - width, top: gridRect.top, width, height: gridRect.height },
      allowed,
      placement: 'root' as const,
    }
  }, [browserPanelDocked, browserPanelDockWidth, componentGapDistance, hasWorkspacePanels, isFlushLayout, isNarrowViewport, workspaceDrawerOpen, workspaceRailState.collapsed, workspaceRailState.workspaceWidth])
  const handleRailExternalDrop = useCallback(
    (paths: string[], target: WorkspaceExternalDropTarget, line: number | null) => {
      if (target.kind === 'mergePanel') {
        mergeWorkspacePanelPaths(target.panelId, paths)
        return
      }
      if (target.kind === 'panel') {
        addWorkspaceDroppedPaths(paths, target, line)
        return
      }
      if (target.kind === 'root') {
        const created = addWorkspaceDroppedPaths(paths, { kind: 'root' }, line)
        if (created) {
          if (!isNarrowViewport) {
            const zone = getRailDropZone()
            if (zone?.allowed && zone.rect.width < workspaceRailState.workspaceWidth) {
              setWorkspaceRailWidth(Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, Math.floor(zone.rect.width)))
            }
          }
          if (isNarrowViewport) setWorkspaceDrawerOpen(true)
        }
        return
      }
      const gridRect = layoutGridRef.current?.getBoundingClientRect()
      const estimatedWidth = isNarrowViewport ? Math.min(520, window.innerWidth * 0.92) : Math.max(workspaceRailState.workspaceWidth, CODE_WORKSPACE_DEFAULT_WIDTH)
      const estimatedHeight = gridRect?.height ?? window.innerHeight
      const created = appendWorkspacePathsAtRoot(paths, estimatedWidth, estimatedHeight, line)
      if (!created) {
        toast.error(t('codeWorkspace.workspaceNotEnoughSpace'))
        return
      }
      if (isNarrowViewport) setWorkspaceDrawerOpen(true)
    },
    [addWorkspaceDroppedPaths, appendWorkspacePathsAtRoot, getRailDropZone, isNarrowViewport, mergeWorkspacePanelPaths, setWorkspaceDrawerOpen, setWorkspaceRailWidth, t, workspaceRailState.workspaceWidth],
  )
  const projectTerminals = useProjectTerminals(projectId)
  const revealWorkspaceRailForTerminal = useCallback(() => {
    if (isNarrowViewport) setWorkspaceDrawerOpen(true)
    else setWorkspaceCollapsed(false)
  }, [isNarrowViewport, setWorkspaceCollapsed, setWorkspaceDrawerOpen])
  const fitWorkspaceRailWidthIfEmpty = useCallback(() => {
    if (isNarrowViewport || hasWorkspacePanels) return
    const zone = getRailDropZone()
    if (zone?.allowed && zone.rect.width < workspaceRailState.workspaceWidth) {
      setWorkspaceRailWidth(Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, Math.floor(zone.rect.width)))
    }
  }, [getRailDropZone, hasWorkspacePanels, isNarrowViewport, setWorkspaceRailWidth, workspaceRailState.workspaceWidth])
  const openTerminalPanelWithKey = useCallback(
    (processKey: string): string | null => {
      fitWorkspaceRailWidthIfEmpty()
      const panelId = addTerminalPanel(processKey)
      if (!panelId) {
        // rail 空间不足：回落全局终端集合浮层，避免终端无处可看。
        revealTerminal(projectId, processKey)
        return null
      }
      revealWorkspaceRailForTerminal()
      return panelId
    },
    [addTerminalPanel, fitWorkspaceRailWidthIfEmpty, projectId, revealTerminal, revealWorkspaceRailForTerminal],
  )
  const createTerminalInPage = useCallback(
    async (cwd: string, bindPanelId?: string): Promise<boolean> => {
      let createdPanelId: string | null = null
      const key = await useAppStore.getState().addCollectionTerminal(projectId, cwd, {
        reveal: false,
        onProcessKeyAllocated: (processKey) => {
          if (bindPanelId) {
            setTerminalPanelProcessKey(bindPanelId, processKey)
            revealWorkspaceRailForTerminal()
            return
          }
          createdPanelId = openTerminalPanelWithKey(processKey)
        },
      })
      if (!key) {
        if (bindPanelId) setTerminalPanelProcessKey(bindPanelId, null)
        else if (createdPanelId) removeWorkspacePanel(createdPanelId)
        return false
      }
      return true
    },
    [openTerminalPanelWithKey, projectId, removeWorkspacePanel, revealWorkspaceRailForTerminal, setTerminalPanelProcessKey],
  )
  const pageEmbeddedTerminalTarget = useMemo<EmbeddedTerminalTarget>(
    () => ({
      reveal: (processKey) => {
        openTerminalPanelWithKey(processKey)
      },
    }),
    [openTerminalPanelWithKey],
  )
  // 右侧终端入口：已有绑定有效的终端面板 → 展开定位；否则复用空终端面板/新增面板绑定项目已有终端；项目无终端则新建。
  const handleOpenTerminalPanelEntry = useCallback(() => {
    void (async () => {
      const knownKeys = new Set(projectTerminals.map((terminal) => terminal.processKey))
      const existingBound = workspaceRailState.panels.some((panel) => panel.kind === 'terminal' && panel.processKey !== null && knownKeys.has(panel.processKey))
      if (existingBound) {
        revealWorkspaceRailForTerminal()
        return
      }
      const emptyPanel = workspaceRailState.panels.find((panel) => panel.kind === 'terminal' && (panel.processKey === null || !knownKeys.has(panel.processKey)))
      const activeKey = useAppStore.getState().collectionActiveKey
      const preferred = projectTerminals.find((terminal) => terminal.processKey === activeKey) ?? [...projectTerminals].reverse().find((terminal) => terminal.kind === 'float') ?? projectTerminals[0]
      if (preferred) {
        if (emptyPanel) {
          setTerminalPanelProcessKey(emptyPanel.id, preferred.processKey)
          revealWorkspaceRailForTerminal()
        } else {
          openTerminalPanelWithKey(preferred.processKey)
        }
        return
      }
      const ok = await createTerminalInPage(projectPath, emptyPanel?.id)
      if (!ok) toast.error(t('codeFileTree.terminalLaunchFailed'))
    })()
  }, [createTerminalInPage, openTerminalPanelWithKey, projectPath, projectTerminals, revealWorkspaceRailForTerminal, setTerminalPanelProcessKey, t, workspaceRailState.panels])
  const hasTerminalWorkspacePanel = workspaceRailState.panels.some((panel) => panel.kind === 'terminal')
  // 追加路径到当前激活工作集：无激活集时明确提示，不静默新建。
  const handleAppendToWorkingSet = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) return
      const activeId = workingSetsState.activeId
      if (!activeId) {
        toast.error(t('codeWorkspace.workingSetAppendNoActive'))
        return
      }
      const result = appendWorkingSetPaths(activeId, paths)
      if (!result) {
        toast.error(t('codeWorkspace.workingSetAppendNoActive'))
        return
      }
      if (result.added > 0) toast.success(t('codeWorkspace.workingSetAppended', { count: result.added }))
      if (result.skipped > 0) toast.info(t('codeWorkspace.workingSetPathsSkipped', { count: result.skipped }))
    },
    [appendWorkingSetPaths, t, workingSetsState.activeId],
  )

  // 文件树拖拽（支持多选）落到左侧文件树面板：用拖拽路径直接创建并激活工作集。
  const handleTreeFilesDropOntoWorkingSet = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) return
      const name = t('codeWorkspace.workingSetDefaultName', { count: paths.length })
      const id = createWorkingSet(name, paths)
      if (!id) {
        toast.error(t('codeWorkspace.workingSetCreateFailed'))
        return
      }
      toast.success(t('codeWorkspace.workingSetCreated', { name, count: paths.length }))
    },
    [createWorkingSet, t],
  )
  const { overlayState: workspaceHtml5Overlay } = useCodeWorkspaceHtml5Drop({
    enabled: activePane === 'code',
    gridRef: layoutGridRef,
    hasPanels: hasWorkspacePanels,
    getRailDropZone,
    onDrop: handleRailExternalDrop,
    hasActiveWorkingSet: Boolean(workingSetsState.activeId),
    onWorkingSetDrop: (paths, target) => {
      if (target.kind === 'workingSetAppend') handleAppendToWorkingSet(paths)
      else handleTreeFilesDropOntoWorkingSet(paths)
    },
  })
  const openMarkdownLinkInWorkspace = useCallback(
    (relativePath: string, rootRelativeFallback: string | null, line: number | undefined, placeFile: (targetPath: string) => boolean) => {
      const open = (targetPath: string) => {
        if (!hasWorkspacePanels) {
          const zone = getRailDropZone()
          if (zone && !zone.allowed) {
            toast.error(t('codeWorkspace.workspaceNotEnoughSpace'))
            return
          }
        }
        if (!placeFile(targetPath)) {
          toast.error(t('codeWorkspace.workspaceNotEnoughSpace'))
          return
        }
        if (!hasWorkspacePanels && !isNarrowViewport) {
          const zone = getRailDropZone()
          if (zone?.allowed && zone.rect.width < workspaceRailState.workspaceWidth) {
            setWorkspaceRailWidth(Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, Math.floor(zone.rect.width)))
          }
        }
        if (isNarrowViewport) setWorkspaceDrawerOpen(true)
      }
      if (!projectPath) {
        open(relativePath)
        return
      }
      void resolveMarkdownLinkTargetWithRootFallback(projectPath, relativePath, rootRelativeFallback).then((target) => {
        if (target.kind === 'file') open(target.relativePath)
      })
    },
    [getRailDropZone, hasWorkspacePanels, isNarrowViewport, projectPath, setWorkspaceDrawerOpen, setWorkspaceRailWidth, t, workspaceRailState.workspaceWidth],
  )
  const handleOpenMarkdownLinkInWorkspace = useCallback((relativePath: string, rootRelativeFallback: string | null, line?: number) => openMarkdownLinkInWorkspace(relativePath, rootRelativeFallback, line, (targetPath) => openWorkspaceFile(targetPath, line)), [openMarkdownLinkInWorkspace, openWorkspaceFile])
  const handleOpenMarkdownLinkInWorkspaceReplaceLast = useCallback(
    (relativePath: string, rootRelativeFallback: string | null, line?: number) => openMarkdownLinkInWorkspace(relativePath, rootRelativeFallback, line, (targetPath) => replaceLastWorkspaceFile(targetPath, line)),
    [openMarkdownLinkInWorkspace, replaceLastWorkspaceFile],
  )
  const handleOpenWorkspacePanelLink = useCallback(
    (relativePath: string, line?: number) => {
      handleOpenMarkdownLinkInWorkspace(relativePath, null, line)
    },
    [handleOpenMarkdownLinkInWorkspace],
  )
  const handleOpenWorkspacePanelLinkReplaceLast = useCallback(
    (relativePath: string, line?: number) => {
      handleOpenMarkdownLinkInWorkspaceReplaceLast(relativePath, null, line)
    },
    [handleOpenMarkdownLinkInWorkspaceReplaceLast],
  )
  /** 转录渲染模式下点击引用：在右栏工作区打开只读快照面板；「替换最后一个面板」模式下复用最后一个面板。 */
  const handleOpenTranscriptReferenceTarget = useCallback(
    (target: TranscriptContentDrawerTarget) => {
      if (target.view === 'reference' && target.relativePath) {
        if (!hasWorkspacePanels) {
          const zone = getRailDropZone()
          if (zone && !zone.allowed) {
            toast.error(t('codeWorkspace.workspaceNotEnoughSpace'))
            return
          }
        }
        const opened = openSnapshotInWorkspace({ transcriptId: target.transcriptId, referenceId: target.referenceId, relativePath: target.relativePath }, readMarkdownLinkOpenMode() === 'workspace-replace-last')
        if (!opened) {
          toast.error(t('codeWorkspace.workspaceNotEnoughSpace'))
          return
        }
        if (!hasWorkspacePanels && !isNarrowViewport) {
          const zone = getRailDropZone()
          if (zone?.allowed && zone.rect.width < workspaceRailState.workspaceWidth) {
            setWorkspaceRailWidth(Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, Math.floor(zone.rect.width)))
          }
        }
        if (isNarrowViewport) setWorkspaceDrawerOpen(true)
        return
      }
      setTranscriptContentDrawer(target)
    },
    [getRailDropZone, hasWorkspacePanels, isNarrowViewport, openSnapshotInWorkspace, setWorkspaceDrawerOpen, setWorkspaceRailWidth, t, workspaceRailState.workspaceWidth],
  )
  const handleRevealWorkspaceFile = useCallback(
    (relativePath: string) => {
      void window.electronAPI.revealProjectFileInFileManager(projectPath, relativePath)
    },
    [projectPath],
  )
  const handleToggleWorkspaceDrawer = useCallback(() => {
    setWorkspaceDrawerOpen((previous) => !previous)
  }, [setWorkspaceDrawerOpen])
  const captureCurrentModeScrollRef = useRef<() => void>(() => {})
  const markOpenedFileInExplorerRef = useRef<(relativePath: string) => void>(() => {})
  const handleOpenedCodeFileRef = useRef<(relativePath: string) => void>(() => {})
  const resetScrollSyncStateRef = useRef<() => void>(() => {})
  const pendingLocateAfterTreeReloadRef = useRef<string | null>(null)
  const openFileAtLineRef = useRef<((relativePath: string, lineNumber: number, column: number) => Promise<void> | void) | null>(null)
  const pendingSearchInputFocusModeRef = useRef<CodeViewMode | null>(null)
  const handleBeforeOpenCodeFile = useCallback(() => {
    captureCurrentModeScrollRef.current()
  }, [])
  const handleDidOpenCodeFile = useCallback((result: ProjectFileReadResult) => {
    const nextPath = result.relativePath.trim()
    if (nextPath) {
      setOpenTabPaths((prev) => appendProjectCodeTab(prev, nextPath))
      handleOpenedCodeFileRef.current(nextPath)
    }

    resetScrollSyncStateRef.current()
    markOpenedFileInExplorerRef.current(result.relativePath)
    setCodeFileDrawerState((prev) => pushRecentCodeFilePath(prev, result.relativePath))
  }, [])
  const { activeFile, activeKind, binarySourceUrl, binaryPdfBytes, editorValue, setEditorValue, activeRelativePath, isReading, saveStatus, discardUnsavedConfirm, resolveDiscardUnsavedConfirm, isDirty, openFile, openExcludedEntry, navigateFileHistory, handleSave, saveText } = useCodeFileState({
    projectId,
    projectPath,
    persistedLastCodeFile,
    onBeforeOpenFile: handleBeforeOpenCodeFile,
    onDidOpenFile: handleDidOpenCodeFile,
  })
  const {
    activeContentSearchScopeKey,
    activeContentSearchScopeLabel,
    contentSearchCaseSensitive,
    contentSearchError,
    contentSearchQuery,
    contentSearchResult,
    contentSearchScopeGlobs,
    contentSearchScopePresets,
    contentSearchScopeSummary,
    ensureTreePathLoaded,
    excludedPathKinds,
    expandedDirectories,
    fileSearchError,
    fileSearchLineTarget,
    fileSearchQuery,
    hasContentSearchScope,
    hasSearchQuery,
    isContentSearchAdvancedOpen,
    isSearchingContent,
    isSearchingFiles,
    loadTree,
    markFilePathKnown,
    refreshRootIfStale,
    toggleDirectory,
    setContentSearchCaseSensitive,
    setContentSearchQuery,
    setExpandedDirectories,
    setFileSearchQuery,
    setIsContentSearchAdvancedOpen,
    tree,
    treeNodesForView,
  } = useCodeWorkspaceExplorerState({
    activePane,
    activeRelativePath,
    contentSearchScopeInput,
    projectPath,
    treeAutoLoadFileLimit,
    treeAutoLoadPaused: !isNarrowViewport && isLeftSidebarCollapsed && treeCardAnchor === null,
    rememberedDirectories: rawPersistedProjectCodeSession?.expandedDirectories,
    // remembered 集合经 store action 提交：主进程 WorkspacePersistenceCoordinator 统一防抖落盘，
    // renderer 不再维护第二套定时器（§7.3 persistRememberedDirectories）。
    onPersistRememberedDirectories: (paths) => {
      void setProjectCodeSession(projectId, {
        tabs: rawPersistedProjectCodeSession?.tabs ?? [],
        ...rawPersistedProjectCodeSession,
        expandedDirectories: paths,
      })
    },
  })

  // 卡片只在折叠轨存在时才有锚点：侧栏展开、切到非 code 页签、进入窄视口都会拆掉轨道按钮，此时收起卡片。
  useEffect(() => {
    if (isLeftSidebarCollapsed && !isNarrowViewport && activePane === 'code') return
    setTreeCardAnchor(null)
  }, [activePane, isLeftSidebarCollapsed, isNarrowViewport])

  // 17：树内 reveal 一个目录——加载并展开祖先链，目录自身按需展开（未展开时才 toggle，
  // 避免把已展开的目录误折叠），最后触发定位滚动。定位所在文件夹与搜索文件夹结果跳转共用。
  const revealDirectoryInTree = useCallback(
    async (directoryRelativePath: string) => {
      if (tree.autoLoadBlocked) return
      const directoryPath = directoryRelativePath.trim()
      if (!directoryPath) return
      await ensureTreePathLoaded(directoryPath)
      if (!expandedDirectories.has(directoryPath)) {
        await toggleDirectory(directoryPath)
      }
      setLocateFolderRequest((prev) => ({ relativePath: directoryPath, token: (prev?.token ?? 0) + 1 }))
    },
    [ensureTreePathLoaded, expandedDirectories, toggleDirectory, tree.autoLoadBlocked],
  )

  // md 链接跳转：文件 → 打开；目录（无 README/index 入口）→ 文件树定位并展开高亮；目标不存在 → 静默，
  // 不再回退 openFile 触发 ENOENT 报错。根相对兜底覆盖按项目根意图书写的 `../../src/...` 误链。
  const handleMarkdownProjectFileLinkClick = useCallback(
    (relativePath: string, rootRelativeFallback?: string | null, line?: number) => {
      if (!projectPath) {
        void openFile(relativePath)
        return
      }
      void resolveMarkdownLinkTargetWithRootFallback(projectPath, relativePath, rootRelativeFallback).then((target) => {
        if (target.kind === 'file') {
          if (line && openFileAtLineRef.current) {
            void openFileAtLineRef.current(target.relativePath, line, 1)
          } else {
            void openFile(target.relativePath)
          }
          return
        }
        if (target.kind === 'directory') {
          void revealDirectoryInTree(target.relativePath)
        }
      })
    },
    [openFile, projectPath, revealDirectoryInTree],
  )
  // 16：选择上下文标识（项目 + 模式 + 解析后查询）。用解析后的查询（剥掉 :N 行号后缀）：
  // foo.ts:12 与 foo.ts 属同一搜索上下文（行目标只影响点击跳转，不影响选择语义）。
  // 全局搜索视图额外并入内容查询：换一次内容搜索 = 新 scope，清空上一轮树内选择。
  const selectionScopeKey = useMemo(() => (viewMode === 'search' ? `${projectPath}::search::${contentSearchQuery}` : `${projectPath}::${hasSearchQuery ? 'flat' : 'tree'}::${parseFileSearchLineTarget(fileSearchQuery).searchQuery}`), [contentSearchQuery, fileSearchQuery, hasSearchQuery, projectPath, viewMode])
  const {
    closeCodePreview,
    closeStructuredPreview,
    codePreview,
    effectiveMarkdownPreviewMode,
    handlePasteImage,
    isMarkdownFile,
    isMdcFile,
    isShowingEditor,
    isShowingPreview,
    isMarkdownPreviewStale,
    markdownComponents,
    markdownPreviewContent,
    monacoTheme,
    parsedMarkdownDoc,
    setMarkdownPreviewMode,
    structuredPreview,
    structuredPreviewComponents,
    shouldHandleFindInPreview,
    transcriptRenderMode,
    toggleTranscriptRenderMode,
    transcriptRendered,
    transcriptProjectLinkClick,
  } = useMarkdownPreviewModeState({
    activeRelativePath,
    editorValue,
    isNarrowViewport,
    projectId,
    projectPath,
    onProjectFileLinkClick: handleMarkdownProjectFileLinkClick,
    onProjectFileLinkInWorkspace: (relativePath, rootRelativeFallback, line) => handleOpenMarkdownLinkInWorkspace(relativePath, rootRelativeFallback ?? null, line),
    onProjectFileLinkInWorkspaceReplaceLast: (relativePath, rootRelativeFallback, line) => handleOpenMarkdownLinkInWorkspaceReplaceLast(relativePath, rootRelativeFallback ?? null, line),
    onOpenTranscriptReference: handleOpenTranscriptReferenceTarget,
    themeMode,
  })
  const activeLanguage = activeFile?.language ?? inferLanguageFromRelativePath(activeRelativePath ?? '')
  const activeFileSize = activeFile?.size ?? 0
  const { previewSearchVisible, previewSearchQuery, setPreviewSearchQuery, cyclePreviewSearchHistory, activePreviewSearchMatchIndex, setActivePreviewSearchMatchIndex, previewSearchMatches, previewSearchInputRef, closePreviewSearch, openPreviewSearch, goToNextPreviewSearchMatch, goToPreviousPreviewSearchMatch } =
    useMarkdownPreviewSearch(previewScrollRef, shouldHandleFindInPreview, markdownPreviewContent)
  const excludedPaths = useMemo(() => new Set(excludedPathKinds.keys()), [excludedPathKinds])
  const { codeFileDrawerState, cursorPositionsByPath, isRestoringCodeSessionRef, openTabPaths, setCodeFileDrawerState, setCursorPositionsByPath, setOpenTabPaths } = useProjectCodeSessionState({
    projectId,
    persistedProjectCodeSession,
    persistedCodeFileDrawerState,
    persistedLastCodeFile,
    activeRelativePath,
    contentSearchScopeInput,
    setContentSearchScopeInput,
    knownFilePaths: tree.knownFilePaths,
    excludedPaths,
    treeStatus: tree.status,
    setProjectCodeSession,
    setProjectCodeFileDrawerState,
    setProjectLastCodeFile,
  })
  const allProjectFilePathSet = useMemo(
    () => buildKnownFilePathSet(tree.knownFilePaths, openTabPaths, activeRelativePath, codeFileDrawerState, persistedProjectCodeSession, persistedLastCodeFile, excludedPaths),
    [activeRelativePath, codeFileDrawerState, excludedPaths, openTabPaths, persistedLastCodeFile, persistedProjectCodeSession, tree.knownFilePaths],
  )
  const smartEmptyFiles = useMemo(() => {
    const available = new Set(allProjectFilePathSet)
    const candidates = SMART_EMPTY_FILE_CANDIDATES.filter((path) => available.has(path))
    const fallback = Array.from(available)
      .filter((path) => /\.(md|mdx|json|tsx?|jsx?|py|yml|yaml)$/i.test(path))
      .sort((a, b) => a.length - b.length || a.localeCompare(b))
    return Array.from(new Set([...candidates, ...fallback])).slice(0, 4)
  }, [allProjectFilePathSet])
  const activeTranscriptReferences = useTranscriptFileReferences({
    activePane,
    projectId,
    relativePath: activeRelativePath,
    transcriptListStatus,
    transcriptSummaries,
  })
  const locateFileInTree = useCallback(
    async (relativePath: string) => {
      if (tree.autoLoadBlocked) return
      const normalizedPath = relativePath.trim()
      if (!normalizedPath) return
      await ensureTreePathLoaded(normalizedPath)
      setLocateRequestToken((prev) => prev + 1)
    },
    [ensureTreePathLoaded, tree.autoLoadBlocked],
  )

  // 17：右键「定位所在文件夹」（file 菜单项）——定位目标为该文件所在目录；
  // 根目录下的文件没有可定位的文件夹，直接滚到顶部。
  const locateNodeFolderInTree = useCallback(
    async (relativePath: string) => {
      if (tree.autoLoadBlocked) return
      const normalizedPath = relativePath.trim()
      if (!normalizedPath) return
      const folderPath = parentDirectory(normalizedPath)
      if (!folderPath) {
        setLocateFolderRequest((prev) => ({ relativePath: '', token: (prev?.token ?? 0) + 1 }))
        return
      }
      await revealDirectoryInTree(folderPath)
    },
    [revealDirectoryInTree, tree.autoLoadBlocked],
  )
  const openFileWithTreeLocate = useCallback(
    async (relativePath: string, forceReload = false): Promise<boolean> => {
      const normalizedPath = relativePath.trim()
      if (!normalizedPath) return false

      // 被排除条目在树中进入解释视图；tab / 会话恢复等入口点击同样拦截，避免走文件读取。
      const excludedEntry = excludedPathKinds.get(normalizedPath)
      if (excludedEntry) {
        return openExcludedEntry(normalizedPath, excludedEntry.kind, excludedEntry.excludedBy)
      }

      const opened = await openFile(normalizedPath, forceReload)
      if (!opened) return false

      await locateFileInTree(normalizedPath)
      return true
    },
    [excludedPathKinds, locateFileInTree, openExcludedEntry, openFile],
  )

  // 项目内快捷目录：file 目标直接打开并定位；first-child/last-child 先展开目录，
  // 再让文件树把视口滚到该目录的首/末子项（CodeFileTree 内解析子项路径）。
  const activateQuickFolder = useCallback(
    async (folder: ProjectQuickFolder) => {
      const relativePath = folder.relativePath.trim()
      if (!relativePath) return
      if (folder.target === 'file') {
        await openFileWithTreeLocate(relativePath)
        setIsExplorerOpen(true)
        return
      }
      await revealDirectoryInTree(relativePath)
      setIsExplorerOpen(true)
      const locateTarget = folder.target === 'last-child' ? 'last-child' : 'first-child'
      setLocateFolderRequest((prev) => ({ relativePath, token: (prev?.token ?? 0) + 1, target: locateTarget }))
    },
    [openFileWithTreeLocate, revealDirectoryInTree],
  )

  const { captureCurrentModeScroll, handleEditorScrollStateChange, handlePreviewScroll, resetScrollSyncState } = useCodeWorkspaceScrollSync({
    activeRelativePath,
    editorRef,
    isMarkdownFile,
    isShowingEditor,
    isShowingPreview,
    markdownPreviewContent,
    previewMode: effectiveMarkdownPreviewMode,
    previewScrollRef,
  })
  const { handleOpenedCodeFile, isRestoringCodeSession, openContentSearchMatch } = useCodeWorkspaceRestoreState({
    activeRelativePath,
    allProjectFilePathSet,
    editorRef,
    editorValue,
    ensureTreePathLoaded,
    isShowingPreview,
    isShowingEditor,
    isRestoringCodeSessionRef,
    openFile: openFileWithTreeLocate,
    persistedLastCodeFile,
    persistedProjectCodeSession,
    projectId,
    revealPreviewPosition: (lineNumber: number) => {
      const preview = previewScrollRef.current
      if (!preview) return false
      return revealMarkdownPreviewSourceLine(preview, lineNumber)
    },
    treeStatus: tree.status === 'ready' || tree.autoLoadBlocked || (!isNarrowViewport && isLeftSidebarCollapsed) ? 'ready' : tree.status,
  })
  const handleOpenWorkspaceFileInCodePage = useCallback(
    (relativePath: string, line?: number) => {
      if (line && line > 0) {
        void openContentSearchMatch(relativePath, line, 1)
      } else {
        void openFileWithTreeLocate(relativePath)
      }
      if (isNarrowViewport) setWorkspaceDrawerOpen(false)
    },
    [isNarrowViewport, openContentSearchMatch, openFileWithTreeLocate, setWorkspaceDrawerOpen],
  )
  const handleOpenReferenceInCodeWorkspace = useCallback(
    (payload: { relativePath: string; lineNumber: number; column: number }) => {
      void openContentSearchMatch(payload.relativePath, payload.lineNumber, payload.column)
    },
    [openContentSearchMatch],
  )
  const hasRestorableCodeSession = useMemo(() => {
    const persistedTabs = persistedProjectCodeSession?.tabs ?? []
    return Boolean(persistedLastCodeFile?.trim() || persistedProjectCodeSession?.activePath?.trim() || persistedTabs.some((path) => path.trim().length > 0))
  }, [persistedLastCodeFile, persistedProjectCodeSession])
  const isTreeReadyForRestore = tree.status === 'ready' || tree.autoLoadBlocked || (!isNarrowViewport && isLeftSidebarCollapsed)
  const isInitialRestoring = !activeRelativePath && (isReading || (tree.status !== 'error' && (!isTreeReadyForRestore || (isRestoringCodeSession && hasRestorableCodeSession))))
  captureCurrentModeScrollRef.current = captureCurrentModeScroll
  markOpenedFileInExplorerRef.current = markFilePathKnown
  handleOpenedCodeFileRef.current = handleOpenedCodeFile
  openFileAtLineRef.current = openContentSearchMatch
  resetScrollSyncStateRef.current = resetScrollSyncState
  const quickDrawerFavorites = useMemo(() => codeFileDrawerState.favorites.filter((path) => allProjectFilePathSet.has(path)).slice(0, CODE_FILE_DRAWER_SECTION_LIMIT), [allProjectFilePathSet, codeFileDrawerState.favorites])
  const quickDrawerRecents = useMemo(() => codeFileDrawerState.recents.filter((path) => allProjectFilePathSet.has(path)).slice(0, CODE_FILE_DRAWER_SECTION_LIMIT), [allProjectFilePathSet, codeFileDrawerState.recents])
  const quickDrawerFilePaths = useMemo(() => Array.from(allProjectFilePathSet).sort((left, right) => left.localeCompare(right)), [allProjectFilePathSet])
  useEffect(() => {
    const media = window.matchMedia(NARROW_VIEWPORT_QUERY)
    const handleChange = (event: MediaQueryListEvent) => {
      setIsNarrowViewport(event.matches)
      if (!event.matches) {
        setIsExplorerOpen(true)
      }
    }

    media.addEventListener('change', handleChange)
    return () => media.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    if (activePane !== 'code') return
    if (transcriptListStatus === 'loading' || transcriptListStatus === 'ready') return

    const timer = window.setTimeout(() => {
      void loadProjectTranscripts(projectId)
    }, TRANSCRIPT_SUMMARY_LOAD_DELAY_MS)

    return () => {
      window.clearTimeout(timer)
    }
  }, [activePane, loadProjectTranscripts, projectId, transcriptListStatus])

  useEffect(() => {
    const pendingPath = pendingLocateAfterTreeReloadRef.current
    if (!pendingPath) return

    if (tree.status === 'error') {
      pendingLocateAfterTreeReloadRef.current = null
      return
    }

    if (tree.status !== 'ready' || tree.isRefreshingRoot) return
    pendingLocateAfterTreeReloadRef.current = null
    void locateFileInTree(pendingPath)
  }, [locateFileInTree, tree.isRefreshingRoot, tree.lastRootLoadedAtMs, tree.status])

  const toggleFavoriteForPath = useCallback((relativePath: string) => {
    setCodeFileDrawerState((prev) => toggleFavoriteCodeFilePath(prev, relativePath))
  }, [])

  const removePathFromQuickDrawer = useCallback((relativePath: string) => {
    setCodeFileDrawerState((prev) => removeCodeFilePathFromDrawerState(prev, relativePath))
  }, [])
  const handleReloadTree = useCallback(() => {
    const normalizedPath = activeRelativePath?.trim() ?? ''
    pendingLocateAfterTreeReloadRef.current = normalizedPath || null
    void loadTree({ reason: 'manual-refresh' })
  }, [activeRelativePath, loadTree])
  const handleExpandSidebar = useCallback(() => {
    setIsLeftSidebarCollapsed(false)
    refreshRootIfStale()
  }, [refreshRootIfStale])
  // 文件树开合手势：窄视口走抽屉态，其余走折叠态；展开时顺手补一次根目录刷新。
  useSidebarGestureToggle({
    id: 'code',
    side: 'left',
    toggle: () => {
      if (isNarrowViewport) {
        setIsExplorerOpen((current) => !current)
        return
      }
      if (isLeftSidebarCollapsed) {
        handleExpandSidebar()
        return
      }
      setIsLeftSidebarCollapsed(true)
    },
  })

  // 文件树宽度拖拽：公共层 useProjectSidebar 负责钳制/rAF/持久化，本页只做 grid 模板映射。
  const startTreeResize = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const grid = layoutGridRef.current
      if (!grid) return
      startResize(event, {
        // 读取 grid 实际解析后的第一列像素宽度（文件树列），而非容器总宽；
        // 否则未存宽度时起点会取到整个内容区宽度，被 clamp 直接顶到上限。
        measure: () => {
          const track = window.getComputedStyle(grid).gridTemplateColumns.split(' ')[0]
          const parsed = Number.parseFloat(track)
          return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
        },
        apply: (width) => {
          // 第三列存在时必须一起写：否则拖拽期间 grid 只剩两列，浏览器面板会被挤到第二行。
          grid.style.gridTemplateColumns = `${width}px minmax(0, 1fr)${rightRailTrack}`
        },
      })
    },
    [rightRailTrack, startResize],
  )
  const isActiveFileFavorite = Boolean(activeRelativePath && codeFileDrawerState.favorites.includes(activeRelativePath))
  // #11-2：全局搜索历史（localStorage，上限 20），交互模型复刻 useMonacoSearchWidget 的内存态历史。
  const contentSearchHistoryRef = useRef<string[]>([])
  const contentSearchHistoryIndexRef = useRef(-1)
  const contentSearchHistoryDraftRef = useRef('')
  const contentSearchQueryRef = useRef('')
  const handleFileSearchQueryChange = useCallback((nextValue: string) => {
    setFileSearchQuery(nextValue)
  }, [])
  const handleContentSearchQueryChange = useCallback((nextValue: string) => {
    contentSearchQueryRef.current = nextValue
    contentSearchHistoryIndexRef.current = -1
    contentSearchHistoryDraftRef.current = ''
    setContentSearchQuery(nextValue)
  }, [])
  // 历史只在提交时记录（回车 / 失焦 / 点结果前失焦），输入过程中的中间态不落历史。
  const commitContentSearchQuery = useCallback((value: string) => {
    const normalized = value.trim()
    if (!normalized) return
    contentSearchHistoryIndexRef.current = -1
    contentSearchHistoryDraftRef.current = ''
    contentSearchHistoryRef.current = recordContentSearchHistory(normalized)
  }, [])
  const cycleContentSearchHistory = useCallback((direction: 'older' | 'newer') => {
    if (contentSearchHistoryRef.current.length === 0) {
      contentSearchHistoryRef.current = readContentSearchHistory()
    }
    const history = contentSearchHistoryRef.current
    if (history.length === 0) return

    const currentIndex = contentSearchHistoryIndexRef.current
    if (currentIndex === -1) {
      contentSearchHistoryDraftRef.current = contentSearchQueryRef.current
    }
    const nextIndex = direction === 'older' ? (currentIndex === -1 ? 0 : Math.min(history.length - 1, currentIndex + 1)) : currentIndex === -1 ? -1 : currentIndex - 1
    contentSearchHistoryIndexRef.current = nextIndex
    const nextQuery = nextIndex === -1 ? contentSearchHistoryDraftRef.current : history[nextIndex]
    setContentSearchQuery(nextQuery) // 经 syncValue={contentSearchQuery} 回填输入框 draft
  }, [])
  const applyContentSearchScopePreset = useCallback((preset: ContentSearchScopePreset) => {
    setContentSearchScopeInput(preset.scopeInput)
    if (!preset.scopeInput) {
      setIsContentSearchAdvancedOpen(false)
    }
  }, [])
  const handleSearchInFolder = useCallback(
    (relativePath: string, nodeKind: ProjectFileNodeKind) => {
      const scopeInput = resolveTreeNodeSearchScope(relativePath, nodeKind)
      setContentSearchScopeInput(scopeInput)

      // 已在搜索视图时输入框已挂载，直接聚焦；否则借助 pendingSearchInputFocusModeRef 在视图切换渲染后聚焦。
      if (viewMode === 'search') {
        window.setTimeout(() => {
          contentSearchInputRef.current?.focus()
          contentSearchInputRef.current?.select()
        }, 0)
        return
      }
      pendingSearchInputFocusModeRef.current = 'search'
      setViewMode('search')
      if (isNarrowViewport && !isExplorerOpen) {
        setIsExplorerOpen(true)
      }
    },
    [contentSearchInputRef, isExplorerOpen, isNarrowViewport, viewMode],
  )

  const focusSearchInputByMode = useCallback(
    (mode: CodeViewMode = viewMode) => {
      const focusTarget = () => {
        const target = mode === 'search' ? contentSearchInputRef.current : fileSearchInputRef.current
        if (!target) return
        target.focus()
        target.select()
      }

      if (!isNarrowViewport && isLeftSidebarCollapsed) {
        setIsLeftSidebarCollapsed(false)
        refreshRootIfStale()
        window.setTimeout(() => {
          focusTarget()
        }, 0)
        return
      }

      if (isNarrowViewport && !isExplorerOpen) {
        setIsExplorerOpen(true)
        window.setTimeout(() => {
          focusTarget()
        }, 0)
        return
      }

      focusTarget()
    },
    [contentSearchInputRef, fileSearchInputRef, isExplorerOpen, isLeftSidebarCollapsed, isNarrowViewport, refreshRootIfStale, viewMode],
  )

  const openEditorSearchByMode = useCallback(
    (mode: EditorSearchMode = 'find') => {
      if (!activeRelativePath || !isShowingEditor) {
        focusSearchInputByMode()
        return
      }

      const trigger = () => {
        const editorHandle = editorRef.current
        if (!editorHandle) {
          focusSearchInputByMode()
          return
        }
        editorHandle.openSearch(mode)
      }

      if (isNarrowViewport && isExplorerOpen) {
        setIsExplorerOpen(false)
        window.setTimeout(trigger, 0)
        return
      }

      trigger()
    },
    [activeRelativePath, focusSearchInputByMode, isExplorerOpen, isNarrowViewport, isShowingEditor],
  )

  const toggleCodeViewMode = useCallback(() => {
    setViewMode((prev) => {
      const next = prev === 'files' ? 'search' : 'files'
      pendingSearchInputFocusModeRef.current = next === 'search' ? next : null
      return next
    })
    if (isNarrowViewport && !isExplorerOpen) {
      setIsExplorerOpen(true)
    }
  }, [isExplorerOpen, isNarrowViewport])

  // 文件名过滤输入为非受控组件，视图切换时会重挂载并显示为空；
  // 保留旧 query 会导致状态与 UI 失同步，切回 files 后文件树被
  // 残留搜索结果（可能为空）占据，观感即“文件树丢失”。
  useEffect(() => {
    if (viewMode !== 'files') return
    setFileSearchQuery('')
  }, [setFileSearchQuery, viewMode])

  useEffect(() => {
    if (pendingSearchInputFocusModeRef.current !== viewMode) return
    pendingSearchInputFocusModeRef.current = null

    const timer = window.setTimeout(() => {
      focusSearchInputByMode(viewMode)
    }, 0)

    return () => {
      window.clearTimeout(timer)
    }
  }, [focusSearchInputByMode, viewMode])

  useEffect(() => {
    if (activePane !== 'code') return
    const onFileHistoryKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      event.stopPropagation()
      void navigateFileHistory(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onFileHistoryKeyDown, true)
    return () => window.removeEventListener('keydown', onFileHistoryKeyDown, true)
  }, [activePane, navigateFileHistory])

  useEffect(() => {
    if (activePane !== 'code') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      const isGlobalSearchShortcut = key === 'f' && (event.shiftKey || event.altKey)
      if (isGlobalSearchShortcut) {
        event.preventDefault()
        focusSearchInputByMode()
        return
      }
      if (key === 'f' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        if (shouldHandleFindInPreview) {
          openPreviewSearch()
          return
        }
        openEditorSearchByMode('find')
        return
      }
      if (key === 'h' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        openEditorSearchByMode('replace')
        return
      }
      if (key !== 's') return
      event.preventDefault()
      void handleSave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePane, focusSearchInputByMode, handleSave, openEditorSearchByMode, openPreviewSearch, shouldHandleFindInPreview])

  useEffect(() => {
    if (activePane !== 'code') return
    let timer: number | null = null
    const off = window.electronAPI.onCodeFocusSearch(() => {
      if (timer != null) {
        window.clearTimeout(timer)
      }
      timer = window.setTimeout(() => {
        focusSearchInputByMode()
        timer = null
      }, 16)
    })
    return () => {
      off()
      if (timer != null) {
        window.clearTimeout(timer)
      }
    }
  }, [activePane, focusSearchInputByMode])

  useEffect(() => {
    if (activePane !== 'code') return
    return window.electronAPI.onCodeToggleViewMode(() => {
      toggleCodeViewMode()
    })
  }, [activePane, toggleCodeViewMode])

  const showExplorerPanel = isNarrowViewport ? isExplorerOpen : !isLeftSidebarCollapsed
  const showEditorPanel = !isNarrowViewport || !isExplorerOpen
  const showExplorerPanelForMode = viewMode === 'files' ? showExplorerPanel : isNarrowViewport ? true : !isLeftSidebarCollapsed
  const showEditorPanelForMode = viewMode === 'files' ? showEditorPanel : true
  const layoutGridStyle = isNarrowViewport
    ? { gridTemplateColumns: 'minmax(0, 1fr)' }
    : isLeftSidebarCollapsed
      ? { gridTemplateColumns: `${railWidth}px minmax(0, 1fr)${rightRailTrack}` }
      : leftSidebarWidth
        ? { gridTemplateColumns: `${leftSidebarWidth}px minmax(0, 1fr)${rightRailTrack}` }
        : rightRailTrack
          ? { gridTemplateColumns: `minmax(240px, 320px) minmax(0, 1fr)${rightRailTrack}` }
          : undefined
  const handleToggleTreeDirectory = useCallback(
    (relativePath: string) => {
      if (hasSearchQuery) return
      // 展开/折叠语义（remembered + 父级约束 + 逐级恢复）收敛在 hook 的 toggleDirectory。
      void toggleDirectory(relativePath)
    },
    [hasSearchQuery, toggleDirectory],
  )
  const {
    closeFolderFileSearch,
    closeFolderSearchContextMenu,
    closePendingScriptConfirm,
    confirmPendingScript,
    handleCopyTreeNodeToClipboard,
    handleCopyTreeNodeName,
    handleCopyTreeNodeRelativePath,
    handleCopyTreeNodeAbsolutePath,
    handleCopyTreeNodeRelativePathWithoutSlashes,
    handleCopyTreeNodePathWithLineNumber,
    handleCopyTreeNodeZipToClipboard,
    handleCopySelectedAbsolutePaths,
    handleCopySelectedFiles,
    handleCopySelectedNames,
    handleCopySelectedRelativePaths,
    handleCopySelectedZipToClipboard,
    handleExecuteScriptInEmbeddedTerminal,
    handleExecuteScriptInSystemTerminal,
    handleFindTreeNodeFilesByName,
    handleSearchFoldersInFolder,
    handleExcludeTreeNodeFolder,
    handleIncludeTreeNodeFolder,
    handleRemoveTreeNodeProjectExclusion,
    handleRemoveTreeNodeProjectInclusion,
    handleFolderSearchContextMenu,
    handleOpenContentSearchResult,
    handleOpenSmartEmptyFile,
    handleOpenTreeNodeFolder,
    handleOpenTreeNodeTerminal,
    handleOpenTreeNodeEmbeddedTerminal,
    handleSelectExcluded,
    handleSelectTreeFile,
    handleZipTreeNode,
    folderSearchContextMenuPayload,
    folderSearchTarget,
    isScriptConfirmBusy,
    openFileFromQuickDrawer,
    pendingScriptConfirm,
    resolveTreeNodeRunnableScript,
    transcriptDirDisplayActionLabel,
    handleToggleTranscriptDirDisplayMode,
  } = useCodeTreePathActions({
    isNarrowViewport,
    openContentSearchMatch,
    openFile,
    openExcludedEntry,
    openFileWithTreeLocate,
    projectId,
    projectPath,
    reloadTree: handleReloadTree,
    selectionScopeKey,
    setActiveContentSearchLocation,
    setIsExplorerOpen,
    transcriptDirDisplayMode: transcriptDefaultNameStyle ? 'default' : 'title',
    onToggleTranscriptDirDisplayMode: handleToggleTranscriptDefaultNameStyle,
    openEmbeddedTerminal: pageEmbeddedTerminalTarget,
  })

  // 文件树右键「存为工作集」：把选区快照的路径汇总为命名工作集并激活。
  const handleSaveAsWorkingSet = useCallback(
    (name: string, snapshot: CodeTreeContextMenuSnapshot) => {
      const paths = collectSelectionPaths(snapshot.selectedItems)
      if (paths.length === 0) {
        toast.error(t('codeWorkspace.workingSetEmptySelection'))
        return
      }
      const id = createWorkingSet(name, paths)
      if (!id) {
        toast.error(t('codeWorkspace.workingSetCreateFailed'))
        return
      }
      toast.success(t('codeWorkspace.workingSetCreated', { name, count: paths.length }))
    },
    [createWorkingSet, t],
  )

  // 工作区面板拖到左侧文件树面板：上方新建工作集，下方追加到当前激活工作集。
  const handleWorkspaceDropOntoWorkingSet = useCallback(
    (_clientX: number, _clientY: number, subZone: WorkingSetDropSubZone) => {
      const paths = collectPanelPaths(workspaceRailState.panels)
      if (paths.length === 0) {
        toast.error(t('codeWorkspace.workingSetEmptyWorkspace'))
        return
      }
      if (subZone === 'append') {
        handleAppendToWorkingSet(paths)
        return
      }
      const name = t('codeWorkspace.workingSetDefaultName', { count: paths.length })
      const id = createWorkingSet(name, paths)
      if (!id) {
        toast.error(t('codeWorkspace.workingSetCreateFailed'))
        return
      }
      toast.success(t('codeWorkspace.workingSetCreated', { name, count: paths.length }))
    },
    [createWorkingSet, handleAppendToWorkingSet, t, workspaceRailState.panels],
  )

  // 点击已激活的 chip 再次取消激活，恢复文件树显示全部。
  const handleToggleWorkingSet = useCallback(
    (id: string) => {
      setActiveWorkingSet(workingSetsState.activeId === id ? null : id)
    },
    [setActiveWorkingSet, workingSetsState.activeId],
  )

  // 折叠态文件树卡片：轨道按钮 toggle（锚点就是按钮本身），打开文件后自动收起卡片。
  const handleToggleTreeCard = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    const trigger = event.currentTarget
    setTreeCardAnchor((prev) => (prev ? null : trigger))
  }, [])
  const handleCloseTreeCard = useCallback(() => {
    setTreeCardAnchor(null)
  }, [])
  const handleExpandSidebarFromTreeCard = useCallback(() => {
    setTreeCardAnchor(null)
    handleExpandSidebar()
  }, [handleExpandSidebar])
  const handleSelectTreeFileFromTreeCard = useCallback(
    (relativePath: string, lineTarget?: FileSearchLineTarget) => {
      setTreeCardAnchor(null)
      handleSelectTreeFile(relativePath, lineTarget)
    },
    [handleSelectTreeFile],
  )

  // 19 号计划：编辑器上下文感知快捷运行——顶部运行菜单与行级 CodeLens 共享同一份动作。
  const { runActions, runAction } = useEditorRunActions({
    projectId,
    projectPath,
    activeRelativePath,
    editorValue,
  })

  useEffect(() => {
    const revealTarget = (location.state as CodeWorkspaceNavigationState | null)?.revealTarget
    if (!revealTarget) return
    if (!revealTarget.relativePath.trim()) return

    void openContentSearchMatch(revealTarget.relativePath, revealTarget.lineNumber, revealTarget.column)
    setActiveContentSearchLocation({
      relativePath: revealTarget.relativePath,
      lineNumber: revealTarget.lineNumber,
      column: revealTarget.column,
    })

    navigate(location.pathname, { replace: true, state: null })
  }, [location.pathname, location.state, navigate, openContentSearchMatch])

  const handleOpenTranscriptContentReference = useCallback((item: TranscriptFileReference) => {
    setTranscriptContentDrawer({
      transcriptId: item.transcriptId,
      referenceId: item.reference.id,
      transcriptTitle: item.transcriptTitle,
    })
  }, [])

  // 13.2/17：菜单回调适配——zipName 来自二级命名面板（留空由 hook 回退文件夹名）。
  const handleZipNodeFolderFromMenu = useCallback(
    (relativePath: string, nodeName: string, zipName?: string) => {
      void handleZipTreeNode(relativePath, nodeName, zipName)
    },
    [handleZipTreeNode],
  )

  const handleCopyNodeZipToClipboardFromMenu = useCallback(
    (relativePath: string, nodeName: string) => {
      void handleCopyTreeNodeZipToClipboard(relativePath, nodeName)
    },
    [handleCopyTreeNodeZipToClipboard],
  )

  const handleOpenTranscriptPageReference = useCallback(
    (target: TranscriptContentDrawerTarget) => {
      setTranscriptContentDrawer(null)
      void openTranscript({
        projectId,
        transcriptId: target.transcriptId,
        initialMode: 'preview',
      }).then(() => {
        openTranscriptReference(target.transcriptId, target.referenceId)
      })
      onOpenTranscript?.()
    },
    [onOpenTranscript, openTranscript, openTranscriptReference, projectId],
  )

  const handleSaveFromEditor = useCallback(() => {
    void handleSave()
  }, [handleSave])

  const handleEditorCursorPositionChange = useCallback(
    (position: { lineNumber: number; column: number }) => {
      if (!activeRelativePath) return
      setCursorPositionsByPath((prev) => {
        const current = prev[activeRelativePath]
        if (current && current.lineNumber === position.lineNumber && current.column === position.column) {
          return prev
        }

        const nextEntries = [[activeRelativePath, position], ...Object.entries(prev).filter(([pathKey]) => pathKey !== activeRelativePath)].slice(0, MAX_PROJECT_CODE_SESSION_CURSOR_POSITIONS)

        return Object.fromEntries(nextEntries)
      })
    },
    [activeRelativePath],
  )

  // Ctrl+↑/↓：仅在当前文件的搜索命中间切换（文件内环绕）；当前文件无命中时不拦截按键。
  const handleQuickMatchJump = useCallback(
    (direction: 'next' | 'previous'): boolean => {
      const file = contentSearchResult.files.find((item) => item.relativePath === activeRelativePath)
      if (!file || file.matches.length === 0) return false

      const matches = file.matches
      const activeLocationIndex = activeContentSearchLocation?.relativePath === activeRelativePath ? matches.findIndex((match) => match.lineNumber === activeContentSearchLocation.lineNumber && match.column === activeContentSearchLocation.column) : -1

      let target: ProjectFileContentMatch | undefined
      if (activeLocationIndex >= 0) {
        target = matches[(activeLocationIndex + (direction === 'next' ? 1 : -1) + matches.length) % matches.length]
      } else {
        // 无锚点：以编辑器光标行为基准，向后/向前找最近的命中（环绕）。
        const cursorLine = editorRef.current?.getPosition()?.lineNumber ?? 0
        if (direction === 'next') {
          target = matches.find((match) => match.lineNumber > cursorLine) ?? matches[0]
        } else {
          target = [...matches].reverse().find((match) => match.lineNumber < cursorLine) ?? matches[matches.length - 1]
        }
      }

      if (!target) return false
      void openContentSearchMatch(file.relativePath, target.lineNumber, target.column)
      setActiveContentSearchLocation({ relativePath: file.relativePath, lineNumber: target.lineNumber, column: target.column })
      return true
    },
    [activeContentSearchLocation, activeRelativePath, contentSearchResult.files, editorRef, openContentSearchMatch],
  )

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <CodeWorkspaceChrome
        activeRelativePath={activeRelativePath}
        activePane={activePane}
        browserPanelActive={browserPanelVisible}
        onToggleBrowserPanel={() => toggleBrowserPanel()}
        workspaceDrawerAvailable={isNarrowViewport}
        workspaceDrawerOpen={workspaceDrawerOpen}
        onToggleWorkspaceDrawer={handleToggleWorkspaceDrawer}
        discardUnsavedConfirm={discardUnsavedConfirm}
        isActiveFileFavorite={isActiveFileFavorite}
        isDirty={isDirty}
        isExplorerOpen={isExplorerOpen}
        isNarrowViewport={isNarrowViewport}
        onHandleSave={() => {
          void handleSave()
        }}
        onOpenEditorSearch={openEditorSearchByMode}
        onOpenFirstProjectLink={() => {
          if (!hasProjectDocLinks) return
          const firstDocLink = projectLinkItems.find((item) => item.kind === 'url' || item.kind === 'ssh')
          if (!firstDocLink) return
          void openUrlPopoverItem(firstDocLink)
        }}
        onPreloadPane={onPreloadPane}
        onStartAndOpenDevUrl={onStartAndOpenDevUrl}
        onOpenStartupLogs={onOpenStartupLogs}
        onOpenTranscript={onOpenTranscript}
        onOpenSessions={onOpenSessions}
        onOpenProjectLinksManager={onOpenProjectLinksManager}
        onOpenRunTasks={onOpenRunTasks}
        runTasksActive={runTasksActive}
        onRevealTerminalPanel={() => revealTerminal(projectId)}
        projectId={projectId}
        terminalPanelActive={terminalPanelActive}
        terminalRunningCount={terminalRunningCount}
        onResolveDiscardUnsavedConfirm={resolveDiscardUnsavedConfirm}
        onSetExplorerOpen={setIsExplorerOpen}
        quickFilePaths={quickDrawerFilePaths}
        quickFavorites={quickDrawerFavorites}
        quickRecents={quickDrawerRecents}
        onQuickOpenFile={openFileFromQuickDrawer}
        onQuickToggleFavorite={toggleFavoriteForPath}
        onQuickRemovePath={removePathFromQuickDrawer}
        quickFolders={quickFolders}
        onActivateQuickFolder={(folder) => {
          void activateQuickFolder(folder)
        }}
        onManageQuickFolders={() => setQuickFoldersDialogOpen(true)}
        onSwitchPane={onSwitchPane}
        onToggleFavorite={toggleFavoriteForPath}
        projectHeaderCollapsed={projectHeaderCollapsed}
        projectDevUrlActionVisible={projectDevUrlActionVisible}
        projectDevUrlPending={projectDevUrlPending}
        projectDevUrlReady={projectDevUrlReady}
        projectLinkItems={projectLinkItems}
        hasProjectDocLinks={hasProjectDocLinks}
        projectLinkTagOptions={projectLinkTagOptions}
        projectName={projectName}
        saveStatus={saveStatus}
        saveText={saveText}
        showEditorSearchActions={isShowingEditor && (activeKind === 'text' || activeKind === 'markdown' || activeKind === 'csv' || activeKind === 'html')}
        viewMode={viewMode}
      />

      <div className="min-h-0 flex-1">
        <div ref={layoutGridRef} className={`code-layout-grid relative h-full${isResizingTree ? ' is-resizing-tree' : ''}${isFlushLayout ? ' is-flush' : ''}${browserPanelDocked ? ' has-browser-panel' : ''}`} style={layoutGridStyle}>
          {!isNarrowViewport && isLeftSidebarCollapsed ? (
            <CollapsedSidebarRail expandLabel={t('codeWorkspace.expandSidebar')} onExpand={handleExpandSidebar} visible={activePane === 'code'} dropZone>
              <SidebarRailItem label={t('codeWorkspace.fileTreeCardTitle')} active={treeCardAnchor !== null} onClick={handleToggleTreeCard}>
                <Folder className="h-4 w-4" strokeWidth={1.8} />
              </SidebarRailItem>
              {activeRelativePath ? (
                <SidebarRailItem label={activeRelativePath} onClick={() => {}} className={isDirty ? 'text-[color:var(--color-warning)]' : undefined}>
                  <FileIcon className="h-4 w-4" strokeWidth={1.8} />
                </SidebarRailItem>
              ) : null}
            </CollapsedSidebarRail>
          ) : null}
          {!isNarrowViewport && isLeftSidebarCollapsed && treeCardAnchor ? (
            <CodeFileTreeCard
              anchorElement={treeCardAnchor}
              railWidth={railWidth}
              activeRelativePath={activeRelativePath}
              activeFileDirty={isDirty}
              expandedDirectories={expandedDirectories}
              scopeEntries={activeWorkingSet?.paths ?? EMPTY_WORKING_SET_PATHS}
              workingSets={workingSetsState.sets}
              activeWorkingSetId={workingSetsState.activeId}
              onToggleWorkingSet={handleToggleWorkingSet}
              onManageWorkingSets={() => setWorkingSetsDialogOpen(true)}
              projectPath={projectPath}
              selectionScopeKey={selectionScopeKey}
              tree={tree}
              onClose={handleCloseTreeCard}
              onExpandSidebar={handleExpandSidebarFromTreeCard}
              onReloadTree={handleReloadTree}
              onSelectFile={handleSelectTreeFileFromTreeCard}
              onToggleDirectory={handleToggleTreeDirectory}
              onLocateNodeFolder={locateNodeFolderInTree}
              onSearchFoldersInFolder={handleSearchFoldersInFolder}
              onExcludeNodeFolder={handleExcludeTreeNodeFolder}
              onIncludeNodeFolder={handleIncludeTreeNodeFolder}
              onRemoveNodeProjectExclusion={handleRemoveTreeNodeProjectExclusion}
              onRemoveNodeProjectInclusion={handleRemoveTreeNodeProjectInclusion}
              onOpenNodeFolder={handleOpenTreeNodeFolder}
              onOpenNodeTerminal={handleOpenTreeNodeTerminal}
              onOpenNodeTerminalEmbedded={handleOpenTreeNodeEmbeddedTerminal}
              onSearchInFolder={handleSearchInFolder}
              onCopyNodeName={handleCopyTreeNodeName}
              onCopyNodeRelativePath={handleCopyTreeNodeRelativePath}
              onCopyNodeAbsolutePath={handleCopyTreeNodeAbsolutePath}
              onCopyNodeRelativePathWithoutSlashes={handleCopyTreeNodeRelativePathWithoutSlashes}
              onCopyNodePathWithLineNumber={handleCopyTreeNodePathWithLineNumber}
              onCopyNodeToClipboard={handleCopyTreeNodeToClipboard}
              onZipNodeFolder={handleZipNodeFolderFromMenu}
              onCopyNodeZipToClipboard={handleCopyNodeZipToClipboardFromMenu}
              onRunNodeScriptInSystemTerminal={handleExecuteScriptInSystemTerminal}
              onRunNodeScriptInEmbeddedTerminal={handleExecuteScriptInEmbeddedTerminal}
              onResolveNodeRunnableScript={resolveTreeNodeRunnableScript}
              onFindNodeFilesByName={handleFindTreeNodeFilesByName}
              onCopySelectedRelativePaths={handleCopySelectedRelativePaths}
              onCopySelectedAbsolutePaths={handleCopySelectedAbsolutePaths}
              onCopySelectedNames={handleCopySelectedNames}
              onCopySelectedFiles={handleCopySelectedFiles}
              onCopySelectedZipToClipboard={handleCopySelectedZipToClipboard}
              displayLabelByPath={transcriptDisplayLabelByPath}
              transcriptDirDisplayActionLabel={transcriptDirDisplayActionLabel}
              onTranscriptDirDisplayToggle={handleToggleTranscriptDirDisplayMode}
            />
          ) : null}
          {showExplorerPanelForMode && (
            <div className="relative flex h-full min-h-0">
              <CodeWorkspaceSidebar
                activeContentSearchLocation={activeContentSearchLocation}
                activeContentSearchScopeKey={activeContentSearchScopeKey}
                activeContentSearchScopeLabel={activeContentSearchScopeLabel}
                activeRelativePath={activeRelativePath}
                activeFileDirty={isDirty}
                contentSearchCaseSensitive={contentSearchCaseSensitive}
                contentSearchError={contentSearchError}
                contentSearchInputRef={contentSearchInputRef}
                contentSearchQuery={contentSearchQuery}
                contentSearchResult={contentSearchResult}
                contentSearchScopeGlobs={contentSearchScopeGlobs}
                contentSearchScopeInput={contentSearchScopeInput}
                contentSearchScopePresets={contentSearchScopePresets}
                contentSearchScopeSummary={contentSearchScopeSummary}
                expandedDirectories={expandedDirectories}
                fileSearchError={fileSearchError}
                fileSearchInputRef={fileSearchInputRef}
                fileSearchLineTarget={fileSearchLineTarget}
                hasContentSearchScope={hasContentSearchScope}
                hasSearchQuery={hasSearchQuery}
                isContentSearchAdvancedOpen={isContentSearchAdvancedOpen}
                isSearchingContent={isSearchingContent}
                isSearchingFiles={isSearchingFiles}
                locateRequestToken={locateRequestToken}
                locateFolderRequest={locateFolderRequest}
                onLocateNodeFolder={locateNodeFolderInTree}
                onSearchFoldersInFolder={handleSearchFoldersInFolder}
                onExcludeNodeFolder={handleExcludeTreeNodeFolder}
                onIncludeNodeFolder={handleIncludeTreeNodeFolder}
                onRemoveNodeProjectExclusion={handleRemoveTreeNodeProjectExclusion}
                onRemoveNodeProjectInclusion={handleRemoveTreeNodeProjectInclusion}
                onApplyContentSearchScopePreset={applyContentSearchScopePreset}
                onChangeContentSearchQuery={handleContentSearchQueryChange}
                onCommitContentSearchQuery={commitContentSearchQuery}
                onContentSearchHistoryNavigate={cycleContentSearchHistory}
                onChangeFileSearchQuery={handleFileSearchQueryChange}
                onCopyTreeNodeName={handleCopyTreeNodeName}
                onCopyTreeNodeRelativePath={handleCopyTreeNodeRelativePath}
                onCopyTreeNodeAbsolutePath={handleCopyTreeNodeAbsolutePath}
                onCopyTreeNodeRelativePathWithoutSlashes={handleCopyTreeNodeRelativePathWithoutSlashes}
                onCopyTreeNodePathWithLineNumber={handleCopyTreeNodePathWithLineNumber}
                onCopyTreeNodeToClipboard={handleCopyTreeNodeToClipboard}
                onZipTreeNodeFolder={handleZipNodeFolderFromMenu}
                onCopyTreeNodeZipToClipboard={handleCopyNodeZipToClipboardFromMenu}
                onRunTreeNodeScriptInSystemTerminal={handleExecuteScriptInSystemTerminal}
                onRunTreeNodeScriptInEmbeddedTerminal={handleExecuteScriptInEmbeddedTerminal}
                onResolveTreeNodeRunnableScript={resolveTreeNodeRunnableScript}
                onFindTreeNodeFilesByName={handleFindTreeNodeFilesByName}
                onOpenContentSearchResult={handleOpenContentSearchResult}
                onOpenTreeNodeFolder={handleOpenTreeNodeFolder}
                onOpenTreeNodeTerminal={handleOpenTreeNodeTerminal}
                onOpenTreeNodeEmbeddedTerminal={handleOpenTreeNodeEmbeddedTerminal}
                onSearchInTreeNodeFolder={handleSearchInFolder}
                onReloadTree={handleReloadTree}
                onSelectTreeFile={handleSelectTreeFile}
                onSelectExcluded={handleSelectExcluded}
                onSetContentSearchAdvancedOpen={setIsContentSearchAdvancedOpen}
                onSetContentSearchCaseSensitive={setContentSearchCaseSensitive}
                onSetContentSearchScopeInput={setContentSearchScopeInput}
                onToggleTreeDirectory={handleToggleTreeDirectory}
                onLocateFileInTree={locateFileInTree}
                selectionScopeKey={selectionScopeKey}
                projectPath={projectPath}
                onCopySelectedRelativePaths={handleCopySelectedRelativePaths}
                onCopySelectedAbsolutePaths={handleCopySelectedAbsolutePaths}
                onCopySelectedNames={handleCopySelectedNames}
                onCopySelectedFiles={handleCopySelectedFiles}
                onCopySelectedZipToClipboard={handleCopySelectedZipToClipboard}
                onSaveAsWorkingSet={handleSaveAsWorkingSet}
                scopeEntries={activeWorkingSet?.paths ?? EMPTY_WORKING_SET_PATHS}
                workingSets={workingSetsState.sets}
                activeWorkingSetId={workingSetsState.activeId}
                onToggleWorkingSet={handleToggleWorkingSet}
                onManageWorkingSets={() => setWorkingSetsDialogOpen(true)}
                displayLabelByPath={transcriptDisplayLabelByPath}
                transcriptDirDisplayActionLabel={transcriptDirDisplayActionLabel}
                onTranscriptDirDisplayToggle={handleToggleTranscriptDirDisplayMode}
                tree={tree}
                treeNodesForView={treeNodesForView}
                viewMode={viewMode}
                onSetViewMode={setViewMode}
              />
              {!isNarrowViewport &&
                (isFlushLayout ? (
                  <div className="absolute inset-y-0 right-0 z-20 flex">
                    <SidebarEdgeDivider isResizing={isResizingTree} onToggleCollapsed={() => setIsLeftSidebarCollapsed(true)} onStartResize={startTreeResize} />
                  </div>
                ) : (
                  <SidebarRailButton
                    side="left"
                    collapsed={false}
                    onClick={() => setIsLeftSidebarCollapsed(true)}
                    onLongPress={startTreeResize}
                    resizing={isResizingTree}
                    longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                    className="absolute -right-5 top-1/2 z-20 -translate-y-1/2"
                    ariaLabel={t('codeWorkspace.collapseSidebar')}
                  />
                ))}
            </div>
          )}

          {showEditorPanelForMode && (
            <section className="code-editor-panel surface-card">
              <CodeWorkspaceEditorPane
                activeLanguage={activeLanguage}
                activeRelativePath={activeRelativePath}
                binarySourceUrl={binarySourceUrl}
                binaryPdfBytes={binaryPdfBytes}
                closeCodePreview={closeCodePreview}
                closeStructuredPreview={closeStructuredPreview}
                codePreview={codePreview}
                editorRef={editorRef}
                editorValue={editorValue}
                runActions={runActions}
                onRunAction={runAction}
                effectiveMarkdownPreviewMode={effectiveMarkdownPreviewMode}
                excludedNodeKind={activeFile?.excludedNodeKind ?? 'file'}
                excludedBy={activeFile?.excludedBy ?? null}
                fileKind={activeKind}
                fileMtimeMs={activeFile?.mtimeMs ?? null}
                fileSize={activeFileSize}
                fileUnsupportedReason={activeFile?.unsupportedReason ?? null}
                handlePasteImage={handlePasteImage}
                isInitialRestoring={isInitialRestoring}
                isMdcFile={isMdcFile}
                isMarkdownFile={isMarkdownFile}
                isNarrowViewport={isNarrowViewport}
                isReading={isReading}
                isMarkdownPreviewStale={isMarkdownPreviewStale}
                markdownComponents={markdownComponents}
                markdownPreviewContent={markdownPreviewContent}
                monacoTheme={monacoTheme}
                onCaptureCurrentModeScroll={captureCurrentModeScroll}
                onChangeEditorValue={setEditorValue}
                onClosePreviewSearch={closePreviewSearch}
                onEditorScrollStateChange={handleEditorScrollStateChange}
                onFocusSearch={focusSearchInputByMode}
                onQuickMatchJump={handleQuickMatchJump}
                onGoToNextPreviewSearchMatch={goToNextPreviewSearchMatch}
                onGoToPreviousPreviewSearchMatch={goToPreviousPreviewSearchMatch}
                onHandleSave={handleSaveFromEditor}
                onPreviewScroll={handlePreviewScroll}
                onSetActivePreviewSearchMatchIndex={setActivePreviewSearchMatchIndex}
                onCyclePreviewSearchHistory={cyclePreviewSearchHistory}
                onSetCursorPosition={handleEditorCursorPositionChange}
                onSetMarkdownPreviewMode={setMarkdownPreviewMode}
                onSetPreviewSearchQuery={setPreviewSearchQuery}
                onOpenSmartEmptyFile={handleOpenSmartEmptyFile}
                onOpenTranscriptContentReference={handleOpenTranscriptContentReference}
                onOpenFileInWorkspace={transcriptRendered ? transcriptProjectLinkClick : handleOpenMarkdownLinkInWorkspace}
                onOpenFileInWorkspaceReplaceLast={transcriptRendered ? transcriptProjectLinkClick : handleOpenMarkdownLinkInWorkspaceReplaceLast}
                onOpenFileInContentArea={handleMarkdownProjectFileLinkClick}
                transcriptRenderMode={transcriptRenderMode}
                onToggleTranscriptRenderMode={toggleTranscriptRenderMode}
                onOpenFile={openFileWithTreeLocate}
                onOpenFileAtLine={openContentSearchMatch}
                onRequestProjectContextMenu={onRequestProjectContextMenu}
                parsedMarkdownDoc={parsedMarkdownDoc}
                previewRootRef={previewScrollRef}
                previewScrollRef={previewScrollRef}
                previewSearchInputRef={previewSearchInputRef}
                previewSearchMatches={previewSearchMatches}
                previewSearchQuery={previewSearchQuery}
                previewSearchVisible={previewSearchVisible}
                previewSearchMatchIndex={activePreviewSearchMatchIndex}
                projectId={projectId}
                projectPath={projectPath}
                structuredPreview={structuredPreview}
                structuredPreviewComponents={structuredPreviewComponents}
                smartEmptyFiles={smartEmptyFiles}
                transcriptReferences={activeTranscriptReferences}
                viewMode={viewMode}
              />
            </section>
          )}

          {!isNarrowViewport && (workspaceRailDockVisible || browserPanelDocked) ? (
            <div className={`code-right-rail${workspaceRailDockVisible ? ' has-workspace' : ''}${browserPanelDocked ? ' has-browser' : ''}`} style={{ gap: workspaceRailDockVisible && browserPanelDocked ? componentGapDistance : undefined }}>
              {workspaceRailDockVisible ? (
                <CodeWorkspaceRail
                  state={workspaceRailState}
                  variant="dock"
                  projectId={projectId}
                  projectPath={projectPath}
                  displayLabelByPath={transcriptDisplayLabelByPath}
                  transcriptDirDisplayMode={transcriptDefaultNameStyle ? 'default' : 'title'}
                  onToggleTranscriptDirDisplayMode={handleToggleTranscriptDefaultNameStyle}
                  panelAreaRef={workspacePanelAreaRef}
                  panelRevealLines={workspacePanelRevealLines}
                  onMovePanel={moveWorkspacePanel}
                  onExternalDrop={handleWorkspaceDropOntoWorkingSet}
                  onRemovePanel={removeWorkspacePanel}
                  onSetTerminalProcessKey={setTerminalPanelProcessKey}
                  openEmbeddedTerminal={pageEmbeddedTerminalTarget}
                  onSetSplitRatio={setWorkspaceSplitRatio}
                  onSetWorkspaceWidth={setWorkspaceRailWidth}
                  onToggleCollapse={() => setWorkspaceCollapsed(true)}
                  getMaxWorkspaceWidth={getMaxWorkspaceWidth}
                  onRevealFolder={handleRevealWorkspaceFile}
                  onOpenInCodePage={handleOpenWorkspaceFileInCodePage}
                  onOpenFileInWorkspace={handleOpenWorkspacePanelLink}
                  onOpenFileInWorkspaceReplaceLast={handleOpenWorkspacePanelLinkReplaceLast}
                  onOpenTranscriptReference={handleOpenTranscriptReferenceTarget}
                />
              ) : null}
              {browserPanelDocked ? <div ref={browserPanelDockSlotRef} className="browser-panel-dock-slot is-flex-track" style={{ width: browserPanelDockWidth }} aria-hidden="true" /> : null}
            </div>
          ) : null}
          {isNarrowViewport ? (
            <div className={`code-workspace-drawer-layer${workspaceDrawerOpen ? ' is-open' : ''}`} aria-hidden={!workspaceDrawerOpen} data-workspace-hidden={workspaceDrawerOpen ? undefined : 'true'}>
              <button type="button" className="code-workspace-drawer-backdrop" aria-label={t('codeWorkspace.workspaceTitle')} tabIndex={workspaceDrawerOpen ? 0 : -1} onClick={() => setWorkspaceDrawerOpen(false)} />
              <aside className="code-workspace-drawer" aria-label={t('codeWorkspace.workspaceTitle')} aria-hidden={!workspaceDrawerOpen}>
                <header className="code-workspace-drawer-header">
                  <span className="code-workspace-drawer-title">{t('codeWorkspace.workspaceTitle')}</span>
                  <button type="button" className="code-workspace-panel-icon-btn" aria-label={t('common.close')} onClick={() => setWorkspaceDrawerOpen(false)}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </header>
                <div className="min-h-0 flex-1">
                  <CodeWorkspaceRail
                    state={workspaceRailState}
                    variant="drawer"
                    projectId={projectId}
                    projectPath={projectPath}
                    displayLabelByPath={transcriptDisplayLabelByPath}
                    transcriptDirDisplayMode={transcriptDefaultNameStyle ? 'default' : 'title'}
                    onToggleTranscriptDirDisplayMode={handleToggleTranscriptDefaultNameStyle}
                    panelAreaRef={workspacePanelAreaRef}
                    panelRevealLines={workspacePanelRevealLines}
                    onMovePanel={moveWorkspacePanel}
                    onExternalDrop={handleWorkspaceDropOntoWorkingSet}
                    onRemovePanel={removeWorkspacePanel}
                    onSetTerminalProcessKey={setTerminalPanelProcessKey}
                    openEmbeddedTerminal={pageEmbeddedTerminalTarget}
                    onSetSplitRatio={setWorkspaceSplitRatio}
                    onSetWorkspaceWidth={setWorkspaceRailWidth}
                    getMaxWorkspaceWidth={getMaxWorkspaceWidth}
                    onRevealFolder={handleRevealWorkspaceFile}
                    onOpenInCodePage={handleOpenWorkspaceFileInCodePage}
                    onOpenFileInWorkspace={handleOpenWorkspacePanelLink}
                    onOpenTranscriptReference={handleOpenTranscriptReferenceTarget}
                  />
                </div>
              </aside>
            </div>
          ) : null}
          {!isNarrowViewport ? (
            <div className="absolute top-1/2 z-20 flex -translate-y-1/2 flex-col gap-2" style={{ right: browserPanelDocked ? browserPanelDockWidth : 0 }}>
              <Tooltip content={t('codeWorkspace.terminalPanelEntry')} side="left">
                <button
                  type="button"
                  onClick={handleOpenTerminalPanelEntry}
                  aria-label={t('codeWorkspace.terminalPanelEntry')}
                  className={`inline-flex h-12 w-5 items-center justify-center rounded-l-[10px] bg-[color:var(--color-card)] shadow-[0_3px_12px_rgba(15,23,42,0.10)] backdrop-blur-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-primary)]/40 ${
                    hasTerminalWorkspacePanel ? 'text-primary' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'
                  }`}
                >
                  <SquareTerminal className="h-[13px] w-[13px]" strokeWidth={1.8} />
                </button>
              </Tooltip>
              {workspaceRailCollapsed ? (
                <Tooltip content={t('codeWorkspace.workspaceTitle')} side="left">
                  <button
                    type="button"
                    onClick={() => setWorkspaceCollapsed(false)}
                    aria-label={t('codeWorkspace.workspaceTitle')}
                    className="inline-flex h-12 w-5 items-center justify-center rounded-l-[10px] bg-[color:var(--color-card)] text-[color:var(--color-muted-foreground)] shadow-[0_3px_12px_rgba(15,23,42,0.10)] backdrop-blur-md transition-colors hover:text-[color:var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-primary)]/40"
                  >
                    <PanelRight className="h-[13px] w-[13px]" strokeWidth={1.8} />
                  </button>
                </Tooltip>
              ) : null}
              {!browserPanelVisible ? (
                <Tooltip content={`${t('codeWorkspace.browserPanelTitle')} (Ctrl+B)`} side="left">
                  <button
                    type="button"
                    onClick={() => toggleBrowserPanel()}
                    aria-label={t('codeWorkspace.browserPanelTitle')}
                    className="inline-flex h-12 w-5 items-center justify-center rounded-l-[10px] bg-[color:var(--color-card)] text-[color:var(--color-muted-foreground)] shadow-[0_3px_12px_rgba(15,23,42,0.10)] backdrop-blur-md transition-colors hover:text-[color:var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-primary)]/40"
                  >
                    <Globe className="h-[13px] w-[13px]" strokeWidth={1.8} />
                  </button>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      <CodeWorkspaceDropOverlay state={workspaceHtml5Overlay} />
      <TranscriptContentDrawer
        open={Boolean(transcriptContentDrawer)}
        target={transcriptContentDrawer}
        projectId={projectId}
        projectPath={projectPath}
        onClose={() => setTranscriptContentDrawer(null)}
        onOpenInTranscriptPage={handleOpenTranscriptPageReference}
        onOpenInCodeWorkspace={handleOpenReferenceInCodeWorkspace}
      />
      {folderSearchTarget && (
        <FolderFileSearchPopover
          x={folderSearchTarget.payload.x}
          y={folderSearchTarget.payload.y}
          folderRelativePath={folderSearchTarget.payload.relativePath}
          folderName={folderSearchTarget.payload.nodeName}
          projectPath={projectPath}
          searchKind={folderSearchTarget.searchKind}
          onSelectResult={(node) => {
            // 文件结果：打开并定位；文件夹结果（17 搜索文件夹）：树内 reveal 该目录。
            if (node.kind === 'directory') {
              void revealDirectoryInTree(node.relativePath)
            } else {
              void openFileWithTreeLocate(node.relativePath)
            }
          }}
          onContextMenu={handleFolderSearchContextMenu}
          onClose={closeFolderFileSearch}
        />
      )}
      {folderSearchContextMenuPayload && (
        <CodeTreeContextMenu
          x={folderSearchContextMenuPayload.x}
          y={folderSearchContextMenuPayload.y}
          relativePath={folderSearchContextMenuPayload.relativePath}
          nodeName={folderSearchContextMenuPayload.nodeName}
          nodeKind={folderSearchContextMenuPayload.nodeKind}
          onOpenFolder={() => handleOpenTreeNodeFolder(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeKind)}
          onOpenTerminal={() => handleOpenTreeNodeTerminal(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeKind)}
          onOpenTerminalEmbedded={() => handleOpenTreeNodeEmbeddedTerminal(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeKind)}
          onSearchInFolder={() => handleSearchInFolder(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeKind)}
          onCopyName={() => handleCopyTreeNodeName(folderSearchContextMenuPayload.nodeName)}
          onCopyRelativePath={() => handleCopyTreeNodeRelativePath(folderSearchContextMenuPayload.relativePath)}
          onCopyAbsolutePath={() => handleCopyTreeNodeAbsolutePath(folderSearchContextMenuPayload.relativePath)}
          onCopyRelativePathWithoutSlashes={() => handleCopyTreeNodeRelativePathWithoutSlashes(folderSearchContextMenuPayload.relativePath)}
          onCopyFileToClipboard={() => void handleCopyTreeNodeToClipboard(folderSearchContextMenuPayload.relativePath)}
          onZipFolder={(zipName) => handleZipNodeFolderFromMenu(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeName, zipName)}
          onCopyZipToClipboard={() => handleCopyNodeZipToClipboardFromMenu(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeName)}
          onRunScriptInSystemTerminal={() => handleExecuteScriptInSystemTerminal(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeKind)}
          onRunScriptInEmbeddedTerminal={() => handleExecuteScriptInEmbeddedTerminal(folderSearchContextMenuPayload.relativePath, folderSearchContextMenuPayload.nodeKind)}
          resolveRunnableScript={resolveTreeNodeRunnableScript}
          onClose={closeFolderSearchContextMenu}
        />
      )}
      <ConfirmDialog
        open={Boolean(pendingScriptConfirm)}
        onClose={closePendingScriptConfirm}
        onConfirm={() => confirmPendingScript()}
        ariaLabel={t('codeFileTree.scriptConfirmTitle')}
        title={t('codeFileTree.scriptConfirmTitle')}
        description={t('codeFileTree.scriptConfirmDescription')}
        confirmLabel={t('codeFileTree.sectionRun')}
        busy={isScriptConfirmBusy}
        widthClassName="max-w-[420px]"
      />
      {quickFoldersDialogOpen && <ProjectQuickFoldersDialog open projectId={projectId} projectPath={projectPath} folders={quickFolders} treeNodes={tree.nodes} extraPaths={tree.knownFilePaths} onSave={setProjectQuickFolders} onClose={() => setQuickFoldersDialogOpen(false)} />}
      {workingSetsDialogOpen && <WorkingSetsDialog open sets={workingSetsState.sets} treeNodes={tree.nodes} extraPaths={tree.knownFilePaths} projectPath={projectPath} onSave={saveWorkingSets} onClose={() => setWorkingSetsDialogOpen(false)} />}
    </div>
  )
}
