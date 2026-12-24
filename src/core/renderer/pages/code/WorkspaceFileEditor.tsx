import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { TranscriptFileReference } from '../../../shared/types'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import type { RunAction } from '../../lib/runActions/types'
import { CodeWorkspaceEditorPane } from './CodeWorkspaceEditorPane'
import type { SaveStatus } from './code.types'
import type { MonacoCodeEditorHandle } from './MonacoCodeEditor'
import type { TranscriptContentDrawerTarget } from './TranscriptContentDrawer'
import { UnsavedChangesDialog } from './UnsavedChangesDialog'
import { useCodeFileState } from './useCodeFileState'
import { useCodeWorkspaceScrollSync } from './useCodeWorkspaceScrollSync'
import { useMarkdownPreviewModeState } from './useMarkdownPreviewModeState'
import { useMarkdownPreviewSearch } from './useMarkdownPreviewSearch'

const NOOP = () => undefined
const NOOP_FALSE = () => false
const EMPTY_RUN_ACTIONS: RunAction[] = []
const EMPTY_TRANSCRIPT_REFERENCES: TranscriptFileReference[] = []
const EMPTY_SMART_FILES: string[] = []

export type WorkspaceFileEditorHandle = {
  /** 实例内打开文件；自带换文件未保存确认，返回 false 表示用户取消。 */
  openFile: (relativePath: string, line?: number, column?: number) => Promise<boolean>
  /** 关闭请求：不脏直接关，脏则弹确认。 */
  requestClose: () => void
  getIsDirty: () => boolean
  getActiveRelativePath: () => string | null
}

export type WorkspaceFileSaveState = {
  isDirty: boolean
  saveStatus: SaveStatus
}

type WorkspaceFileEditorProps = {
  projectId: string
  projectPath: string
  /** 实例隔离标识（panel.id）：作为 Monaco model namespace，生命周期内必须稳定。 */
  instanceId: string
  /** 初始打开的文件；变化时（folder 面板钻取）触发实例内打开。 */
  initialRelativePath: string
  /** 外部行定位（引用拖入等），token 变化时重新定位。 */
  revealLine?: { line: number; token: number } | null
  onActiveFileChange?: (relativePath: string) => void
  /** 关闭请求被确认（不脏或用户丢弃后）时调用，由外层执行真正的面板移除。 */
  onConfirmedClose?: () => void
  /** 上报编辑实例的变更状态，供面板 header 显示未保存指示。 */
  onSaveStateChange?: (state: WorkspaceFileSaveState) => void
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
  onOpenFileInWorkspace?: (relativePath: string, line?: number) => void
  /** md 链接右键「替换工作区最后一个面板」：复用最后一个面板与布局位置。 */
  onOpenFileInWorkspaceReplaceLast?: (relativePath: string, line?: number) => void
  /** md 链接右键「内容区切换文件」：在主代码编辑区打开实时文件。 */
  onOpenInContentArea?: (relativePath: string, line?: number) => void
}

/**
 * 工作区复用面板的「单文件编辑单元」：把主编辑区的 hooks + CodeWorkspaceEditorPane
 * 打包成独立实例，配置（字号/主题/预览模式）沿用全局偏好，文件编辑/保存/dirty 各自独立。
 * 主编辑区与多个面板即使打开同一文件也因 Monaco model namespace 隔离而互不串台。
 */
