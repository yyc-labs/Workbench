import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ExternalLink, FileCode2, GitCompareArrows, LoaderCircle, RefreshCw, TriangleAlert, X } from 'lucide-react'
import type { ProjectCodeSession, TranscriptReference } from '../../../shared/types'
import type { CodeSnapshotContentResult } from '../../../shared/codeSnapshot/types'
import { MonacoTextViewer, type MonacoTextViewerHandle } from '../../components/MonacoTextViewer'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { middleTruncatePath } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'
import { inferLanguageFromRelativePath } from '../code/code.helpers'
import { DetailGitDiffEditor } from '../detail/DetailGitDiffEditor'

type TranscriptReferenceDrawerProps = {
  open: boolean
  baseZIndex?: number
  projectId: string
  projectPath: string
  projectName: string
  reference: TranscriptReference | null
  currentCodeSession?: ProjectCodeSession
  onClose: () => void
  onOpenInCodeWorkspace: (payload: { relativePath: string; lineNumber: number; column: number }) => Promise<void> | void
}

type DrawerState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error'

const DRAWER_TRANSITION_MS = 220
const DRAWER_CONTENT_REVEAL_MS = 80
const REFERENCE_CONTEXT_BEFORE_LINES = 50
const REFERENCE_CONTEXT_AFTER_LINES = 150
const REFERENCE_REVEAL_TOP_OFFSET_LINES = 8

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

function buildReferencePreview(
  content: string,
  targetLineNumber: number,
): {
  previewText: string
  previewStartLine: number
  previewEndLine: number
  relativeRevealLine: number
} {
  const lines = content.split('\n')
  const safeTargetLine = Math.min(Math.max(1, Math.floor(targetLineNumber)), Math.max(1, lines.length))
  const previewStartLine = Math.max(1, safeTargetLine - REFERENCE_CONTEXT_BEFORE_LINES)
  const previewEndLine = Math.min(lines.length, safeTargetLine + REFERENCE_CONTEXT_AFTER_LINES)
  const previewText = lines.slice(previewStartLine - 1, previewEndLine).join('\n')
  return {
    previewText,
    previewStartLine,
    previewEndLine,
    relativeRevealLine: safeTargetLine - previewStartLine + 1,
  }
}

