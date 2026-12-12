import { AlertCircle, Code2, ExternalLink, Eye, GitCompareArrows, LoaderCircle, LocateFixed, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CodeSnapshotContentResult } from '../../../shared/codeSnapshot/types'
import type { TranscriptReference } from '../../../shared/types'
import { FileIcon } from '../../components/FileIcon'
import { MonacoTextViewer, type MonacoTextViewerHandle } from '../../components/MonacoTextViewer'
import { Tooltip } from '../../components/ui/tooltip'
import { toast } from '../../components/ui/toast'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { markdownPreviewZoom } from '../../lib/markdownPreviewFontSize'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { normalizeReferenceFontSize, readReferenceFontSize, saveReferenceFontSize, stepReferenceFontSize, type ReferenceFontKind } from '../../lib/referenceFontSize'
import { useAppStore } from '../../stores/appStore'
import { inferLanguageFromRelativePath } from '../code/code.helpers'
import { parseMarkdownDocument } from '../code/code.frontmatterParser'
import { createMarkdownComponents, shouldDisableMarkdownSyntaxHighlight } from '../code/code.markdown'
import { sweepMarkdownPreviewSourceLine } from '../code/code.markdownShared'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { DetailGitDiffEditor } from '../detail/DetailGitDiffEditor'
import { ReferenceFontSizeMenu } from './ReferenceFontSizeMenu'

type TranscriptReferencePanelProps = {
  projectId: string
  projectPath: string
  projectName: string
  reference: TranscriptReference | null
  /** card：作为折叠轨浮层卡片内容渲染，外框由卡片壳提供。 */
  variant?: 'column' | 'card'
  /** 全出血页面追加的栏位样式（如紧靠式的分隔线）。 */
  className?: string
  onClose: () => void
  onOpenInCodeWorkspace: (payload: { relativePath: string; lineNumber: number; column: number }) => Promise<void> | void
}

type PanelState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error'
type ReferenceContentView = 'preview' | 'source'

/** 目标行滚动到距顶部多少行：与编辑器定位手感一致，保留一点上下文。 */
const REFERENCE_REVEAL_TOP_OFFSET_LINES = 8
/** 预览定位扫光可能早于 deferred 内容落地，失败后按这个节奏补试。 */
const PREVIEW_SWEEP_RETRY_MS = 80
const PREVIEW_SWEEP_MAX_ATTEMPTS = 8

function isMarkdownReferencePath(relativePath: string): boolean {
  return /\.(md|markdown|mdx|mdc)$/i.test(relativePath)
}

function buildReferenceLabel(reference: TranscriptReference): string {
  const line = reference.lineNumber ?? 1
  const column = reference.column ? `:${reference.column}` : ''
  return `${reference.relativePath}:${line}${column}`
}

