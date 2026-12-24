import { ArrowLeft, File as FileIcon, Folder, X } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useCallback, useRef, useState } from 'react'
import { FolderFilesPanel } from '../../components/project-files/FolderFilesPanel'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import type { CodeWorkspacePanel } from './code.workspaceRailModel'
import type { TranscriptContentDrawerTarget } from './TranscriptContentDrawer'
import type { EmbeddedTerminalTarget } from './useCodeTreePathActions'
import { WorkspaceFileEditor, type WorkspaceFileEditorHandle, type WorkspaceFileSaveState } from './WorkspaceFileEditor'
import { WorkspaceFileSaveIndicator } from './WorkspaceFileSaveIndicator'

type WorkspaceFileOrFolderPanel = Extract<CodeWorkspacePanel, { kind: 'file' | 'folder' }>

type CodeWorkspacePanelItemProps = {
  panel: WorkspaceFileOrFolderPanel
  projectId: string
  projectPath: string
  displayLabelByPath?: ReadonlyMap<string, string>
  transcriptDirDisplayMode?: 'title' | 'default'
  onToggleTranscriptDirDisplayMode?: () => void
  isDragging?: boolean
  onStartDrag: (event: ReactPointerEvent<HTMLElement>, panelId: string) => void
  onClose: (panelId: string) => void
  onRevealFolder: (relativePath: string) => void
  onOpenInCodePage: (relativePath: string, line?: number) => void
  onOpenFileInWorkspace?: (relativePath: string, line?: number) => void
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
  openEmbeddedTerminal?: EmbeddedTerminalTarget
  revealLine?: { line: number; token: number } | null
}

function stripTrailingSlash(path: string): string {
  return path.replace(/\/+$/, '')
}

export function CodeWorkspacePanelItem({
  panel,
  projectId,
  projectPath,
  displayLabelByPath,
  transcriptDirDisplayMode,
  onToggleTranscriptDirDisplayMode,
  isDragging = false,
  onStartDrag,
  onClose,
  onRevealFolder,
  onOpenInCodePage,
  onOpenFileInWorkspace,
  onOpenTranscriptReference,
  openEmbeddedTerminal,
  revealLine = null,
}: CodeWorkspacePanelItemProps) {
  const { t } = useI18n()
  // 编辑单元 ref：file 面板直接持有；folder 面板把内部预览实例的 ref 提升到这里（editorHandleRef）。
  // 关闭按钮统一走 requestClose（内部判断 dirty 并弹确认），确认后才 onClose(panel.id)。
  const editorRef = useRef<WorkspaceFileEditorHandle | null>(null)
  const setEditorRef = useCallback((handle: WorkspaceFileEditorHandle | null) => {
    editorRef.current = handle
  }, [])
  const [currentPath, setCurrentPath] = useState(() => (panel.kind === 'file' ? panel.relativePath : ''))
  const [history, setHistory] = useState<string[]>([])
  const [saveState, setSaveState] = useState<WorkspaceFileSaveState>({ isDirty: false, saveStatus: 'idle' })
  const handleSaveStateChange = useCallback((state: WorkspaceFileSaveState) => setSaveState(state), [])
  const currentPathRef = useRef(currentPath)
  currentPathRef.current = currentPath
  const suppressHistoryRef = useRef(false)

  // 所有文件切换（链接 / 钻取 / 返回）都经编辑实例上报，统一在这里维护返回栈。
  const handleActiveFileChange = useCallback((nextPath: string) => {
    const previous = currentPathRef.current
    if (previous && previous !== nextPath) {
      if (suppressHistoryRef.current) suppressHistoryRef.current = false
      else setHistory((entries) => [...entries, previous])
    }
    setCurrentPath(nextPath)
  }, [])

  const handleBack = useCallback(async () => {
    if (history.length === 0) return
    const previous = history[history.length - 1]
    suppressHistoryRef.current = true
    const opened = await editorRef.current?.openFile(previous)
    if (!opened) {
      suppressHistoryRef.current = false
      return
    }
    setHistory(history.slice(0, -1))
  }, [history])

  const handleConfirmedClose = useCallback(() => {
    onClose(panel.id)
  }, [onClose, panel.id])

  const displayTitle =
    panel.kind === 'file' ? (displayLabelByPath?.get(currentPath) ?? fileNameFromRelativePath(currentPath)) : panel.relativePaths.length === 1 ? fileNameFromRelativePath(stripTrailingSlash(panel.relativePaths[0])) : t('codeWorkspace.workspaceMultiSelectionTitle', { count: panel.relativePaths.length })
  const titleTooltip = panel.kind === 'file' ? currentPath : panel.relativePaths.join('\n')

  return (
    <div className={`code-workspace-panel-item${isDragging ? ' is-dragging' : ''}`} data-workspace-panel-id={panel.id} data-workspace-panel-kind={panel.kind}>
      <header className="code-workspace-panel-header">
        {panel.kind === 'file' && history.length > 0 ? (
          <Tooltip content={t('localAgent.rail.back')} delayMs={80}>
            <button type="button" aria-label={t('localAgent.rail.back')} className="code-workspace-panel-icon-btn" onClick={() => void handleBack()}>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        ) : null}
        <div className="code-workspace-panel-title" onPointerDown={(event) => onStartDrag(event, panel.id)} title={titleTooltip}>
          {panel.kind === 'file' ? <FileIcon path={currentPath} className="h-3.5 w-3.5 shrink-0" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-warning)]" />}
          <span className="min-w-0 truncate">{displayTitle}</span>
          {panel.kind === 'file' && <WorkspaceFileSaveIndicator isDirty={saveState.isDirty} saveStatus={saveState.saveStatus} />}
        </div>
        <Tooltip content={t('codeWorkspace.closeWorkspacePanel')} delayMs={80}>
          <button
            type="button"
            aria-label={t('codeWorkspace.closeWorkspacePanel')}
            className="code-workspace-panel-icon-btn"
            onClick={() => {
              if (editorRef.current) editorRef.current.requestClose()
              else handleConfirmedClose()
            }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </header>

      <div className="code-workspace-panel-content">
        {panel.kind === 'file' ? (
          <WorkspaceFileEditor
            ref={setEditorRef}
            instanceId={panel.id}
            projectId={projectId}
            projectPath={projectPath}
            initialRelativePath={panel.relativePath}
            revealLine={revealLine}
            onActiveFileChange={handleActiveFileChange}
            onConfirmedClose={handleConfirmedClose}
            onSaveStateChange={handleSaveStateChange}
            onOpenFileInWorkspace={onOpenFileInWorkspace}
            onOpenInContentArea={onOpenInCodePage}
            onOpenTranscriptReference={onOpenTranscriptReference}
          />
        ) : (
          <FolderFilesPanel
            projectId={projectId}
            projectPath={projectPath}
            relativePaths={panel.relativePaths}
            scopeId={panel.id}
            displayLabelByPath={displayLabelByPath}
            transcriptDirDisplayMode={transcriptDirDisplayMode}
            onToggleTranscriptDirDisplayMode={onToggleTranscriptDirDisplayMode}
            showPreviewTreePicker
            historyNavigation
            editorInstanceId={panel.id}
            editorHandleRef={setEditorRef}
            onEditorSaveStateChange={handleSaveStateChange}
            onRevealFolder={onRevealFolder}
            onOpenInCodePage={onOpenInCodePage}
            onOpenFileInWorkspace={onOpenFileInWorkspace}
            onOpenTranscriptReference={onOpenTranscriptReference}
            openEmbeddedTerminal={openEmbeddedTerminal}
          />
        )}
      </div>
    </div>
  )
}
