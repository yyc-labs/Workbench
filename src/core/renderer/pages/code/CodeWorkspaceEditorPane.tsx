import { Check, ChevronDown, ChevronUp, Code2, Columns2, Copy, Eye, FileText, RefreshCw, X } from 'lucide-react'
import { type CSSProperties, createElement, memo, type Ref, type RefObject, useEffect, useRef, useState } from 'react'
import type { Components } from 'react-markdown'
import ReactMarkdown from 'react-markdown'
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import type { ProjectFileNodeKind, ProjectFilePreviewKind, ProjectFileUnsupportedReason, TranscriptFileReference } from '../../../shared/types'
import { ContentCaptureButton, getContentCaptureLabel } from '../../components/ContentCaptureButton'
import { MarkdownPreviewFontSizeControl, useMarkdownPreviewFontSize } from '../../components/MarkdownPreviewFontSizeControl'
import { MarkdownPreviewSideGapControl, useMarkdownPreviewSideGap } from '../../components/MarkdownPreviewSideGapControl'
import { ModalShell } from '../../components/ModalShell'
import { StructuredPreviewTableWidthControl, useStructuredPreviewTableWidth } from '../../components/StructuredPreviewTableWidth'
import { ToolbarOverflowActions } from '../../components/ToolbarOverflowActions'
import { ZoomPanViewport } from '../../components/ZoomPanViewport'
import { useScrollableContentCapture } from '../../hooks/useScrollableContentCapture'
import { useI18n } from '../../i18n'
import { markdownPreviewZoom } from '../../lib/markdownPreviewFontSize'
import type { RunAction } from '../../lib/runActions/types'
import { CodeMarkdownTocButton } from './CodeMarkdownTocButton'
import { copyTextToClipboard } from './code.clipboard'
import type { ParsedMarkdownDocument } from './code.frontmatterParser'
import { buildYycWorkbenchPreviewUrl } from './code.helpers'
import { formatCodeLanguageLabel } from './code.markdown'
import { MARKDOWN_BASE_REMARK_PLUGINS } from './code.markdownInlineSvg'
import { transformMarkdownUrl } from './code.markdownUrls'
import { MarkdownPreviewVisibilityProvider } from './code.markdownVisibility'
import type { MarkdownPreviewMode } from './code.workspace.types'
import { EditorRunToolbar } from './EditorRunToolbar'
import { MarkdownPreviewSurface } from './MarkdownPreviewSurface'
import { MonacoCodeEditor, type MonacoCodeEditorHandle, type MonacoEditorScrollState } from './MonacoCodeEditor'
import { FileDocxViewer } from './viewers/docx/FileDocxViewer'
import { FileCsvViewer } from './viewers/FileCsvViewer'
import { FileExcludedViewer } from './viewers/FileExcludedViewer'
import { FileHtmlViewer } from './viewers/FileHtmlViewer'
import { FileImageViewer } from './viewers/FileImageViewer'
import { FileMediaViewer } from './viewers/FileMediaViewer'
import { FilePdfViewer } from './viewers/FilePdfViewer'
import { FileUnsupportedViewer } from './viewers/FileUnsupportedViewer'
import { resolveViewer } from './viewers/fileViewers'

// mdc 文件的 Agent 规则元数据卡片已结构化展示这三个键。
const RULE_FRONTMATTER_KEYS = new Set(['description', 'globs', 'alwaysapply'])

type MarkdownStructuredPreviewState = {
  kind: 'table' | 'box-flow' | 'vertical-flow' | 'box-diagram' | 'mermaid' | 'architecture-diagram'
  startLine: number
  endLine: number
  markdown: string
}

type MarkdownCodePreviewState = {
  codeText: string
  language: string
}