/** 快照时间戳压成 `2026-11-26 15:04`，头部胶囊里够用即可，不做完整日期组件。 */
function formatCapturedAt(value: number | undefined): string {
  if (!value || !Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  const pad = (input: number) => String(input).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function countLines(content: string): number {
  if (!content) return 0
  return content.split('\n').length
}

type PanelActionButtonProps = {
  label: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  children: React.ReactNode
}

/** 面板工具条按钮：单行头部里的轻量图标按钮，标题即 tooltip。 */
function PanelActionButton({ label, onClick, disabled = false, active = false, children }: PanelActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
        active ? 'bg-[color:var(--color-primary)] text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
      }`}
    >
      {children}
    </button>
  )
}

type ReferenceModeButtonProps = {
  active: boolean
  label: string
  onClick: () => void
  children: React.ReactNode
}

/** 预览/源码分段按钮：与转录正文的模式切换同一套激活态。 */
function ReferenceModeButton({ active, label, onClick, children }: ReferenceModeButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={label}
      className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors ${active ? 'bg-[color:var(--color-primary)] text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
    >
      {children}
    </button>
  )
}

/** 面板字号偏好：写入即持久化到 localStorage，所有转录共用；代码与 md 各一份。 */
function useReferenceFontSize(kind: ReferenceFontKind): [number, (next: number) => void] {
  const [value, setValue] = useState(() => readReferenceFontSize(kind))
  const commit = useCallback(
    (next: number) => {
      const normalized = normalizeReferenceFontSize(kind, next)
      setValue(normalized)
      saveReferenceFontSize(kind, normalized)
    },
    [kind],
  )
  return [value, commit]
}

/**
 * 转录引用的「代码查看」面板：与转录正文并列的第三列，也可作为折叠轨浮层卡片内容。
 * 单行头部只放文件名/行号/快照来源与动作；md 引用默认渲染预览，可切回 Monaco 源码。
 */
export function TranscriptReferencePanel({ projectId, projectPath, projectName, reference, variant = 'column', className, onClose, onOpenInCodeWorkspace }: TranscriptReferencePanelProps) {
  const { t } = useI18n()
  const isCard = variant === 'card'
  const [status, setStatus] = useState<PanelState>(() => (reference ? 'loading' : 'idle'))
  const [fileContent, setFileContent] = useState('')
  const [fileLanguage, setFileLanguage] = useState('plaintext')
  const [readError, setReadError] = useState<string | null>(null)
  const [isOpeningCodeWorkspace, setIsOpeningCodeWorkspace] = useState(false)
  const [snapshot, setSnapshot] = useState<CodeSnapshotContentResult | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [view, setView] = useState<'preview' | 'compare'>('preview')
  const [contentView, setContentView] = useState<ReferenceContentView>('source')
  const [isComparing, setIsComparing] = useState(false)
  const [isBackfilling, setIsBackfilling] = useState(false)
  const viewerRef = useRef<MonacoTextViewerHandle | null>(null)
  const previewScrollRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const effectiveTheme = useEffectiveTheme()
  const [codeFontSize, setCodeFontSize] = useReferenceFontSize('code')
  const [mdFontSize, setMdFontSize] = useReferenceFontSize('md')
  const [fontMenu, setFontMenu] = useState<{ x: number; y: number } | null>(null)

  const refKey = reference?.refKey ?? ''
  const lineNumber = reference?.lineNumber ?? 1
  const column = reference?.column ?? 1
  const loadSnapshotContent = useAppStore((s) => s.loadSnapshotContent)
  const compareSnapshotWithLive = useAppStore((s) => s.compareSnapshotWithLive)
  const closeSnapshotCompare = useAppStore((s) => s.closeSnapshotCompare)
  const backfillSnapshot = useAppStore((s) => s.backfillSnapshot)
  const comparison = useAppStore((s) => (refKey ? s.snapshotCompareByKey[refKey] : undefined))

  const totalLines = countLines(fileContent)
  const isMarkdownReference = reference ? isMarkdownReferencePath(reference.relativePath) : false
  const parsedMarkdownDoc = useMemo(() => (isMarkdownReference ? parseMarkdownDocument(fileContent) : null), [fileContent, isMarkdownReference])
  const markdownPreviewContent = parsedMarkdownDoc?.hasFrontmatter ? parsedMarkdownDoc.markdownBody : fileContent
  const markdownBodyLineOffset = parsedMarkdownDoc?.markdownBodyLineOffset ?? 0
  const enableMarkdownSyntaxHighlight = useMemo(() => !shouldDisableMarkdownSyntaxHighlight(markdownPreviewContent), [markdownPreviewContent])
  const isMarkdownPreviewVisible = Boolean(reference && isMarkdownReference && contentView === 'preview' && view === 'preview')

  useEffect(() => {
    if (!reference) {
      setStatus('idle')
      setFileContent('')
      setReadError(null)
      setSnapshot(null)
      return
    }

    let cancelled = false
    setStatus('loading')
    setFileContent('')
    setReadError(null)
    setSnapshot(null)
    setView('preview')
    setContentView(isMarkdownReferencePath(reference.relativePath) ? 'preview' : 'source')
    closeSnapshotCompare(reference.refKey)

    // 优先读快照（引用创建那一刻的版本）；主进程在快照不可用时自己回退实时文件并标注来源。
    void loadSnapshotContent(reference.refKey, { projectId, relativePath: reference.relativePath }).then((result) => {
      if (cancelled || !result) return
      setSnapshot(result)
      if (typeof result.content === 'string') {
        setFileContent(result.content)
        setFileLanguage(inferLanguageFromRelativePath(result.sourcePath || reference.relativePath))
        setStatus('ready')
        return
      }
      if (result.fileMissing) {
        setStatus('not-found')
        return
      }
      setReadError(result.error ?? null)
      setStatus('error')
    })

    return () => {
      cancelled = true
    }
  }, [closeSnapshotCompare, loadSnapshotContent, projectId, reference, reloadTick])

  const markdownComponents = useMemo(() => {
    if (!reference) return {}
    return createMarkdownComponents({
      activeRelativePath: reference.relativePath,
      enableMarkdownSyntaxHighlight,
      lineOffset: markdownBodyLineOffset,
      onProjectFileLinkClick: (relativePath, _fallback, line) => {
        void onOpenInCodeWorkspace({ relativePath, lineNumber: line ?? 1, column: 1 })
      },
      projectPath,
      themeMode: effectiveTheme,
    })
  }, [effectiveTheme, enableMarkdownSyntaxHighlight, markdownBodyLineOffset, onOpenInCodeWorkspace, projectPath, reference])

  /** 源码态：整行高亮保留，定位瞬间补一次扫光。 */
  const revealInSourceView = () => {
    viewerRef.current?.revealPosition(lineNumber, column, REFERENCE_REVEAL_TOP_OFFSET_LINES)
    viewerRef.current?.highlightLine(lineNumber)
    viewerRef.current?.flashLine(lineNumber)
  }

  const revealTargetLine = () => {
    if (isMarkdownPreviewVisible) {
      const container = previewScrollRef.current
      if (container) sweepMarkdownPreviewSourceLine(container, lineNumber)
      return
    }
    revealInSourceView()
  }

  useEffect(() => {
    if (status !== 'ready' || !reference || !isMarkdownPreviewVisible) return
    let cancelled = false
    let attempts = 0
    let timer = 0
    const trySweep = () => {
      if (cancelled) return
      const container = previewScrollRef.current
      if (container && sweepMarkdownPreviewSourceLine(container, lineNumber)) return
      attempts += 1
      if (attempts < PREVIEW_SWEEP_MAX_ATTEMPTS) {
        timer = window.setTimeout(trySweep, PREVIEW_SWEEP_RETRY_MS)
      }
    }
    timer = window.setTimeout(trySweep, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [isMarkdownPreviewVisible, lineNumber, markdownPreviewContent, reference, status])

  useEffect(() => {
    if (status !== 'ready' || !reference || isMarkdownPreviewVisible) return
    const timer = window.setTimeout(() => {
      revealInSourceView()
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [column, isMarkdownPreviewVisible, lineNumber, reference, status])

  const activeFontKind: ReferenceFontKind = isMarkdownPreviewVisible ? 'md' : 'code'

  // Ctrl+滚轮缩放：捕获阶段拦下，避免 Monaco 滚轮/页面缩放抢走；数值与右键菜单同一份偏好。
  useEffect(() => {
    const node = bodyRef.current
    if (!node) return
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || view === 'compare' || status !== 'ready') return
      event.preventDefault()
      event.stopPropagation()
      const kind: ReferenceFontKind = isMarkdownPreviewVisible ? 'md' : 'code'
      const current = kind === 'md' ? mdFontSize : codeFontSize
      const next = stepReferenceFontSize(kind, current, event.deltaY < 0 ? 1 : -1)
      if (kind === 'md') setMdFontSize(next)
      else setCodeFontSize(next)
    }
    node.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    return () => node.removeEventListener('wheel', handleWheel, { capture: true })
  }, [codeFontSize, isMarkdownPreviewVisible, mdFontSize, setCodeFontSize, setMdFontSize, status, view])

  /** 代码/预览区右键改字号；对比视图保持页面原有的右键菜单。 */
  const handleBodyContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (view === 'compare' || status !== 'ready') return
    event.preventDefault()
    event.stopPropagation()
    setFontMenu({ x: event.clientX, y: event.clientY })
  }

  const hasSnapshot = snapshot?.source === 'snapshot'
  /** 记录说抓到过、对象却读不出来（清库、损坏）：补抓它损失不了任何历史。 */
  const isSnapshotBroken = Boolean(snapshot && (snapshot.source === 'snapshot-corrupt' || (snapshot.source === 'snapshot-missing' && snapshot.captureState === 'ok')))
  /** 入口只在「该有快照却没有」时出现；已定格的快照没有任何覆盖路径。 */
  const canBackfill = Boolean(snapshot && !hasSnapshot && snapshot.captureState !== 'skipped')
  const sourceLabel = (() => {
    if (!snapshot) return t('referenceDrawer.filePreviewLoading')
    if (snapshot.source === 'snapshot') return t('referenceDrawer.sourceSnapshot', { date: formatCapturedAt(snapshot.capturedAt) || '—' })
    if (snapshot.captureState === 'pending') return t('referenceDrawer.sourcePending')
    if (snapshot.captureState === 'skipped') return t('referenceDrawer.sourceNotCaptured')
    if (snapshot.captureState === 'failed') return t('referenceDrawer.sourceCorrupt')
    if (snapshot.source === 'snapshot-corrupt') return t('referenceDrawer.sourceCorrupt')
    return t('referenceDrawer.sourceLive')
  })()

  const handleToggleCompare = () => {
    if (!reference) return
    if (view === 'compare') {
      setView('preview')
      closeSnapshotCompare(reference.refKey)
      return
    }
    setView('compare')
    setIsComparing(true)
    void compareSnapshotWithLive(reference.refKey, { projectId, relativePath: reference.relativePath }).finally(() => setIsComparing(false))
  }

  const handleBackfill = () => {
    if (!reference) return
    setIsBackfilling(true)
    void backfillSnapshot({
      projectId,
      sessionId: reference.sessionId,
      refKey: reference.refKey,
      relativePath: reference.relativePath,
      startLine: lineNumber,
      endLine: lineNumber,
      trigger: 'editor',
      force: isSnapshotBroken,
    })
      .then((result) => {
        if (result?.ok) {
          toast.success(t('referenceDrawer.backfillDone'), {
            description: result.byteSize ? `${result.byteSize} B` : undefined,
          })
          closeSnapshotCompare(reference.refKey)
          setReloadTick((tick) => tick + 1)
          return
        }
        if (result?.captureState === 'skipped') {
          toast.info(t('referenceDrawer.sourceNotCaptured'))
          setReloadTick((tick) => tick + 1)
          return
        }
        toast.error(t('referenceDrawer.backfillFailed'), { description: result?.error })
      })
      .finally(() => {
        setIsBackfilling(false)
      })
  }

  if (!reference) return null

  const lineLabel = `:${lineNumber}${reference.column ? `:${reference.column}` : ''}`
  const fileMetaLabel = t('referenceDrawer.fullFileMeta', { language: fileLanguage, lines: totalLines, target: `${lineNumber}${reference.column ? `:${reference.column}` : ''}` })
  const filenameTooltip = (
    <span className="block max-w-[420px]">
      <span className="block break-all font-mono text-[11.5px]">{buildReferenceLabel(reference)}</span>
      <span className="mt-1 block text-[11px] text-[color:var(--color-muted-foreground)]">
        {projectName} · {fileMetaLabel}
      </span>
    </span>
  )

  return (
    <aside className={`flex h-full min-h-0 w-full flex-col overflow-hidden ${isCard ? 'bg-transparent' : 'project-flush-side'} ${className ?? ''}`} aria-label={t('referenceDrawer.panelTitle')}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[color:var(--color-border)] px-3.5 py-2">
        <FileIcon path={reference.relativePath} className="h-3.5 w-3.5" />
        <Tooltip content={filenameTooltip} side="bottom" align="start" className="min-w-[4.5em] shrink">
          <span className="block truncate font-mono text-[13px] font-semibold text-[color:var(--color-foreground)]">{fileNameFromRelativePath(reference.relativePath)}</span>
        </Tooltip>
        <span className="shrink-0 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] px-1.5 py-0.5 font-mono text-[10.5px] text-[color:var(--color-muted-foreground)]">{lineLabel}</span>
        <span
          className={`min-w-0 shrink truncate rounded-full border px-2 py-0.5 text-[10px] ${
            hasSnapshot ? 'border-[color:var(--color-border)] bg-[color:color-mix(in_srgb,var(--color-primary)_12%,var(--color-card))] text-[color:var(--color-foreground)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] text-[color:var(--color-muted-foreground)]'
          }`}
          title={t('referenceDrawer.sourceHint')}
        >
          {sourceLabel}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {isMarkdownReference && view !== 'compare' ? (
            <div className="quiet-control inline-flex items-center gap-0.5 rounded-full border border-[color:var(--color-border)] p-0.5">
              <ReferenceModeButton active={contentView === 'preview'} label={t('referenceDrawer.mdPreview')} onClick={() => setContentView('preview')}>
                <Eye className="h-3 w-3" />
                {t('referenceDrawer.mdPreview')}
              </ReferenceModeButton>
              <ReferenceModeButton active={contentView === 'source'} label={t('referenceDrawer.mdSource')} onClick={() => setContentView('source')}>
                <Code2 className="h-3 w-3" />
                {t('referenceDrawer.mdSource')}
              </ReferenceModeButton>
            </div>
          ) : null}
          <PanelActionButton label={view === 'compare' ? t('referenceDrawer.compareBack') : t('referenceDrawer.compareWithLive')} onClick={handleToggleCompare} disabled={!hasSnapshot || status !== 'ready'} active={view === 'compare'}>
            <GitCompareArrows className="h-3.5 w-3.5" />
          </PanelActionButton>
          {canBackfill ? (
            <PanelActionButton label={isBackfilling ? t('referenceDrawer.backfillBusy') : t('referenceDrawer.backfillHint')} onClick={handleBackfill} disabled={isBackfilling || !reference.relativePath}>
              <RefreshCw className={`h-3.5 w-3.5 ${isBackfilling ? 'animate-spin' : ''}`} />
            </PanelActionButton>
          ) : null}
          <PanelActionButton label={t('referenceDrawer.locateLine', { line: lineNumber })} onClick={revealTargetLine} disabled={status !== 'ready'}>
            <LocateFixed className="h-3.5 w-3.5" />
          </PanelActionButton>
          <PanelActionButton
            label={t('referenceDrawer.openInCodeWorkspace')}
            disabled={isOpeningCodeWorkspace}
            onClick={() => {
              setIsOpeningCodeWorkspace(true)
              Promise.resolve(
                onOpenInCodeWorkspace({
                  relativePath: reference.relativePath,
                  lineNumber,
                  column,
                }),
              ).finally(() => setIsOpeningCodeWorkspace(false))
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </PanelActionButton>
          <PanelActionButton label={t('common.close')} onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </PanelActionButton>
        </div>
      </div>

      <div ref={bodyRef} className="min-h-0 flex-1" onContextMenu={handleBodyContextMenu}>
        {view === 'compare' ? (
          <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--color-border)] bg-[color:var(--color-card)]/44 px-3.5 py-2">
              <p className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('referenceDrawer.compareTitle')}</p>
              {comparison?.liveFileMissing && <p className="text-[10.5px] text-[color:var(--color-warning)]">{t('referenceDrawer.compareLiveMissing')}</p>}
            </div>
            <div className="min-h-0 flex-1">
              {isComparing || !comparison ? (
                <div className="flex h-full items-center justify-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                  {t('referenceDrawer.compareBusy')}
                </div>
              ) : !comparison.snapshotContent ? (
                <div className="flex h-full items-center justify-center px-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('referenceDrawer.compareNoSnapshot')}</div>
              ) : (
                <DetailGitDiffEditor filePath={reference.relativePath} original={comparison.snapshotContent} modified={comparison.liveContent ?? ''} />
              )}
            </div>
          </div>
        ) : (
          <>
            {status === 'loading' && (
              <div className="flex h-full items-center justify-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
                <LoaderCircle className="h-4 w-4 animate-spin" />
                {t('referenceDrawer.loadingPreview')}
              </div>
            )}

            {status === 'not-found' && (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                <TriangleAlert className="h-10 w-10 text-[color:var(--color-warning)]" />
                <div>
                  <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('referenceDrawer.fileNotFound')}</p>
                  <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{t('referenceDrawer.fileNotFoundHint')}</p>
                  {readError && <p className="mt-2 text-[11px] text-[color:var(--color-muted-foreground)]">{readError}</p>}
                </div>
              </div>
            )}

            {status === 'error' && (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                <AlertCircle className="h-10 w-10 text-[color:var(--color-destructive)]" />
                <div>
                  <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('referenceDrawer.fileLoadError')}</p>
                  <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{t('referenceDrawer.fileLoadErrorHint')}</p>
                  {readError && <p className="mt-2 text-[11px] text-[color:var(--color-destructive)]">{readError}</p>}
                </div>
              </div>
            )}

            {status === 'ready' &&
              (isMarkdownPreviewVisible ? (
                <div ref={previewScrollRef} className="code-editor-pane code-editor-pane--preview code-markdown-preview-scroll-root h-full min-h-0 bg-[color:var(--color-card)]" style={{ '--markdown-preview-side-gap': '16px' } as CSSProperties}>
                  <article className="code-markdown-content code-markdown-content--viewport-scroll" style={{ zoom: markdownPreviewZoom(mdFontSize) }}>
                    <MarkdownPreviewSurface components={markdownComponents} content={markdownPreviewContent} forceRenderAllBlocks previewRootRef={previewScrollRef} />
                  </article>
                </div>
              ) : (
                <div className="h-full min-h-0">
                  <MonacoTextViewer ref={viewerRef} value={fileContent} filePath={reference.relativePath} language={fileLanguage} readOnly focusOnReveal={false} fontSize={codeFontSize} modelNamespace="transcript-reference-panel" stickyScroll disableContextMenu />
                </div>
              ))}
          </>
        )}
      </div>

      {fontMenu ? <ReferenceFontSizeMenu x={fontMenu.x} y={fontMenu.y} kind={activeFontKind} value={activeFontKind === 'md' ? mdFontSize : codeFontSize} onChange={activeFontKind === 'md' ? setMdFontSize : setCodeFontSize} onClose={() => setFontMenu(null)} /> : null}
    </aside>
  )
}