export const WorkspaceFileEditor = forwardRef<WorkspaceFileEditorHandle, WorkspaceFileEditorProps>(function WorkspaceFileEditor(
  { projectId, projectPath, instanceId, initialRelativePath, revealLine = null, onActiveFileChange, onConfirmedClose, onSaveStateChange, onOpenTranscriptReference, onOpenFileInWorkspace, onOpenFileInWorkspaceReplaceLast, onOpenInContentArea },
  ref,
) {
  const { t } = useI18n()
  const effectiveTheme = useEffectiveTheme()
  const editorRef = useRef<MonacoCodeEditorHandle | null>(null)
  const previewScrollRef = useRef<HTMLDivElement | null>(null)

  const { activeFile, activeKind, binarySourceUrl, binaryPdfBytes, editorValue, setEditorValue, activeRelativePath, isReading, saveStatus, discardUnsavedConfirm, resolveDiscardUnsavedConfirm, isDirty, openFile, handleSave } = useCodeFileState({ projectId, projectPath, trackGlobal: false })

  const dirtyRef = useRef(isDirty)
  dirtyRef.current = isDirty
  const onConfirmedCloseRef = useRef(onConfirmedClose)
  onConfirmedCloseRef.current = onConfirmedClose
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)

  // 打开后定位行：model 异步绑定，用 pending ref + 文件切换 effect 兜底。
  const pendingRevealRef = useRef<{ line: number; column: number } | null>(null)
  const lastExternalRevealTokenRef = useRef<number | null>(null)
  const lastRequestedPathRef = useRef<string | null>(null)

  const handleProjectFileLinkClick = useCallback(
    (relativePath: string, _rootRelativeFallback?: string | null, line?: number) => {
      void (async () => {
        const opened = await openFile(relativePath)
        if (opened && line) pendingRevealRef.current = { line, column: 1 }
      })()
    },
    [openFile],
  )

  const {
    closeCodePreview,
    closeStructuredPreview,
    codePreview,
    effectiveMarkdownPreviewMode,
    handlePasteImage,
    isMarkdownFile,
    isMdcFile,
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
    isNarrowViewport: false,
    projectId,
    projectPath,
    onProjectFileLinkClick: handleProjectFileLinkClick,
    onProjectFileLinkInWorkspace: onOpenFileInWorkspace ? (relativePath, _rootRelativeFallback, line) => onOpenFileInWorkspace(relativePath, line) : undefined,
    onProjectFileLinkInWorkspaceReplaceLast: onOpenFileInWorkspaceReplaceLast ? (relativePath, _rootRelativeFallback, line) => onOpenFileInWorkspaceReplaceLast(relativePath, line) : undefined,
    onOpenTranscriptReference,
    themeMode: effectiveTheme,
  })

  const { previewSearchVisible, previewSearchQuery, setPreviewSearchQuery, cyclePreviewSearchHistory, activePreviewSearchMatchIndex, setActivePreviewSearchMatchIndex, previewSearchMatches, previewSearchInputRef, closePreviewSearch, goToNextPreviewSearchMatch, goToPreviousPreviewSearchMatch } = useMarkdownPreviewSearch(
    previewScrollRef,
    shouldHandleFindInPreview,
    markdownPreviewContent,
  )

  const { captureCurrentModeScroll, handleEditorScrollStateChange, handlePreviewScroll } = useCodeWorkspaceScrollSync({
    activeRelativePath,
    editorRef,
    isMarkdownFile,
    isShowingEditor: effectiveMarkdownPreviewMode !== 'preview',
    isShowingPreview: effectiveMarkdownPreviewMode === 'preview' || effectiveMarkdownPreviewMode === 'split',
    markdownPreviewContent,
    previewMode: effectiveMarkdownPreviewMode,
    previewScrollRef,
  })

  // 用「请求路径 + 是否已有激活文件」判断是否需要打开，而不是一次性 didInit 守卫：
  // StrictMode 双挂载会把第一次 openFile 的读取作废，第二次挂载必须重试，否则文件永远打不开。
  useEffect(() => {
    if (!initialRelativePath) return
    const isNewRequest = lastRequestedPathRef.current !== initialRelativePath
    if (!isNewRequest && activeRelativePath) return
    lastRequestedPathRef.current = initialRelativePath
    void openFile(initialRelativePath)
  }, [activeRelativePath, initialRelativePath, openFile])

  useEffect(() => {
    if (activeRelativePath) onActiveFileChange?.(activeRelativePath)
  }, [activeRelativePath, onActiveFileChange])

  useEffect(() => {
    onSaveStateChange?.({ isDirty, saveStatus })
  }, [isDirty, saveStatus, onSaveStateChange])

  useEffect(() => {
    if (!activeRelativePath) return
    const pending = pendingRevealRef.current
    if (!pending) return
    pendingRevealRef.current = null
    const timer = window.setTimeout(() => editorRef.current?.revealPosition(pending.line, pending.column), 0)
    return () => window.clearTimeout(timer)
  }, [activeRelativePath])

  useEffect(() => {
    if (!revealLine || !activeRelativePath) return
    if (lastExternalRevealTokenRef.current === revealLine.token) return
    lastExternalRevealTokenRef.current = revealLine.token
    const timer = window.setTimeout(() => editorRef.current?.revealPosition(revealLine.line), 0)
    return () => window.clearTimeout(timer)
  }, [revealLine, activeRelativePath])

  const handleOpenFileInPane = useCallback(
    (relativePath: string) => {
      void openFile(relativePath)
    },
    [openFile],
  )
  const handleOpenFileAtLine = useCallback(
    (relativePath: string, lineNumber: number, column: number) => {
      void (async () => {
        const opened = await openFile(relativePath)
        if (opened) pendingRevealRef.current = { line: lineNumber, column }
      })()
    },
    [openFile],
  )
  const handleOpenFileInWorkspace = useCallback(
    (relativePath: string, _rootRelativeFallback: string | null, line?: number) => {
      onOpenFileInWorkspace?.(relativePath, line)
    },
    [onOpenFileInWorkspace],
  )
  const handleOpenFileInWorkspaceReplaceLast = useCallback(
    (relativePath: string, _rootRelativeFallback: string | null, line?: number) => {
      onOpenFileInWorkspaceReplaceLast?.(relativePath, line)
    },
    [onOpenFileInWorkspaceReplaceLast],
  )
  const handleOpenTranscriptContentReference = useCallback(
    (item: TranscriptFileReference) => {
      onOpenTranscriptReference?.({
        transcriptId: item.transcriptId,
        referenceId: item.reference.id,
        transcriptTitle: item.transcriptTitle,
      })
    },
    [onOpenTranscriptReference],
  )

  useImperativeHandle(
    ref,
    () => ({
      openFile: async (relativePath: string, line?: number, column?: number) => {
        const opened = await openFile(relativePath)
        if (opened && line) pendingRevealRef.current = { line, column: column ?? 1 }
        return opened
      },
      requestClose: () => {
        if (dirtyRef.current) {
          setCloseConfirmOpen(true)
          return
        }
        onConfirmedCloseRef.current?.()
      },
      getIsDirty: () => dirtyRef.current,
      getActiveRelativePath: () => activeRelativePath,
    }),
    [activeRelativePath, openFile],
  )

  return (
    <div className="code-editor-shell relative flex h-full min-h-0 flex-col">
      <CodeWorkspaceEditorPane
        activeLanguage={activeFile?.language ?? null}
        activeRelativePath={activeRelativePath}
        binarySourceUrl={binarySourceUrl}
        binaryPdfBytes={binaryPdfBytes}
        closeCodePreview={closeCodePreview}
        closeStructuredPreview={closeStructuredPreview}
        codePreview={codePreview}
        editorRef={editorRef}
        editorValue={editorValue}
        runActions={EMPTY_RUN_ACTIONS}
        onRunAction={NOOP}
        effectiveMarkdownPreviewMode={effectiveMarkdownPreviewMode}
        excludedNodeKind={activeFile?.excludedNodeKind ?? 'file'}
        excludedBy={activeFile?.excludedBy ?? null}
        fileKind={activeKind}
        fileMtimeMs={activeFile?.mtimeMs ?? null}
        fileSize={activeFile?.size ?? 0}
        fileUnsupportedReason={activeFile?.unsupportedReason ?? null}
        handlePasteImage={handlePasteImage}
        isInitialRestoring={isReading && !activeRelativePath}
        isMdcFile={isMdcFile}
        isMarkdownFile={isMarkdownFile}
        isNarrowViewport={false}
        isReading={isReading}
        isMarkdownPreviewStale={isMarkdownPreviewStale}
        modelNamespace={instanceId}
        markdownComponents={markdownComponents}
        markdownPreviewContent={markdownPreviewContent}
        monacoTheme={monacoTheme}
        onCaptureCurrentModeScroll={captureCurrentModeScroll}
        onChangeEditorValue={setEditorValue}
        onClosePreviewSearch={closePreviewSearch}
        onEditorScrollStateChange={handleEditorScrollStateChange}
        onFocusSearch={() => editorRef.current?.openSearch('find')}
        onQuickMatchJump={NOOP_FALSE}
        onGoToNextPreviewSearchMatch={goToNextPreviewSearchMatch}
        onGoToPreviousPreviewSearchMatch={goToPreviousPreviewSearchMatch}
        onHandleSave={handleSave}
        onPreviewScroll={handlePreviewScroll}
        onSetActivePreviewSearchMatchIndex={setActivePreviewSearchMatchIndex}
        onCyclePreviewSearchHistory={cyclePreviewSearchHistory}
        onSetCursorPosition={NOOP}
        onSetMarkdownPreviewMode={setMarkdownPreviewMode}
        onSetPreviewSearchQuery={setPreviewSearchQuery}
        onOpenSmartEmptyFile={NOOP}
        onOpenTranscriptContentReference={handleOpenTranscriptContentReference}
        onOpenFileInWorkspace={transcriptRendered ? transcriptProjectLinkClick : handleOpenFileInWorkspace}
        onOpenFileInWorkspaceReplaceLast={transcriptRendered ? transcriptProjectLinkClick : onOpenFileInWorkspaceReplaceLast ? handleOpenFileInWorkspaceReplaceLast : undefined}
        onOpenFileInContentArea={(relativePath, _rootRelativeFallback, line) => onOpenInContentArea?.(relativePath, line)}
        transcriptRenderMode={transcriptRenderMode}
        onToggleTranscriptRenderMode={toggleTranscriptRenderMode}
        onOpenFile={handleOpenFileInPane}
        onOpenFileAtLine={handleOpenFileAtLine}
        onRequestProjectContextMenu={NOOP}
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
        smartEmptyFiles={EMPTY_SMART_FILES}
        transcriptReferences={EMPTY_TRANSCRIPT_REFERENCES}
        viewMode="files"
      />

      <UnsavedChangesDialog
        open={Boolean(discardUnsavedConfirm)}
        description={discardUnsavedConfirm?.forceReload ? t('codeWorkspace.unsavedForceReload') : t('codeWorkspace.unsavedSwitchFile', { path: discardUnsavedConfirm?.nextRelativePath ?? t('codeWorkspace.chooseFileToStart') })}
        onConfirm={() => resolveDiscardUnsavedConfirm(true)}
        onCancel={() => resolveDiscardUnsavedConfirm(false)}
      />
      <UnsavedChangesDialog
        open={closeConfirmOpen}
        description={t('codeWorkspace.unsavedClosePanel')}
        onConfirm={() => {
          setCloseConfirmOpen(false)
          onConfirmedCloseRef.current?.()
        }}
        onCancel={() => setCloseConfirmOpen(false)}
      />
    </div>
  )
})