export function TranscriptReferenceDrawer({ open, baseZIndex = 1150, projectId, projectPath, projectName, reference, currentCodeSession, onClose, onOpenInCodeWorkspace }: TranscriptReferenceDrawerProps) {
  const { t } = useI18n()
  const [shouldRender, setShouldRender] = useState(open)
  const [visible, setVisible] = useState(open)
  const [contentVisible, setContentVisible] = useState(open)
  const [status, setStatus] = useState<DrawerState>(() => (reference ? 'loading' : 'idle'))
  const [fileContent, setFileContent] = useState('')
  const [fileLanguage, setFileLanguage] = useState('plaintext')
  const [readError, setReadError] = useState<string | null>(null)
  const [isOpeningCodeWorkspace, setIsOpeningCodeWorkspace] = useState(false)
  const [snapshot, setSnapshot] = useState<CodeSnapshotContentResult | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [view, setView] = useState<'preview' | 'compare'>('preview')
  const [isComparing, setIsComparing] = useState(false)
  const [isBackfilling, setIsBackfilling] = useState(false)
  const viewerRef = useRef<MonacoTextViewerHandle | null>(null)

  const refKey = reference?.refKey ?? ''
  const loadSnapshotContent = useAppStore((s) => s.loadSnapshotContent)
  const compareSnapshotWithLive = useAppStore((s) => s.compareSnapshotWithLive)
  const closeSnapshotCompare = useAppStore((s) => s.closeSnapshotCompare)
  const backfillSnapshot = useAppStore((s) => s.backfillSnapshot)
  const comparison = useAppStore((s) => (refKey ? s.snapshotCompareByKey[refKey] : undefined))

  const filePathLabel = reference ? buildReferenceLabel(reference) : ''
  const lineNumber = reference?.lineNumber ?? 1
  const column = reference?.column ?? 1

  const knownOpenTabs = useMemo(() => {
    if (!currentCodeSession?.tabs?.length) return []
    return currentCodeSession.tabs.filter((item) => item.trim())
  }, [currentCodeSession?.tabs])

  const preview = useMemo(() => {
    if (!fileContent) {
      return {
        previewText: '',
        previewStartLine: lineNumber,
        previewEndLine: lineNumber,
        relativeRevealLine: 1,
      }
    }
    return buildReferencePreview(fileContent, lineNumber)
  }, [fileContent, lineNumber])

  useEffect(() => {
    if (open) {
      setShouldRender(true)
      setContentVisible(false)
      const enterTimer = window.setTimeout(() => setVisible(true), 16)
      const revealTimer = window.setTimeout(() => setContentVisible(true), DRAWER_CONTENT_REVEAL_MS)
      return () => {
        window.clearTimeout(enterTimer)
        window.clearTimeout(revealTimer)
      }
    }
    setContentVisible(false)
    setVisible(false)
    const closeTimer = window.setTimeout(() => setShouldRender(false), DRAWER_TRANSITION_MS)
    return () => {
      window.clearTimeout(closeTimer)
    }
  }, [open])

  useEffect(() => {
    if (!shouldRender) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose, shouldRender])

  useEffect(() => {
    if (!open || !reference) {
      setStatus(reference ? 'loading' : 'idle')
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
  }, [closeSnapshotCompare, loadSnapshotContent, open, projectId, reference, reloadTick])

  useEffect(() => {
    if (!open || status !== 'ready' || !reference) return
    const timer = window.setTimeout(() => {
      viewerRef.current?.revealPosition(preview.relativeRevealLine, column, REFERENCE_REVEAL_TOP_OFFSET_LINES)
      viewerRef.current?.highlightLine(preview.relativeRevealLine)
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [column, open, preview.relativeRevealLine, reference, status])

  const hasSnapshot = snapshot?.source === 'snapshot'
  /** 记录说抓到过、对象却读不出来（清库、损坏）：补抓它损失不了任何历史。 */
  const isSnapshotBroken = Boolean(snapshot && (snapshot.source === 'snapshot-corrupt' || (snapshot.source === 'snapshot-missing' && snapshot.captureState === 'ok')))
  /** 入口只在「该有快照却没有」时出现；已定格的快照没有任何覆盖路径。 */
  const canBackfill = Boolean(snapshot && !hasSnapshot && snapshot.captureState !== 'skipped')
  const sourceLabel = useMemo(() => {
    if (!snapshot) return t('referenceDrawer.filePreviewLoading')
    if (snapshot.source === 'snapshot') return t('referenceDrawer.sourceSnapshot', { date: formatCapturedAt(snapshot.capturedAt) || '—' })
    if (snapshot.captureState === 'pending') return t('referenceDrawer.sourcePending')
    if (snapshot.captureState === 'skipped') return t('referenceDrawer.sourceNotCaptured')
    if (snapshot.captureState === 'failed') return t('referenceDrawer.sourceCorrupt')
    if (snapshot.source === 'snapshot-corrupt') return t('referenceDrawer.sourceCorrupt')
    return t('referenceDrawer.sourceLive')
  }, [snapshot, t])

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

  if (!shouldRender || !reference) return null

  return createPortal(
    <div className="fixed inset-0 overflow-hidden" style={{ zIndex: baseZIndex }}>
      <button type="button" className={`absolute inset-0 bg-[color:var(--color-background-sunken)]/54 backdrop-blur-[5px] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`} aria-label={t('referenceDrawer.closeBackdrop')} onClick={onClose} />

      <aside
        className={`absolute inset-y-3 right-3 w-[min(980px,calc(100%-1.5rem))] overflow-hidden rounded-[26px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[0_28px_84px_rgba(15,15,20,0.34)] backdrop-blur-[26px] transition-[transform,opacity] duration-220 ease-out will-change-transform max-[920px]:left-3 max-[920px]:right-3 max-[920px]:w-auto ${
          visible ? 'translate-x-0 opacity-100' : 'translate-x-[32px] opacity-0'
        }`}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('referenceDrawer.ariaLabel')}
      >
        <div className={`flex h-full min-h-0 flex-col transition-opacity duration-150 ${contentVisible ? 'opacity-100' : 'opacity-0'}`}>
          <div className="flex shrink-0 items-center justify-between border-b border-[color:var(--color-border)]/85 bg-[color:var(--color-card)]/62 px-5 py-4 backdrop-blur-[14px]">
            <div className="min-w-0">
              <p className="section-label">{t('referenceDrawer.title')}</p>
              <p className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">
                {projectName} · {middleTruncatePath(projectPath, 20, 18)}
              </p>
            </div>
            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background)]/80 text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onClose}
              title={t('common.close')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[color:var(--color-border)]/85 bg-[color:var(--color-background)]/72 px-5 py-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
                <FileCode2 className="h-3.5 w-3.5" />
                {t('referenceDrawer.projectFileReference')}
              </div>
              <p className="mt-1 truncate text-base font-semibold text-[color:var(--color-foreground)]">{filePathLabel}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
                <span className="truncate">{reference.rawText}</span>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${
                    hasSnapshot ? 'border-[color:var(--color-border)] bg-[color-mix(in_srgb,var(--color-primary)_12%,var(--color-card))] text-[color:var(--color-foreground)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] text-[color:var(--color-muted-foreground)]'
                  }`}
                  title={t('referenceDrawer.sourceHint')}
                >
                  {sourceLabel}
                </span>
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button type="button" className="quiet-control inline-flex h-10 items-center gap-2 rounded-full px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50" onClick={handleToggleCompare} disabled={!hasSnapshot || status !== 'ready'} title={t('referenceDrawer.compareWithLive')}>
                <GitCompareArrows className="h-4 w-4" />
                {view === 'compare' ? t('referenceDrawer.compareBack') : t('referenceDrawer.compareWithLive')}
              </button>
              {canBackfill ? (
                <button type="button" className="quiet-control inline-flex h-10 items-center gap-2 rounded-full px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50" onClick={handleBackfill} disabled={isBackfilling || !reference.relativePath} title={t('referenceDrawer.backfillHint')}>
                  <RefreshCw className={`h-4 w-4 ${isBackfilling ? 'animate-spin' : ''}`} />
                  {isBackfilling ? t('referenceDrawer.backfillBusy') : t('referenceDrawer.backfill')}
                </button>
              ) : null}
              <button
                type="button"
                className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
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
                disabled={isOpeningCodeWorkspace}
                title={t('referenceDrawer.openInCodeWorkspace')}
              >
                <ExternalLink className="h-4 w-4" />
                {isOpeningCodeWorkspace ? t('common.opening') : t('referenceDrawer.openInCodeWorkspace')}
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 p-3 sm:p-4">
            <div className="flex h-full min-h-0 flex-col rounded-[18px] border border-[color:var(--color-border)]/90 bg-[color:var(--color-background)]/76 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--color-border)]/85 bg-[color:var(--color-card)]/54 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[12px] text-[color:var(--color-foreground)]">{reference.relativePath}</p>
                  <p className="text-[10.5px] text-[color:var(--color-muted-foreground)]">
                    {status === 'ready'
                      ? t('referenceDrawer.previewMeta', {
                          language: fileLanguage,
                          start: preview.previewStartLine,
                          end: preview.previewEndLine,
                          target: `${lineNumber}${reference.column ? `:${reference.column}` : ''}`,
                        })
                      : t('referenceDrawer.filePreviewLoading')}
                  </p>
                </div>
                {knownOpenTabs.length > 0 && <span className="shrink-0 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] px-2 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('referenceDrawer.rememberedTabs', { count: knownOpenTabs.length })}</span>}
              </div>

              <div className="min-h-0 flex-1">
                {view === 'compare' ? (
                  <div className="flex h-full min-h-0 flex-col">
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--color-border)]/85 bg-[color:var(--color-card)]/44 px-3.5 py-2">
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

                    {status === 'ready' && <MonacoTextViewer ref={viewerRef} value={preview.previewText} filePath={reference.relativePath} language={fileLanguage} readOnly focusOnReveal={false} modelNamespace="transcript-reference-drawer" stickyScroll />}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </aside>
    </div>,
    document.body,
  )
}
