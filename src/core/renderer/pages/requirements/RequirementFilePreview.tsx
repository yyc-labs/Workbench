import { Check, Code2, Copy, Eye, FileCode2, FileText, FolderOpen, RotateCcw } from 'lucide-react'
import { type CSSProperties, createElement, type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileNodeKind, ProjectFileReadResult } from '../../../shared/types'
import { MonacoTextViewer, type MonacoTextViewerHandle } from '../../components/MonacoTextViewer'
import { ToolbarOverflowActions } from '../../components/ToolbarOverflowActions'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useReferenceFontSize } from '../../hooks/useReferenceFontSize'
import type { InterpolationValues } from '../../i18n/messages'
import { markdownPreviewZoom } from '../../lib/markdownPreviewFontSize'
import { type ReferenceFontKind, stepReferenceFontSize } from '../../lib/referenceFontSize'
import { CodeMarkdownTocButton } from '../code/CodeMarkdownTocButton'
import { copyTextToClipboard } from '../code/code.clipboard'
import { parseMarkdownDocument } from '../code/code.frontmatterParser'
import { buildYycWorkbenchPreviewUrl, inferLanguageFromRelativePath } from '../code/code.helpers'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownLinkMenuProvider } from '../code/code.markdownLinkMenu'
import { useMarkdownLinkOpenMode } from '../code/code.markdownLinkOpenMode'
import { resolveMarkdownLinkTargetWithRootFallback } from '../code/code.markdownLinkTarget'
import { revealMarkdownPreviewSourceLine } from '../code/code.markdownShared'
import { EditorRunToolbar } from '../code/EditorRunToolbar'
import { MarkdownFrontmatterMetaCard } from '../code/MarkdownFrontmatterMetaCard'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import type { TranscriptContentDrawerTarget } from '../code/TranscriptContentDrawer'
import { useCodeTranscriptMarkdown } from '../code/useCodeTranscriptMarkdown'
import { useEditorRunActions } from '../code/useEditorRunActions'
import { FileDocxViewer } from '../code/viewers/docx/FileDocxViewer'
import { FileCsvViewer } from '../code/viewers/FileCsvViewer'
import { FileExcludedViewer } from '../code/viewers/FileExcludedViewer'
import { FileHtmlViewer } from '../code/viewers/FileHtmlViewer'
import { FileImageViewer } from '../code/viewers/FileImageViewer'
import { FileMediaViewer } from '../code/viewers/FileMediaViewer'
import { FilePdfViewer } from '../code/viewers/FilePdfViewer'
import { FileUnsupportedViewer } from '../code/viewers/FileUnsupportedViewer'
import { resolveViewer } from '../code/viewers/fileViewers'
import { ReferenceFontSizeMenu } from '../transcript/ReferenceFontSizeMenu'

type PreviewState = 'loading' | 'ready' | 'error'
type MarkdownViewMode = 'preview' | 'source'
type CopyStatus = 'idle' | 'copied' | 'error'

type RequirementFilePreviewProps = {
  projectId: string
  projectPath: string
  relativePath: string
  /** 树里点开的排除条目：给目录/文件解释视图，不读取内容。 */
  excludedNodeKind?: ProjectFileNodeKind | null
  /** 外部引用带的行号：打开后定位并高亮该行（token 变更时重新定位）。 */
  revealLine?: { line: number; token: number } | null
  /** 树里点开目录/无预览能力的文件时给出的兜底动作。 */
  onRevealFolder: (relativePath: string) => void
  onOpenInCodePage: (relativePath: string) => void
  /** 预览内导航（Markdown 链接 / .yscene 交互跳转）；line 为链接自带的行号，缺省回落到 onOpenInCodePage。 */
  onOpenFile?: (relativePath: string, line?: number) => void
  /** md 链接右键「在工作区打开」（仅代码页工作区面板注入；不传则不改右键行为）。 */
  onOpenFileInWorkspace?: (relativePath: string, line?: number) => void
  /** md 链接右键「替换工作区最后一个面板」。 */
  onOpenFileInWorkspaceReplaceLast?: (relativePath: string, line?: number) => void
  /** md 链接右键「内容区切换文件」。 */
  onOpenInContentArea?: (relativePath: string, rootRelativeFallback: string | null, line?: number) => void
  /** 只读快照内容：直接提供文本时跳过磁盘读取，其余查看逻辑与普通文件预览一致（工作区快照面板使用）。 */
  contentOverride?: { content: string; capturedAt?: number } | null
  /** 转录 md 代码引用点击：命中转录文件且提供回调时改走转录同源链路。 */
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
  /** Agent 右栏专属：给字时启用页面级字号覆盖，并给内容区打上右键字号作用域标记（需求页不传）。 */
  previewFont?: { markdownSize: number; sourceSize: number } | null
  t: (key: string, values?: InterpolationValues) => string
}

