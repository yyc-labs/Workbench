import { type CSSProperties, type ReactNode, type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { CodeWorkspaceDropOverlay } from './CodeWorkspaceDropOverlay'
import { CodeWorkspacePanelItem } from './CodeWorkspacePanelItem'
import { CodeWorkspaceSnapshotPanelItem } from './CodeWorkspaceSnapshotPanelItem'
import { CodeWorkspaceTerminalPanelItem } from './CodeWorkspaceTerminalPanelItem'
import { useWorkspacePanelPointerDrag, type WorkingSetDropSubZone } from './code.workspaceRailDrag'
import { CODE_WORKSPACE_MIN_PANEL_SIZE, type CodeWorkspaceRailState, clampSplitRatioForContainer, computeWorkspaceLayoutGeometry, type DropRectLike, getLayoutMinHeight, getLayoutMinWidth, type WorkspaceDropZone, type WorkspaceLayoutNode } from './code.workspaceRailModel'
import type { TranscriptContentDrawerTarget } from './TranscriptContentDrawer'
import type { EmbeddedTerminalTarget } from './useCodeTreePathActions'

type CodeWorkspaceRailProps = {
  state: CodeWorkspaceRailState
  variant?: 'dock' | 'drawer'
  projectId: string
  projectPath: string
  displayLabelByPath?: ReadonlyMap<string, string>
  transcriptDirDisplayMode?: 'title' | 'default'
  onToggleTranscriptDirDisplayMode?: () => void
  panelAreaRef: RefObject<HTMLDivElement>
  panelRevealLines?: Record<string, { line: number; token: number }>
  onMovePanel: (panelId: string, targetPanelId: string, zone: WorkspaceDropZone) => void
  /** 面板拖到左侧文件树工作集落点时触发：create=新建工作集，append=追加到当前激活工作集。 */
  onExternalDrop?: (clientX: number, clientY: number, subZone: WorkingSetDropSubZone) => void
  onRemovePanel: (panelId: string) => void
  onSetTerminalProcessKey?: (panelId: string, processKey: string | null) => void
  /** 工作区面板内右键「在内置终端中打开」/脚本运行接管到页内终端面板。 */
  openEmbeddedTerminal?: EmbeddedTerminalTarget
  onSetSplitRatio: (splitId: string, ratio: number) => void
  onSetWorkspaceWidth: (width: number) => void
  /** 双击拖拽区折叠/展开工作区（折叠态下 rail 不渲染，由页面按钮恢复）。 */
  onToggleCollapse?: () => void
  getMaxWorkspaceWidth: (minWidth: number) => number
  onRevealFolder: (relativePath: string) => void
  onOpenInCodePage: (relativePath: string, line?: number) => void
  onOpenFileInWorkspace?: (relativePath: string, line?: number) => void
  onOpenFileInWorkspaceReplaceLast?: (relativePath: string, line?: number) => void
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
}

type WorkspaceSplitDividerProps = {
  splitId: string
  direction: 'horizontal' | 'vertical'
  firstNode: WorkspaceLayoutNode
  secondNode: WorkspaceLayoutNode
  style?: CSSProperties
  onSetRatio: (splitId: string, ratio: number) => void
}

function rectStyle(rect: DropRectLike): CSSProperties {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function WorkspaceSplitDivider({ splitId, direction, firstNode, secondNode, style, onSetRatio }: WorkspaceSplitDividerProps) {
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(
    () => () => {
      cleanupRef.current?.()
    },
    [],
  )

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || cleanupRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const divider = event.currentTarget
    const splitElement = divider.parentElement
    if (!splitElement) return
    const splitRect = splitElement.getBoundingClientRect()
    const dividerRect = divider.getBoundingClientRect()
    const dividerSize = direction === 'horizontal' ? dividerRect.width : dividerRect.height
    const containerSize = Math.max(0, (direction === 'horizontal' ? splitRect.width : splitRect.height) - dividerSize)
    const firstMin = direction === 'horizontal' ? getLayoutMinWidth(firstNode) : getLayoutMinHeight(firstNode)
    const secondMin = direction === 'horizontal' ? getLayoutMinWidth(secondNode) : getLayoutMinHeight(secondNode)
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = direction === 'horizontal' ? 'col-resize' : 'row-resize'
    document.body.style.userSelect = 'none'

    const handleMove = (moveEvent: PointerEvent) => {
      if (containerSize <= 0) return
      const position = direction === 'horizontal' ? moveEvent.clientX - splitRect.left - dividerSize / 2 : moveEvent.clientY - splitRect.top - dividerSize / 2
      const rawRatio = position / containerSize
      onSetRatio(splitId, clampSplitRatioForContainer(rawRatio, firstMin, secondMin, containerSize))
    }
    const finish = () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
      window.removeEventListener('keydown', handleKey)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      cleanupRef.current = null
    }
    const handleKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') finish()
    }
    cleanupRef.current = finish
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
    window.addEventListener('keydown', handleKey)
  }

  return <div className={`code-workspace-split-divider is-${direction}`} style={style} aria-hidden="true" onPointerDown={handlePointerDown} />
}