// Blocks render lazily against the zoom viewport (root=viewport); 「复制为图片」
// force-materializes every block before capturing (useScrollableContentCapture
// + the structured-capture-active gate in code.markdownVisibility).
const StructuredPreviewMarkdown = memo(function StructuredPreviewMarkdown({ contentRef, markdown, components, viewportRootRef }: { contentRef?: Ref<HTMLElement>; markdown: string; components: Components; viewportRootRef: RefObject<HTMLDivElement | null> }) {
  return (
    <MarkdownPreviewVisibilityProvider rootRef={viewportRootRef}>
      <article ref={contentRef} className="code-markdown-content code-markdown-content--modal transcript-markdown-content px-5 py-8">
        <ReactMarkdown remarkPlugins={MARKDOWN_BASE_REMARK_PLUGINS} components={components} urlTransform={transformMarkdownUrl}>
          {markdown}
        </ReactMarkdown>
      </article>
    </MarkdownPreviewVisibilityProvider>
  )
})

function formatStructuredBlockKind(kind: MarkdownStructuredPreviewState['kind']): string {
  switch (kind) {
    case 'box-flow':
      return 'Flow'
    case 'vertical-flow':
      return 'Vertical Flow'
    case 'table':
      return 'Table'
    case 'box-diagram':
      return 'Diagram'
    case 'mermaid':
      return 'Mermaid'
    case 'architecture-diagram':
      return 'Architecture Diagram'
    default:
      return 'Structured Block'
  }
}

type CodeWorkspaceEditorPaneProps = {
  activeLanguage: string | null
  activeRelativePath: string | null
  /** 图片/音视频的 `yyc-file://` 流式地址（不再传 data URL）。 */
  binarySourceUrl: string | null
  /** PDF 的完整字节（pdfjs 需要整份文档）。 */
  binaryPdfBytes: Uint8Array | null
  closeCodePreview: () => void
  closeStructuredPreview: () => void
  codePreview: MarkdownCodePreviewState | null
  editorRef: RefObject<MonacoCodeEditorHandle>
  editorValue: string
  effectiveMarkdownPreviewMode: MarkdownPreviewMode
  excludedNodeKind: ProjectFileNodeKind
  /** 排除来源：解释视图据此区分全局忽略 / 项目排除。 */
  excludedBy?: 'global' | 'project' | null
  fileKind: ProjectFilePreviewKind
  fileMtimeMs: number | null
  fileSize: number
  fileUnsupportedReason: ProjectFileUnsupportedReason | null
  handlePasteImage: (file: File | null, clipboardEvent?: ClipboardEvent) => Promise<string | null>
  isInitialRestoring: boolean
  isMdcFile: boolean
  isMarkdownFile: boolean
  isNarrowViewport: boolean
  isReading: boolean
  markdownComponents: Components
  markdownPreviewContent: string
  isMarkdownPreviewStale: boolean
  monacoTheme: 'vs' | 'vs-dark'
  onCaptureCurrentModeScroll: () => void
  onChangeEditorValue: (value: string) => void
  onClosePreviewSearch: () => void
  onEditorScrollStateChange: (state: MonacoEditorScrollState) => void
  onFocusSearch: () => void
  /** Ctrl+↑/↓ 搜索命中间快捷跳转（面板实现）；返回 false 表示未处理。 */
  onQuickMatchJump?: (direction: 'next' | 'previous') => boolean
  onGoToNextPreviewSearchMatch: () => void
  onGoToPreviousPreviewSearchMatch: () => void
  onHandleSave: () => void
  onPreviewScroll: () => void
  onSetActivePreviewSearchMatchIndex: React.Dispatch<React.SetStateAction<number>>
  onCyclePreviewSearchHistory: (direction: 'older' | 'newer') => void
  onSetCursorPosition: (position: { lineNumber: number; column: number }) => void
  onSetMarkdownPreviewMode: React.Dispatch<React.SetStateAction<MarkdownPreviewMode>>
  onSetPreviewSearchQuery: (query: string) => void
  onOpenSmartEmptyFile: (relativePath: string) => void
  onOpenTranscriptContentReference: (item: TranscriptFileReference) => void
  onOpenFile?: (relativePath: string) => void
  /** Ctrl/Cmd+点击导入变量：打开目标文件并定位到符号行。 */
  onOpenFileAtLine?: (relativePath: string, lineNumber: number, column: number) => void
  onRequestProjectContextMenu?: (x: number, y: number) => void
  parsedMarkdownDoc: ParsedMarkdownDocument | null
  previewRootRef: RefObject<Element | null>
  previewScrollRef: RefObject<HTMLDivElement>
  previewSearchInputRef: Ref<HTMLInputElement>
  previewSearchMatches: Array<unknown>
  previewSearchQuery: string
  previewSearchVisible: boolean
  previewSearchMatchIndex: number
  projectId: string
  projectPath: string
  smartEmptyFiles: string[]
  structuredPreview: MarkdownStructuredPreviewState | null
  structuredPreviewComponents: Components
  transcriptReferences: TranscriptFileReference[]
  viewMode: 'files' | 'search'
  /** 编辑器快捷运行（19 号计划）：顶部入口与行级 CodeLens 共享同一份动作。 */
  runActions: RunAction[]
  onRunAction: (action: RunAction) => void
}