/**
 * 项目文件只读预览：与代码页共用同一套查看器（文本 Monaco、Markdown 预览/源码、图片、CSV、PDF、
 * DOCX、HTML、音视频、排除条目、场景），每种类型自带自己的工具栏按钮。
 */
export function RequirementFilePreview({
  projectId,
  projectPath,
  relativePath,
  excludedNodeKind = null,
  revealLine = null,
  onRevealFolder,
  onOpenInCodePage,
  onOpenFile,
  onOpenFileInWorkspace,
  onOpenFileInWorkspaceReplaceLast,
  onOpenInContentArea,
  onOpenTranscriptReference,
  contentOverride = null,
  previewFont = null,
  t,
}: RequirementFilePreviewProps) {
  const effectiveTheme = useEffectiveTheme()
  const monacoTheme = effectiveTheme === 'dark' ? 'vs-dark' : 'vs'
  const [state, setState] = useState<PreviewState>('loading')
  const [result, setResult] = useState<ProjectFileReadResult | null>(null)
  const [errorMessage, setErrorMessage] = useState('')
  const [markdownMode, setMarkdownMode] = useState<MarkdownViewMode>('preview')
  const [markdownCopyStatus, setMarkdownCopyStatus] = useState<CopyStatus>('idle')
  const [htmlSource, setHtmlSource] = useState('')
  /** 图片/音视频的 `yyc-file://` 流式地址；PDF 则单独持字节（pdfjs 需要整份文档）。 */
  const [binarySourceUrl, setBinarySourceUrl] = useState<string | null>(null)
  const [binaryPdfBytes, setBinaryPdfBytes] = useState<Uint8Array | null>(null)
  const previewScrollRef = useRef<HTMLDivElement | null>(null)
  const markdownToolbarRef = useRef<HTMLDivElement | null>(null)
  const textViewerRef = useRef<MonacoTextViewerHandle | null>(null)
  /** 已定位过的 revealLine 令牌：避免无关重渲染/手动切视图时重复跳转。 */
  const revealAppliedTokenRef = useRef<number | null>(null)

  const overrideFile = useMemo<ProjectFileReadResult | null>(() => {
    if (!contentOverride) return null
    const lower = relativePath.toLowerCase()
    const kind = /\.(md|markdown|mdx|mdc)$/.test(lower) ? 'markdown' : /\.(csv|tsv)$/.test(lower) ? 'csv' : 'text'
    return {
      relativePath,
      content: contentOverride.content,
      size: contentOverride.content.length,
      mtimeMs: contentOverride.capturedAt ?? 0,
      language: inferLanguageFromRelativePath(relativePath),
      encoding: 'utf-8',
      kind,
    }
  }, [contentOverride, relativePath])
  const previewFile = overrideFile ?? result

  const transcriptMarkdown = useCodeTranscriptMarkdown({
    projectId,
    projectPath,
    relativePath,
    markdownSource: previewFile?.kind === 'markdown' ? previewFile.content : '',
    stripFrontmatter: true,
    onOpenTranscriptReference,
  })

  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换文件时重置视图状态（路径变化即触发）
  useEffect(() => {
    setMarkdownMode('preview')
    setMarkdownCopyStatus('idle')
    setHtmlSource('')
  }, [projectPath, relativePath])

  useEffect(() => {
    if (excludedNodeKind) {
      setResult(null)
      setState('ready')
      setErrorMessage('')
      return
    }
    if (contentOverride) return
    if (!projectPath || !relativePath) return
    let cancelled = false
    setState('loading')
    setErrorMessage('')
    setBinarySourceUrl(null)
    setBinaryPdfBytes(null)
    const startedAt = Date.now()
    console.log(`[file-preview:diag] read start ${relativePath}`)
    void window.electronAPI
      .readProjectFile(projectPath, relativePath)
      .then(async (read) => {
        if (cancelled) return
        console.log(`[file-preview:diag] read end ${relativePath} +${Date.now() - startedAt}ms kind=${read.kind}`)
        setResult(read)
        if (read.kind === 'html') setHtmlSource(read.content)
        // 二进制预览不再随读取返回 base64：媒体拿流式 URL，PDF 拿字节。
        if (read.kind === 'image' || read.kind === 'video' || read.kind === 'audio') {
          const stream = await window.electronAPI.prepareProjectFileBinaryStream(projectPath, relativePath)
          if (!cancelled) setBinarySourceUrl(stream.url)
        } else if (read.kind === 'pdf') {
          const bytes = await window.electronAPI.readProjectFileBinaryBytes(projectPath, relativePath)
          if (!cancelled) setBinaryPdfBytes(bytes.bytes)
        }
        if (cancelled) return
        setState('ready')
      })
      .catch((error) => {
        if (cancelled) return
        console.warn(`[file-preview:diag] read failed ${relativePath} +${Date.now() - startedAt}ms`, error)
        setErrorMessage(error instanceof Error ? error.message : String(error))
        setState('error')
      })
    return () => {
      cancelled = true
    }
  }, [contentOverride, projectPath, relativePath, excludedNodeKind])

  useEffect(() => {
    if (markdownCopyStatus === 'idle') return
    const timer = window.setTimeout(() => setMarkdownCopyStatus('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [markdownCopyStatus])

  // 引用里的 `path:行号`：内容就绪后定位。Markdown 先在预览里滚到对应块，
  // 块没渲染时（如表内/折叠区）回落到源码视图定位；其余文本走 Monaco 只读视图定位 + 行高亮。
  // 与转录引用定位同款：定位瞬间补一次扫光，是否触发一眼可见。
  useEffect(() => {
    if (!revealLine || !previewFile) return
    if (!overrideFile && state !== 'ready') return
    // 同一个令牌只定位一次：用户手动切预览/源码不会把自己拉回之前那行。
    if (revealAppliedTokenRef.current === revealLine.token) return
    const line = revealLine.line
    if (previewFile.kind === 'markdown' && markdownMode === 'preview') {
      const container = previewScrollRef.current
      if (!container || !revealMarkdownPreviewSourceLine(container, line)) {
        setMarkdownMode('source')
        return
      }
      revealAppliedTokenRef.current = revealLine.token
      return
    }
    textViewerRef.current?.revealPosition(line)
    textViewerRef.current?.highlightLine(line)
    textViewerRef.current?.flashLine(line)
    revealAppliedTokenRef.current = revealLine.token
  }, [markdownMode, overrideFile, previewFile, revealLine, state])

  const file = previewFile
  const markdownSource = file?.kind === 'markdown' ? file.content : ''
  const parsedMarkdownDoc = useMemo(() => (markdownSource ? parseMarkdownDocument(markdownSource) : null), [markdownSource])
  const { runActions, runAction } = useEditorRunActions({
    projectId,
    projectPath,
    activeRelativePath: excludedNodeKind ? null : relativePath,
    editorValue: file?.content ?? '',
  })

  const openLinkedFile = onOpenFile ? (relativePath: string, line?: number) => onOpenFile(relativePath, line) : (relativePath: string, _line?: number) => onOpenInCodePage(relativePath)
  // 右栏字号落到内联 style：正文按偏好覆盖 roomy 的固定 13.5px，代码块用变量随正文缩放（需求页走 CSS 兜底值）。
  const fontScopeProps = (scope: 'markdown' | 'source') => (previewFont ? { 'data-preview-font-scope': scope } : {})
  // 只读工作区快照复用转录「代码查看」的字号偏好：右键菜单与 Ctrl+滚轮，md/代码各一份。
  const snapshotReadOnly = Boolean(contentOverride)
  const [mdFontSize, setMdFontSize] = useReferenceFontSize('md')
  const [codeFontSize, setCodeFontSize] = useReferenceFontSize('code')
  const [referenceFontMenu, setReferenceFontMenu] = useState<{ x: number; y: number; kind: ReferenceFontKind } | null>(null)
  const referenceFontContainerRef = useRef<HTMLDivElement | null>(null)
  const handleReferenceFontContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, kind: ReferenceFontKind) => {
      if (!snapshotReadOnly || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      setReferenceFontMenu({ x: event.clientX, y: event.clientY, kind })
    },
    [snapshotReadOnly],
  )
  useEffect(() => {
    const node = referenceFontContainerRef.current
    if (!snapshotReadOnly || !node) return
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      const kind: ReferenceFontKind = markdownMode === 'preview' && file?.kind === 'markdown' ? 'md' : 'code'
      const next = stepReferenceFontSize(kind, kind === 'md' ? mdFontSize : codeFontSize, event.deltaY < 0 ? 1 : -1)
      if (kind === 'md') setMdFontSize(next)
      else setCodeFontSize(next)
    }
    node.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    return () => node.removeEventListener('wheel', handleWheel, { capture: true })
  }, [codeFontSize, file?.kind, markdownMode, mdFontSize, setCodeFontSize, setMdFontSize, snapshotReadOnly])
  const referenceFontMenuElement =
    snapshotReadOnly && referenceFontMenu ? (
      <ReferenceFontSizeMenu x={referenceFontMenu.x} y={referenceFontMenu.y} kind={referenceFontMenu.kind} value={referenceFontMenu.kind === 'md' ? mdFontSize : codeFontSize} onChange={referenceFontMenu.kind === 'md' ? setMdFontSize : setCodeFontSize} onClose={() => setReferenceFontMenu(null)} />
    ) : null
  const markdownArticleStyle = previewFont ? ({ fontSize: `${previewFont.markdownSize}px`, '--code-markdown-pre-font-size': `${Math.max(9, previewFont.markdownSize - 2)}px` } as CSSProperties) : snapshotReadOnly ? ({ zoom: markdownPreviewZoom(mdFontSize) } as CSSProperties) : undefined
  const handleOpenWorkspaceLink = useCallback(
    (linkPath: string, rootRelativeFallback: string | null, line?: number, replaceLast = false) => {
      const open = replaceLast ? onOpenFileInWorkspaceReplaceLast : onOpenFileInWorkspace
      if (!open) return
      void resolveMarkdownLinkTargetWithRootFallback(projectPath, linkPath, rootRelativeFallback).then((target) => {
        if (target.kind !== 'file') return
        open(target.relativePath, line)
      })
    },
    [onOpenFileInWorkspace, onOpenFileInWorkspaceReplaceLast, projectPath],
  )
  const [linkOpenMode] = useMarkdownLinkOpenMode()
  const transcriptActive = transcriptMarkdown.active
  const transcriptRendered = transcriptMarkdown.transcriptRendered
  const transcriptMarkdownContent = transcriptMarkdown.markdown
  const transcriptInternalLinkClick = transcriptMarkdown.onInternalLinkClick
  const transcriptProjectLinkClick = transcriptMarkdown.onProjectFileLinkClick
  const transcriptSyntaxHighlight = transcriptMarkdown.enableMarkdownSyntaxHighlight
  // 点击回调常随 session / 父组件渲染换身份；经 ref 间接调用，避免 components 重建导致预览子树重挂、滚动归零。
  const transcriptInternalLinkClickRef = useRef(transcriptInternalLinkClick)
  transcriptInternalLinkClickRef.current = transcriptInternalLinkClick
  const dispatchProjectLinkClickRef = useRef<(linkPath: string, rootRelativeFallback?: string | null, line?: number) => void>(() => {})
  dispatchProjectLinkClickRef.current = (linkPath, rootRelativeFallback, line) => {
    if (linkOpenMode === 'workspace' || linkOpenMode === 'workspace-replace-last') {
      if (transcriptRendered) {
        transcriptProjectLinkClick(linkPath, rootRelativeFallback, line)
        return
      }
      if (linkOpenMode === 'workspace' && onOpenFileInWorkspace) {
        handleOpenWorkspaceLink(linkPath, rootRelativeFallback ?? null, line)
        return
      }
      if (linkOpenMode === 'workspace-replace-last' && onOpenFileInWorkspaceReplaceLast) {
        handleOpenWorkspaceLink(linkPath, rootRelativeFallback ?? null, line, true)
        return
      }
      if (onOpenFileInWorkspace) {
        handleOpenWorkspaceLink(linkPath, rootRelativeFallback ?? null, line)
        return
      }
    }
    void resolveMarkdownLinkTargetWithRootFallback(projectPath, linkPath, rootRelativeFallback).then((target) => {
      if (target.kind !== 'file') return
      openLinkedFile(target.relativePath, line)
    })
  }
  const markdownBodyLineOffset = transcriptRendered ? 0 : (parsedMarkdownDoc?.markdownBodyLineOffset ?? 0)
  const markdownComponents = useMemo(
    () =>
      createMarkdownComponents({
        projectPath,
        activeRelativePath: transcriptRendered ? null : relativePath,
        lineOffset: markdownBodyLineOffset,
        themeMode: effectiveTheme,
        enableMarkdownSyntaxHighlight: transcriptRendered ? transcriptSyntaxHighlight : true,
        onInternalLinkClick: transcriptRendered ? (href) => transcriptInternalLinkClickRef.current(href) : undefined,
        onProjectFileLinkClick: (linkPath, rootRelativeFallback, line) => dispatchProjectLinkClickRef.current(linkPath, rootRelativeFallback, line),
      }),
    [effectiveTheme, markdownBodyLineOffset, projectPath, relativePath, transcriptRendered, transcriptSyntaxHighlight],
  )

  if (excludedNodeKind) {
    return <FileExcludedViewer nodeKind={excludedNodeKind} projectPath={projectPath} relativePath={relativePath} />
  }

  if (!overrideFile && state === 'loading') {
    return <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
  }

  if (!overrideFile && state === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
        <FileCode2 className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
        <p className="text-xs text-[color:var(--color-foreground)]">{t('requirement.viewer.readFailed')}</p>
        <p className="max-w-[420px] break-all text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{errorMessage}</p>
      </div>
    )
  }

  if (!file) return null

  const RegisteredViewer = resolveViewer(relativePath)?.component ?? null
  if (RegisteredViewer) {
    return <div className="h-full min-h-0">{createElement(RegisteredViewer, { source: file.content, projectPath, relativePath, monacoTheme, onOpenFile: openLinkedFile })}</div>
  }

  if (file.kind === 'image') {
    if (!binarySourceUrl) return null
    return <FileImageViewer src={binarySourceUrl} projectPath={projectPath} relativePath={relativePath} monacoTheme={monacoTheme} />
  }

  if (file.kind === 'pdf') {
    if (!binaryPdfBytes) return null
    return <FilePdfViewer bytes={binaryPdfBytes} projectPath={projectPath} relativePath={relativePath} />
  }

  if ((file.kind === 'video' || file.kind === 'audio') && binarySourceUrl) {
    return <FileMediaViewer src={binarySourceUrl} kind={file.kind} projectPath={projectPath} relativePath={relativePath} />
  }

  if (file.kind === 'docx') {
    return <FileDocxViewer projectPath={projectPath} relativePath={relativePath} />
  }

  if (file.kind === 'csv') {
    return <FileCsvViewer sourceText={file.content} projectPath={projectPath} relativePath={relativePath} monacoTheme={monacoTheme} />
  }

  if (file.kind === 'html') {
    return <FileHtmlViewer previewUrl={buildYycWorkbenchPreviewUrl(projectId, relativePath)} sourceHtml={htmlSource} projectPath={projectPath} relativePath={relativePath} monacoTheme={monacoTheme} activeLanguage={file.language || 'html'} onChange={setHtmlSource} onSave={() => undefined} />
  }

  if (file.kind === 'unsupported') {
    return <FileUnsupportedViewer size={file.size} mtimeMs={file.mtimeMs} projectPath={projectPath} relativePath={relativePath} unsupportedReason={file.unsupportedReason} />
  }

  if (file.kind === 'markdown') {
    return (
      <div ref={referenceFontContainerRef} className="flex h-full min-h-0 flex-col" data-text-context-menu={snapshotReadOnly ? 'off' : undefined}>
        <div ref={markdownToolbarRef} className="code-editor-preview-toolbar">
          <span className="shrink-0 text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.markdown')}</span>
          <ToolbarOverflowActions
            toolbarRef={markdownToolbarRef}
            className="code-editor-preview-toolbar-actions shrink-0"
            actions={
              <>
                <div className="code-editor-preview-mode-group">
                  <button type="button" className={`code-editor-preview-mode-btn ${markdownMode === 'preview' ? 'is-active' : ''}`} onClick={() => setMarkdownMode('preview')} title={t('codeWorkspace.preview')}>
                    <Eye className="h-3.5 w-3.5" />
                    {t('codeWorkspace.preview')}
                  </button>
                  <button type="button" className={`code-editor-preview-mode-btn ${markdownMode === 'source' ? 'is-active' : ''}`} onClick={() => setMarkdownMode('source')} title={t('codeWorkspace.sourceView')}>
                    <Code2 className="h-3.5 w-3.5" />
                    {t('codeWorkspace.sourceView')}
                  </button>
                </div>
                {transcriptActive ? (
                  <button
                    type="button"
                    className={`code-editor-preview-mode-btn ${transcriptMarkdown.renderMode === 'original' ? 'is-active' : ''}`}
                    onClick={transcriptMarkdown.toggleRenderMode}
                    title={transcriptMarkdown.renderMode === 'transcript' ? t('codeWorkspace.transcriptRestoreOriginal') : t('codeWorkspace.transcriptRenderTranscript')}
                  >
                    {transcriptMarkdown.renderMode === 'transcript' ? <RotateCcw className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}
                    {transcriptMarkdown.renderMode === 'transcript' ? t('codeWorkspace.transcriptRestoreOriginal') : t('codeWorkspace.transcriptRenderTranscript')}
                  </button>
                ) : null}
                <CodeMarkdownTocButton parsedMarkdownDoc={parsedMarkdownDoc} previewMode={markdownMode === 'preview' ? 'preview' : 'edit'} previewScrollRef={previewScrollRef} onRevealSourceLine={(lineNumber) => textViewerRef.current?.revealPosition(lineNumber)} />
                <button
                  type="button"
                  className="code-editor-preview-mode-btn"
                  onClick={() => {
                    void copyTextToClipboard(file.content).then((copied) => setMarkdownCopyStatus(copied ? 'copied' : 'error'))
                  }}
                  title={markdownCopyStatus === 'error' ? t('codeWorkspace.copyMarkdownFailed') : t('codeWorkspace.copyMarkdown')}
                >
                  {markdownCopyStatus === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {markdownCopyStatus === 'copied' ? t('codeWorkspace.copyMarkdownCopied') : markdownCopyStatus === 'error' ? t('codeWorkspace.copyMarkdownFailed') : t('codeWorkspace.copyMarkdown')}
                </button>
              </>
            }
          />
        </div>
        {markdownMode === 'source' ? (
          <div className="min-h-0 flex-1" {...fontScopeProps('markdown')} onContextMenu={(event) => handleReferenceFontContextMenu(event, 'code')}>
            <MonacoTextViewer
              ref={textViewerRef}
              value={file.content}
              filePath={relativePath}
              language={file.language || 'markdown'}
              readOnly
              focusOnReveal={false}
              modelNamespace="requirements-file-preview"
              stickyScroll
              disableContextMenu={snapshotReadOnly}
              fontSize={previewFont?.sourceSize ?? (snapshotReadOnly ? codeFontSize : undefined)}
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1" {...fontScopeProps('markdown')}>
            <div ref={previewScrollRef} className="requirements-markdown-body requirements-markdown-body--roomy h-full min-h-0 overflow-y-auto" onContextMenu={(event) => handleReferenceFontContextMenu(event, 'md')}>
              <MarkdownLinkMenuProvider
                onOpenInWorkspace={onOpenFileInWorkspace ? (relativePath, rootRelativeFallback, line) => handleOpenWorkspaceLink(relativePath, rootRelativeFallback, line) : undefined}
                onOpenInWorkspaceReplaceLast={transcriptRendered ? transcriptProjectLinkClick : onOpenFileInWorkspaceReplaceLast ? (relativePath, rootRelativeFallback, line) => handleOpenWorkspaceLink(relativePath, rootRelativeFallback, line, true) : undefined}
                onOpenInContentArea={onOpenInContentArea}
              >
                <article className="code-markdown-content" style={markdownArticleStyle}>
                  <MarkdownFrontmatterMetaCard parsedMarkdownDoc={parsedMarkdownDoc} isMdcFile={/\.mdc$/i.test(relativePath)} />
                  <MarkdownPreviewSurface content={transcriptRendered ? transcriptMarkdownContent : (parsedMarkdownDoc?.markdownBody ?? file.content)} components={markdownComponents} forceRenderAllBlocks previewRootRef={previewScrollRef} />
                </article>
              </MarkdownLinkMenuProvider>
            </div>
          </div>
        )}
        {referenceFontMenuElement}
      </div>
    )
  }

  const previewable = file.kind === 'text' || file.encoding === 'utf-8'
  if (!previewable) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <FileCode2 className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
        <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.viewer.unsupported')}</p>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => onOpenInCodePage(relativePath)} className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)]">
            <FileCode2 className="h-3.5 w-3.5" />
            {t('requirement.viewer.openInCode')}
          </button>
          <button type="button" onClick={() => onRevealFolder(relativePath)} className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
            <FolderOpen className="h-3.5 w-3.5" />
            {t('requirement.viewer.reveal')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div ref={referenceFontContainerRef} className="relative h-full min-h-0" {...fontScopeProps('source')} onContextMenu={(event) => handleReferenceFontContextMenu(event, 'code')}>
      {runActions.length > 0 ? (
        <div className="pointer-events-none absolute right-3 top-2 z-20">
          <EditorRunToolbar actions={runActions} onRunAction={runAction} />
        </div>
      ) : null}
      <MonacoTextViewer
        ref={textViewerRef}
        value={file.content}
        filePath={relativePath}
        language={file.language || 'plaintext'}
        readOnly
        focusOnReveal={false}
        modelNamespace="requirements-file-preview"
        stickyScroll
        disableContextMenu={snapshotReadOnly}
        fontSize={previewFont?.sourceSize ?? (snapshotReadOnly ? codeFontSize : undefined)}
      />
      {referenceFontMenuElement}
    </div>
  )
}