export function CodeWorkspaceRail({
  state,
  variant = 'dock',
  projectId,
  projectPath,
  displayLabelByPath,
  transcriptDirDisplayMode,
  onToggleTranscriptDirDisplayMode,
  panelAreaRef,
  panelRevealLines,
  onMovePanel,
  onExternalDrop,
  onRemovePanel,
  onSetTerminalProcessKey,
  openEmbeddedTerminal,
  onSetSplitRatio,
  onSetWorkspaceWidth,
  onToggleCollapse,
  getMaxWorkspaceWidth,
  onRevealFolder,
  onOpenInCodePage,
  onOpenFileInWorkspace,
  onOpenFileInWorkspaceReplaceLast,
  onOpenTranscriptReference,
}: CodeWorkspaceRailProps) {
  const { t } = useI18n()
  const [isResizingWidth, setIsResizingWidth] = useState(false)
  const widthResizeCleanupRef = useRef<(() => void) | null>(null)
  const pointerDrag = useWorkspacePanelPointerDrag(onMovePanel, onExternalDrop)
  const panelById = useMemo(() => new Map(state.panels.map((panel) => [panel.id, panel])), [state.panels])
  const occupiedTerminalKeys = useMemo(() => new Set(state.panels.flatMap((panel) => (panel.kind === 'terminal' && panel.processKey ? [panel.processKey] : []))), [state.panels])
  const handleSetTerminalProcessKey = useCallback((panelId: string, processKey: string | null) => onSetTerminalProcessKey?.(panelId, processKey), [onSetTerminalProcessKey])
  const layoutMinWidth = Math.max(CODE_WORKSPACE_MIN_PANEL_SIZE, getLayoutMinWidth(state.layout))

  useEffect(
    () => () => {
      widthResizeCleanupRef.current?.()
    },
    [],
  )

  const handleStartWidthResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // 双击的第二次 pointerdown 交给 onDoubleClick 折叠，不启动拖宽。
      if (event.button !== 0 || event.detail > 1 || widthResizeCleanupRef.current) return
      event.preventDefault()
      event.stopPropagation()
      const startX = event.clientX
      const startWidth = state.workspaceWidth
      const minWidth = layoutMinWidth
      const maxWidth = Math.max(minWidth, getMaxWorkspaceWidth(minWidth))
      const previousCursor = document.body.style.cursor
      const previousUserSelect = document.body.style.userSelect
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      setIsResizingWidth(true)

      const handleMove = (moveEvent: PointerEvent) => {
        const nextWidth = Math.min(maxWidth, Math.max(minWidth, Math.round(startWidth + (startX - moveEvent.clientX))))
        onSetWorkspaceWidth(nextWidth)
      }
      const finish = () => {
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        window.removeEventListener('blur', finish)
        window.removeEventListener('keydown', handleKey)
        document.body.style.cursor = previousCursor
        document.body.style.userSelect = previousUserSelect
        widthResizeCleanupRef.current = null
        setIsResizingWidth(false)
      }
      const handleKey = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') finish()
      }
      widthResizeCleanupRef.current = finish
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
      window.addEventListener('blur', finish)
      window.addEventListener('keydown', handleKey)
    },
    [getMaxWorkspaceWidth, layoutMinWidth, onSetWorkspaceWidth, state.workspaceWidth],
  )

  const areaElementRef = useRef<HTMLDivElement | null>(null)
  const setAreaRef = useCallback(
    (node: HTMLDivElement | null) => {
      areaElementRef.current = node
      ;(panelAreaRef as { current: HTMLDivElement | null }).current = node
    },
    [panelAreaRef],
  )
  const [areaSize, setAreaSize] = useState<{ width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const element = areaElementRef.current
    if (!element) return
    const sync = () => {
      const width = element.clientWidth
      const height = element.clientHeight
      setAreaSize((prev) => (prev && Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5 ? prev : { width, height }))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', sync)
      return () => window.removeEventListener('resize', sync)
    }
    const observer = new ResizeObserver(sync)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const geometry = useMemo(() => (state.layout && areaSize ? computeWorkspaceLayoutGeometry(state.layout, { left: 0, top: 0, width: areaSize.width, height: areaSize.height }) : null), [state.layout, areaSize])

  const renderPanelContent = (panel: NonNullable<ReturnType<typeof panelById.get>>): ReactNode => {
    if (panel.kind === 'terminal') {
      return <CodeWorkspaceTerminalPanelItem panel={panel} projectId={projectId} projectPath={projectPath} isDragging={pointerDrag.draggingPanelId === panel.id} onStartDrag={pointerDrag.startPanelDrag} onClose={onRemovePanel} onSetProcessKey={handleSetTerminalProcessKey} occupiedKeys={occupiedTerminalKeys} />
    }
    if (panel.kind === 'snapshot') {
      return <CodeWorkspaceSnapshotPanelItem panel={panel} projectId={projectId} projectPath={projectPath} isDragging={pointerDrag.draggingPanelId === panel.id} onStartDrag={pointerDrag.startPanelDrag} onClose={onRemovePanel} onOpenInCodePage={onOpenInCodePage} />
    }
    return (
      <CodeWorkspacePanelItem
        panel={panel}
        projectId={projectId}
        projectPath={projectPath}
        displayLabelByPath={displayLabelByPath}
        transcriptDirDisplayMode={transcriptDirDisplayMode}
        onToggleTranscriptDirDisplayMode={onToggleTranscriptDirDisplayMode}
        isDragging={pointerDrag.draggingPanelId === panel.id}
        onStartDrag={pointerDrag.startPanelDrag}
        onClose={onRemovePanel}
        onRevealFolder={onRevealFolder}
        onOpenInCodePage={onOpenInCodePage}
        onOpenFileInWorkspace={onOpenFileInWorkspace}
        onOpenFileInWorkspaceReplaceLast={onOpenFileInWorkspaceReplaceLast}
        onOpenTranscriptReference={onOpenTranscriptReference}
        openEmbeddedTerminal={openEmbeddedTerminal}
        revealLine={panelRevealLines?.[panel.id] ?? null}
      />
    )
  }

  return (
    <section className={`code-workspace-rail code-workspace-rail--${variant}${isResizingWidth ? ' is-resizing' : ''}`}>
      {variant === 'dock' ? <div className="code-workspace-rail-resize" aria-hidden="true" onPointerDown={handleStartWidthResize} onDoubleClick={onToggleCollapse} /> : null}
      <div ref={setAreaRef} className="code-workspace-rail-body code-workspace-rail-body--geometry">
        {geometry ? (
          <>
            {geometry.dividers.map((divider) => (
              <div key={divider.splitId} className="code-workspace-split-frame" style={rectStyle(divider.frame)}>
                <WorkspaceSplitDivider splitId={divider.splitId} direction={divider.direction} firstNode={divider.firstNode} secondNode={divider.secondNode} style={rectStyle(divider.divider)} onSetRatio={onSetSplitRatio} />
              </div>
            ))}
            {geometry.leaves.map(({ panelId, rect }) => {
              const panel = panelById.get(panelId)
              if (!panel) return null
              return (
                <div key={panelId} className="code-workspace-leaf" style={rectStyle(rect)}>
                  {renderPanelContent(panel)}
                </div>
              )
            })}
          </>
        ) : state.layout ? null : (
          <div className="code-workspace-rail-empty">
            <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.workspaceEmptyHint')}</p>
          </div>
        )}
      </div>
      <CodeWorkspaceDropOverlay state={pointerDrag.overlayState} />
    </section>
  )
}