export const CodeWorkspaceEditorPane = memo(function CodeWorkspaceEditorPane({
  activeLanguage,
  activeRelativePath,
  binarySourceUrl,
  binaryPdfBytes,
  closeCodePreview,
  closeStructuredPreview,
  codePreview,
  editorRef,
  editorValue,
  effectiveMarkdownPreviewMode,
  excludedNodeKind,
  excludedBy = null,
  fileKind,
  fileMtimeMs,
  fileSize,
  fileUnsupportedReason,
  handlePasteImage,
  isInitialRestoring,
  isMdcFile,
  isMarkdownFile,
  isNarrowViewport,
  isReading,
  markdownComponents,
  markdownPreviewContent,
  isMarkdownPreviewStale,
  monacoTheme,
  onCaptureCurrentModeScroll,
  onChangeEditorValue,
  onClosePreviewSearch,
  onEditorScrollStateChange,
  onFocusSearch,
  onQuickMatchJump,
  onGoToNextPreviewSearchMatch,
  onGoToPreviousPreviewSearchMatch,
  onHandleSave,
  onPreviewScroll,
  onSetActivePreviewSearchMatchIndex,
  onCyclePreviewSearchHistory,
  onSetCursorPosition,
  onSetMarkdownPreviewMode,
  onSetPreviewSearchQuery,
  onOpenSmartEmptyFile,
  onOpenTranscriptContentReference,
  onOpenFile,
  onOpenFileAtLine,
  onRequestProjectContextMenu,
  parsedMarkdownDoc,
  previewRootRef,
  previewScrollRef,
  previewSearchInputRef,
  previewSearchMatches,
  previewSearchQuery,
  previewSearchVisible,
  previewSearchMatchIndex,
  projectId,
  projectPath,
  smartEmptyFiles,
  structuredPreview,
  structuredPreviewComponents,
  transcriptReferences,
  viewMode,
  runActions,
  onRunAction,
}: CodeWorkspaceEditorPaneProps) {
  const { t } = useI18n()
  const structuredPreviewCapture = useScrollableContentCapture()
  const codePreviewCapture = useScrollableContentCapture()
  const structuredPreviewViewportRef = useRef<HTMLDivElement | null>(null)
  const markdownToolbarRef = useRef<HTMLDivElement | null>(null)
  const [structuredPreviewTableWidth, setStructuredPreviewTableWidth] = useStructuredPreviewTableWidth()
  const [markdownPreviewFontSize, setMarkdownPreviewFontSize] = useMarkdownPreviewFontSize()
  const [markdownPreviewSideGap, setMarkdownPreviewSideGap] = useMarkdownPreviewSideGap()
  const [markdownCopyStatus, setMarkdownCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const codePreviewLanguageLabel = codePreview ? formatCodeLanguageLabel(codePreview.language, t) : ''
  // mdc 规则卡片已结构化展示 description/globs/alwaysApply，统一元数据列表不再重复这三个键。
  const frontmatterMetaEntries = parsedMarkdownDoc ? (isMdcFile ? parsedMarkdownDoc.frontmatterEntries.filter((item) => !RULE_FRONTMATTER_KEYS.has(item.key.toLowerCase())) : parsedMarkdownDoc.frontmatterEntries) : []

  const structuredPreviewCaptureLabel = getContentCaptureLabel(structuredPreviewCapture.status, t)
  const codePreviewCaptureLabel = getContentCaptureLabel(codePreviewCapture.status, t)

  useEffect(() => {
    if (markdownCopyStatus === 'idle') return
    const timer = window.setTimeout(() => setMarkdownCopyStatus('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [markdownCopyStatus])

  const handleCopyMarkdown = async () => {
    const copied = await copyTextToClipboard(editorValue)
    setMarkdownCopyStatus(copied ? 'copied' : 'error')
  }

  if (isInitialRestoring) {
    return (
      <div className="code-panel-empty px-6">
        <div className="text-center text-sm text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.readingFile')}</div>
      </div>
    )
  }

  if (!activeRelativePath) {
    return (
      <div className="code-panel-empty px-6">
        <div className="text-center text-sm text-[color:var(--color-muted-foreground)]">{isNarrowViewport ? (viewMode === 'search' ? t('codeWorkspace.emptySearchNarrow') : t('codeWorkspace.emptyExplorerNarrow')) : viewMode === 'search' ? t('codeWorkspace.emptySearchWide') : t('codeWorkspace.emptyExplorerWide')}</div>
        {smartEmptyFiles.length > 0 && (
          <div className="mt-5 w-full max-w-[520px]">
            <p className="mb-2 text-center text-[11px] font-medium uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.smartOpen')}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {smartEmptyFiles.map((path) => (
                <button key={path} type="button" className="min-w-0 rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-background)] px-3 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onOpenSmartEmptyFile(path)} title={path}>
                  <span className="flex min-w-0 items-center gap-2">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
                    <span className="truncate font-mono text-[12px] text-[color:var(--color-foreground)]">{path}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  // 静态注册表按扩展名接管预览（如 .yscene 场景）；没命中仍是原有的三元分流。
  const RegisteredViewer = resolveViewer(activeRelativePath)?.component ?? null

  return (
    <div className="code-editor-shell relative">
      {isReading && activeRelativePath && (
        <div className="pointer-events-none absolute right-3 top-2 z-20 flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background)]/85 px-2.5 py-1 text-[11px] text-[color:var(--color-muted-foreground)] backdrop-blur-sm">
          <RefreshCw className="h-3 w-3 animate-spin" />
          {t('codeWorkspace.readingFile')}
        </div>
      )}
      {!isMarkdownFile && runActions.length > 0 && (
        // 悬浮在编辑器右上角（与 isReading 徽标同位；文件切换即清空动作，两者不重叠），
        // 不占独立行；Monaco find widget 位于 z-10040 的 fixed overflow 容器，不会被遮挡。
        <div className="pointer-events-none absolute right-3 top-2 z-20">
          <EditorRunToolbar actions={runActions} onRunAction={onRunAction} />
        </div>
      )}
      {isMarkdownFile && (
        <div ref={markdownToolbarRef} className="code-editor-preview-toolbar">
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.markdown')}</span>
            {isMarkdownPreviewStale && (
              <span className="text-[11px] text-[color:var(--color-muted-foreground)]" role="status">
                {t('codeWorkspace.previewUpdating')}
              </span>
            )}
          </div>
          <ToolbarOverflowActions
            toolbarRef={markdownToolbarRef}
            className="code-editor-preview-toolbar-actions shrink-0"
            actions={
              <>
                <div className="code-editor-preview-mode-group">
                  <button
                    type="button"
                    className={`code-editor-preview-mode-btn ${effectiveMarkdownPreviewMode === 'edit' ? 'is-active' : ''}`}
                    onClick={() => {
                      onCaptureCurrentModeScroll()
                      onSetMarkdownPreviewMode('edit')
                    }}
                    title={t('codeWorkspace.editor')}
                  >
                    <Code2 className="h-3.5 w-3.5" />
                    {t('codeWorkspace.editor')}
                  </button>
                  <button
                    type="button"
                    className={`code-editor-preview-mode-btn ${effectiveMarkdownPreviewMode === 'preview' ? 'is-active' : ''}`}
                    onClick={() => {
                      onCaptureCurrentModeScroll()
                      onSetMarkdownPreviewMode('preview')
                    }}
                    title={t('codeWorkspace.preview')}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {t('codeWorkspace.preview')}
                  </button>
                  <button
                    type="button"
                    className={`code-editor-preview-mode-btn ${effectiveMarkdownPreviewMode === 'split' ? 'is-active' : ''}`}
                    onClick={() => {
                      onCaptureCurrentModeScroll()
                      onSetMarkdownPreviewMode('split')
                    }}
                    title={isNarrowViewport ? t('codeWorkspace.splitWideOnly') : t('codeWorkspace.splitView')}
                    disabled={isNarrowViewport}
                  >
                    <Columns2 className="h-3.5 w-3.5" />
                    {t('codeWorkspace.split')}
                  </button>
                </div>
                <MarkdownPreviewFontSizeControl value={markdownPreviewFontSize} onChange={setMarkdownPreviewFontSize} />
                <MarkdownPreviewSideGapControl value={markdownPreviewSideGap} onChange={setMarkdownPreviewSideGap} />
                <CodeMarkdownTocButton parsedMarkdownDoc={parsedMarkdownDoc} previewMode={effectiveMarkdownPreviewMode} previewScrollRef={previewScrollRef} onRevealSourceLine={(lineNumber) => editorRef.current?.revealPosition(lineNumber)} />
                <button type="button" className="code-editor-preview-mode-btn" onClick={() => void handleCopyMarkdown()} title={markdownCopyStatus === 'error' ? t('codeWorkspace.copyMarkdownFailed') : t('codeWorkspace.copyMarkdown')}>
                  {markdownCopyStatus === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {markdownCopyStatus === 'copied' ? t('codeWorkspace.copyMarkdownCopied') : markdownCopyStatus === 'error' ? t('codeWorkspace.copyMarkdownFailed') : t('codeWorkspace.copyMarkdown')}
                </button>
              </>
            }
          />
        </div>
      )}

      <div className={`code-editor-content ${effectiveMarkdownPreviewMode === 'split' ? 'code-editor-content--split' : 'code-editor-content--single'}`}>
        {/*
          预览模式下用 display:none 隐藏编辑器而不是卸载：
          Monaco 编辑器与 Model 随挂载销毁重建会丢失撤销栈和滚动状态，隐藏可完整保留。
        */}
        <div className={`code-editor-pane ${effectiveMarkdownPreviewMode === 'split' ? 'code-editor-pane--split' : ''}`} style={effectiveMarkdownPreviewMode === 'preview' ? { display: 'none' } : undefined}>
          {RegisteredViewer ? (
            createElement(RegisteredViewer, { source: editorValue, projectPath, relativePath: activeRelativePath, monacoTheme, onOpenFile })
          ) : fileKind === 'image' && binarySourceUrl ? (
            <FileImageViewer src={binarySourceUrl} projectPath={projectPath} relativePath={activeRelativePath} monacoTheme={monacoTheme} />
          ) : fileKind === 'pdf' && binaryPdfBytes ? (
            <FilePdfViewer bytes={binaryPdfBytes} projectPath={projectPath} relativePath={activeRelativePath} />
          ) : fileKind === 'docx' ? (
            <FileDocxViewer projectPath={projectPath} relativePath={activeRelativePath} />
          ) : fileKind === 'html' ? (
            <FileHtmlViewer previewUrl={buildYycWorkbenchPreviewUrl(projectId, activeRelativePath)} sourceHtml={editorValue} projectPath={projectPath} relativePath={activeRelativePath} monacoTheme={monacoTheme} activeLanguage={activeLanguage} onChange={onChangeEditorValue} onSave={onHandleSave} />
          ) : fileKind === 'video' && binarySourceUrl ? (
            <FileMediaViewer src={binarySourceUrl} kind="video" projectPath={projectPath} relativePath={activeRelativePath} />
          ) : fileKind === 'audio' && binarySourceUrl ? (
            <FileMediaViewer src={binarySourceUrl} kind="audio" projectPath={projectPath} relativePath={activeRelativePath} />
          ) : fileKind === 'csv' ? (
            <FileCsvViewer sourceText={editorValue} projectPath={projectPath} relativePath={activeRelativePath} monacoTheme={monacoTheme} />
          ) : fileKind === 'unsupported' ? (
            <FileUnsupportedViewer size={fileSize} mtimeMs={fileMtimeMs ?? 0} projectPath={projectPath} relativePath={activeRelativePath} unsupportedReason={fileUnsupportedReason} />
          ) : fileKind === 'excluded' ? (
            <FileExcludedViewer nodeKind={excludedNodeKind} excludedBy={excludedBy} projectPath={projectPath} relativePath={activeRelativePath} />
          ) : (
            <MonacoCodeEditor
              ref={editorRef}
              filePath={activeRelativePath}
              projectPath={projectPath}
              value={editorValue}
              language={activeLanguage || 'plaintext'}
              theme={monacoTheme}
              transcriptReferences={transcriptReferences}
              onOpenTranscriptReference={onOpenTranscriptContentReference}
              onOpenFile={onOpenFile}
              onOpenFileAtLine={onOpenFileAtLine}
              onPasteImage={handlePasteImage}
              onRequestProjectContextMenu={onRequestProjectContextMenu}
              onChange={onChangeEditorValue}
              onScrollStateChange={onEditorScrollStateChange}
              onCursorPositionChange={onSetCursorPosition}
              onFocusSearch={onFocusSearch}
              onQuickMatchJump={onQuickMatchJump}
              onSave={onHandleSave}
              // 行级 CodeLens 运行入口暂时下线（19 号计划 §13.2 偏差 6）；
              // 恢复时改回：runCodeLens={runActions.length > 0 ? { actions: runActions, onRunAction } : undefined}
              runCodeLens={undefined}
            />
          )}
        </div>

        {(effectiveMarkdownPreviewMode === 'preview' || effectiveMarkdownPreviewMode === 'split') && (
          <div className="code-editor-preview-shell">
            {previewSearchVisible && effectiveMarkdownPreviewMode === 'preview' && (
              <div className="code-editor-findbar code-editor-findbar--preview">
                <div className="code-editor-findbar-row">
                  <input
                    ref={previewSearchInputRef}
                    type="text"
                    value={previewSearchQuery}
                    onChange={(event) => {
                      onSetPreviewSearchQuery(event.target.value)
                      onSetActivePreviewSearchMatchIndex(0)
                    }}
                    placeholder={t('codeWorkspace.findInPreview')}
                    className="code-editor-findbar-input"
                    spellCheck={false}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        onCyclePreviewSearchHistory('older')
                        return
                      }
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        onCyclePreviewSearchHistory('newer')
                        return
                      }
                      if (event.key === 'Enter' && event.shiftKey) {
                        event.preventDefault()
                        onGoToPreviousPreviewSearchMatch()
                        return
                      }
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        onGoToNextPreviewSearchMatch()
                        return
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        onClosePreviewSearch()
                      }
                    }}
                  />
                  <span className="code-editor-findbar-count">{previewSearchMatches.length > 0 ? `${previewSearchMatchIndex + 1}/${previewSearchMatches.length}` : t('codeWorkspace.noResults')}</span>
                  <button type="button" className="code-editor-findbar-icon-btn" onClick={onGoToPreviousPreviewSearchMatch} title={t('codeWorkspace.previousMatch')} disabled={previewSearchMatches.length <= 0}>
                    <ChevronUp className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className="code-editor-findbar-icon-btn" onClick={onGoToNextPreviewSearchMatch} title={t('codeWorkspace.nextMatch')} disabled={previewSearchMatches.length <= 0}>
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className="code-editor-findbar-icon-btn" onClick={onClosePreviewSearch} title={t('common.close')}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
            <div ref={previewScrollRef} className="code-editor-pane code-editor-pane--preview code-markdown-preview-scroll-root" style={{ '--markdown-preview-side-gap': `${markdownPreviewSideGap}px` } as CSSProperties} onScroll={onPreviewScroll}>
              {/* 字号偏好按比例整体缩放预览内容（代码块、表格、图表一起放大）。 */}
              <article className="code-markdown-content code-markdown-content--viewport-scroll code-markdown-content--performance" style={{ zoom: markdownPreviewZoom(markdownPreviewFontSize) }}>
                {isMdcFile && parsedMarkdownDoc?.ruleMetadata && (
                  <section className="code-mdc-meta-card">
                    <h3 className="code-mdc-meta-title">{t('codeWorkspace.agentRuleMetadata')}</h3>
                    <div className="code-mdc-meta-grid">
                      <div className="code-mdc-meta-row">
                        <span className="code-mdc-meta-key">{t('codeWorkspace.metadataType')}</span>
                        <span className="code-mdc-meta-value">
                          <span className="code-mdc-meta-badge">{parsedMarkdownDoc.ruleMetadata.ruleType}</span>
                        </span>
                      </div>
                      <div className="code-mdc-meta-row">
                        <span className="code-mdc-meta-key">{t('codeWorkspace.metadataAlwaysApply')}</span>
                        <span className="code-mdc-meta-value">
                          <span className="code-mdc-meta-badge code-mdc-meta-badge--boolean">{parsedMarkdownDoc.ruleMetadata.alwaysApply ? 'true' : 'false'}</span>
                        </span>
                      </div>
                      <div className="code-mdc-meta-row">
                        <span className="code-mdc-meta-key">{t('codeWorkspace.metadataDescription')}</span>
                        <span className="code-mdc-meta-value">{parsedMarkdownDoc.ruleMetadata.description?.trim() || t('codeWorkspace.metadataNotAvailable')}</span>
                      </div>
                      <div className="code-mdc-meta-row">
                        <span className="code-mdc-meta-key">{t('codeWorkspace.metadataGlobs')}</span>
                        <span className="code-mdc-meta-value code-mdc-meta-value--mono">{parsedMarkdownDoc.ruleMetadata.globs.length > 0 ? parsedMarkdownDoc.ruleMetadata.globs.join(', ') : t('codeWorkspace.metadataNotAvailable')}</span>
                      </div>
                    </div>
                  </section>
                )}
                {frontmatterMetaEntries.length > 0 && (
                  <section className="code-mdc-meta-card">
                    <h3 className="code-mdc-meta-title">{t('codeWorkspace.documentMetadata')}</h3>
                    <div className="code-mdc-meta-grid">
                      {frontmatterMetaEntries.map((item) => (
                        <div className="code-mdc-meta-row" key={item.key}>
                          <span className="code-mdc-meta-key">{item.key}</span>
                          <span className="code-mdc-meta-value code-mdc-meta-value--mono">{item.value || t('codeWorkspace.metadataNotAvailable')}</span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <MarkdownPreviewSurface components={markdownComponents} content={markdownPreviewContent} previewRootRef={previewRootRef} />
              </article>
            </div>
          </div>
        )}
      </div>

      <ModalShell
        open={Boolean(structuredPreview)}
        onClose={closeStructuredPreview}
        widthClassName="max-w-[min(1280px,calc(100vw-40px))]"
        baseZIndex={1180}
        ariaLabel={t('codeWorkspace.structuredPreviewAria')}
        overlayClassName="backdrop-blur-0 bg-black/18"
        panelClassName="transcript-structured-preview-modal p-4 sm:p-5"
      >
        <div className={`relative flex h-full min-h-0 flex-col${structuredPreviewTableWidth > 0 ? ' has-structured-preview-table-limit' : ''}`} style={{ '--structured-preview-table-max-width': structuredPreviewTableWidth > 0 ? `${structuredPreviewTableWidth}px` : 'none' } as CSSProperties}>
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="section-label mb-1">{t('codeWorkspace.markdown')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{structuredPreview ? formatStructuredBlockKind(structuredPreview.kind) : t('codeWorkspace.structuredPreviewTitle')}</p>
                {structuredPreview && <span className="rounded-full border border-[color:var(--color-border)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('transcript.lineRange', { start: structuredPreview.startLine, end: structuredPreview.endLine })}</span>}
              </div>
              <p className="mt-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('transcript.structuredPreviewHint')}</p>
            </div>
            <div className="flex items-center gap-2">
              <StructuredPreviewTableWidthControl value={structuredPreviewTableWidth} onChange={setStructuredPreviewTableWidth} />
              <ContentCaptureButton
                label={structuredPreviewCaptureLabel}
                status={structuredPreviewCapture.status}
                onCapture={() => {
                  void structuredPreviewCapture.capture()
                }}
              />
              <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={closeStructuredPreview} title={t('common.close')}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <ZoomPanViewport captureTargetRef={structuredPreviewCapture.targetRef} viewportElementRef={structuredPreviewViewportRef} resetKey={structuredPreview?.markdown ?? ''}>
            <div data-capture-surface="structured-preview" className="transcript-preview-zoom-capture">
              <StructuredPreviewMarkdown contentRef={structuredPreviewCapture.contentRef} markdown={structuredPreview?.markdown ?? ''} components={structuredPreviewComponents} viewportRootRef={structuredPreviewViewportRef} />
            </div>
          </ZoomPanViewport>
        </div>
      </ModalShell>

      <ModalShell open={Boolean(codePreview)} onClose={closeCodePreview} widthClassName="max-w-[min(1280px,calc(100vw-40px))]" baseZIndex={1180} ariaLabel={t('codeMarkdown.previewAria')} overlayClassName="backdrop-blur-0 bg-black/18" panelClassName="code-markdown-code-preview-modal p-4 sm:p-5">
        <div className="relative flex max-h-[min(88vh,980px)] min-h-0 flex-col">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="section-label mb-1">{t('codeWorkspace.markdown')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('codeMarkdown.previewTitle')}</p>
                {codePreview && <span className="rounded-full border border-[color:var(--color-border)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{codePreviewLanguageLabel}</span>}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <ContentCaptureButton
                label={codePreviewCaptureLabel}
                status={codePreviewCapture.status}
                onCapture={() => {
                  void codePreviewCapture.capture()
                }}
              />
              <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={closeCodePreview} title={t('common.close')}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div ref={codePreviewCapture.targetRef} className="min-h-0 flex-1 overflow-auto rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-background-subtle)]">
            <article ref={codePreviewCapture.contentRef} className="code-markdown-content code-markdown-content--modal code-markdown-code-preview-content px-5 py-6">
              {codePreview ? (
                <SyntaxHighlighter language={codePreview.language} style={monacoTheme === 'vs-dark' ? oneDark : oneLight} PreTag="div" className="code-markdown-syntax-block code-markdown-syntax-block--modal" customStyle={{ margin: 0, borderRadius: 16, paddingTop: 16 }}>
                  {codePreview.codeText}
                </SyntaxHighlighter>
              ) : null}
            </article>
          </div>
        </div>
      </ModalShell>
    </div>
  )
})
