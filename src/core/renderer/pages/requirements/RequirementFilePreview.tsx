import { Check, Code2, Copy, Eye, FileCode2, FolderOpen } from 'lucide-react'
import { type CSSProperties, createElement, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileNodeKind, ProjectFileReadResult } from '../../../shared/types'
import { MonacoTextViewer, type MonacoTextViewerHandle } from '../../components/MonacoTextViewer'
import { ToolbarOverflowActions } from '../../components/ToolbarOverflowActions'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import type { InterpolationValues } from '../../i18n/messages'
import { CodeMarkdownTocButton } from '../code/CodeMarkdownTocButton'
import { copyTextToClipboard } from '../code/code.clipboard'
import { parseMarkdownDocument } from '../code/code.frontmatterParser'
import { buildYycWorkbenchPreviewUrl } from '../code/code.helpers'
import { createMarkdownComponents } from '../code/code.markdown'
import { resolveMarkdownLinkTargetWithRootFallback } from '../code/code.markdownLinkTarget'
import { revealMarkdownPreviewSourceLine } from '../code/code.markdownShared'
import { EditorRunToolbar } from '../code/EditorRunToolbar'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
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
  /** 预览内导航（Markdown 链接 / .yscene 交互跳转）；缺省回落到 onOpenInCodePage。 */
  onOpenFile?: (relativePath: string) => void
  /** Agent 右栏专属：给字时启用页面级字号覆盖，并给内容区打上右键字号作用域标记（需求页不传）。 */
  previewFont?: { markdownSize: number; sourceSize: number } | null
  t: (key: string, values?: InterpolationValues) => string
}

/**
 * 项目文件只读预览：与代码页共用同一套查看器（文本 Monaco、Markdown 预览/源码、图片、CSV、PDF、
 * DOCX、HTML、音视频、排除条目、场景），每种类型自带自己的工具栏按钮。
 */
export function RequirementFilePreview({ projectId, projectPath, relativePath, excludedNodeKind = null, revealLine = null, onRevealFolder, onOpenInCodePage, onOpenFile, previewFont = null, t }: RequirementFilePreviewProps) {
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
  }, [projectPath, relativePath, excludedNodeKind])

  useEffect(() => {
    if (markdownCopyStatus === 'idle') return
    const timer = window.setTimeout(() => setMarkdownCopyStatus('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [markdownCopyStatus])

  // 引用里的 `path:行号`：内容就绪后定位。Markdown 先在预览里滚到对应块，
  // 块没渲染时（如表内/折叠区）回落到源码视图定位；其余文本走 Monaco 只读视图定位 + 行高亮。
  useEffect(() => {
    if (!revealLine || state !== 'ready' || !result) return
    // 同一个令牌只定位一次：用户手动切预览/源码不会把自己拉回之前那行。
    if (revealAppliedTokenRef.current === revealLine.token) return
    const line = revealLine.line
    if (result.kind === 'markdown' && markdownMode === 'preview') {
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
    revealAppliedTokenRef.current = revealLine.token
  }, [revealLine, markdownMode, result, state])

  const file = result
  const markdownSource = file?.kind === 'markdown' ? file.content : ''
  const parsedMarkdownDoc = useMemo(() => (markdownSource ? parseMarkdownDocument(markdownSource) : null), [markdownSource])
  const { runActions, runAction } = useEditorRunActions({
    projectId,
    projectPath,
    activeRelativePath: excludedNodeKind ? null : relativePath,
    editorValue: file?.content ?? '',
  })

  const openLinkedFile = onOpenFile ?? onOpenInCodePage
  // 右栏字号落到内联 style：正文按偏好覆盖 roomy 的固定 13.5px，代码块用变量随正文缩放（需求页走 CSS 兜底值）。
  const fontScopeProps = (scope: 'markdown' | 'source') => (previewFont ? { 'data-preview-font-scope': scope } : {})
  const markdownArticleStyle = previewFont ? ({ fontSize: `${previewFont.markdownSize}px`, '--code-markdown-pre-font-size': `${Math.max(9, previewFont.markdownSize - 2)}px` } as CSSProperties) : undefined
  const markdownComponents = useMemo(
    () =>
      createMarkdownComponents({
        projectPath,
        activeRelativePath: relativePath,
        themeMode: effectiveTheme,
        enableMarkdownSyntaxHighlight: true,
        onProjectFileLinkClick: (linkPath, rootRelativeFallback) => {
          void resolveMarkdownLinkTargetWithRootFallback(projectPath, linkPath, rootRelativeFallback).then((target) => {
            if (target.kind !== 'file') return
            openLinkedFile(target.relativePath)
          })
        },
      }),
    [openLinkedFile, projectPath, relativePath, effectiveTheme],
  )

  if (excludedNodeKind) {
    return <FileExcludedViewer nodeKind={excludedNodeKind} projectPath={projectPath} relativePath={relativePath} />
  }

  if (state === 'loading') {
    return <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
  }

  if (state === 'error') {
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
      <div className="flex h-full min-h-0 flex-col">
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
          <div className="min-h-0 flex-1" {...fontScopeProps('markdown')}>
            <MonacoTextViewer ref={textViewerRef} value={file.content} filePath={relativePath} language={file.language || 'markdown'} readOnly focusOnReveal={false} modelNamespace="requirements-file-preview" stickyScroll fontSize={previewFont?.sourceSize} />
          </div>
        ) : (
          <div className="min-h-0 flex-1" {...fontScopeProps('markdown')}>
            <div ref={previewScrollRef} className="requirements-markdown-body requirements-markdown-body--roomy h-full min-h-0 overflow-y-auto">
              <article className="code-markdown-content" style={markdownArticleStyle}>
                <MarkdownPreviewSurface content={file.content} components={markdownComponents} forceRenderAllBlocks previewRootRef={previewScrollRef} />
              </article>
            </div>
          </div>
        )}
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
    <div className="relative h-full min-h-0" {...fontScopeProps('source')}>
      {runActions.length > 0 ? (
        <div className="pointer-events-none absolute right-3 top-2 z-20">
          <EditorRunToolbar actions={runActions} onRunAction={runAction} />
        </div>
      ) : null}
      <MonacoTextViewer ref={textViewerRef} value={file.content} filePath={relativePath} language={file.language || 'plaintext'} readOnly focusOnReveal={false} modelNamespace="requirements-file-preview" stickyScroll fontSize={previewFont?.sourceSize} />
    </div>
  )
}
