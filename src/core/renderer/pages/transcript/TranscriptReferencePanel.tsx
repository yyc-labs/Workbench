import { AlertCircle, ExternalLink, FileCode2, GitCompareArrows, LoaderCircle, LocateFixed, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CodeSnapshotContentResult } from '../../../shared/codeSnapshot/types'
import type { ProjectCodeSession, TranscriptReference } from '../../../shared/types'
import { MonacoTextViewer, type MonacoTextViewerHandle } from '../../components/MonacoTextViewer'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { middleTruncatePath } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'
import { inferLanguageFromRelativePath } from '../code/code.helpers'
import { DetailGitDiffEditor } from '../detail/DetailGitDiffEditor'

type TranscriptReferencePanelProps = {
  projectId: string
  projectPath: string
  projectName: string
  reference: TranscriptReference | null
  currentCodeSession?: ProjectCodeSession
  /** card：作为折叠轨浮层卡片内容渲染，外框由卡片壳提供。 */
  variant?: 'column' | 'card'
  onClose: () => void
  onOpenInCodeWorkspace: (payload: { relativePath: string; lineNumber: number; column: number }) => Promise<void> | void
}

type PanelState = 'idle' | 'loading' | 'ready' | 'not-found' | 'error'

/** 目标行滚动到距顶部多少行：与编辑器定位手感一致，保留一点上下文。 */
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

/** 面板工具条按钮：与折叠轨卡片同款小圆按钮，标题即 tooltip。 */
function PanelActionButton({ label, onClick, disabled = false, active = false, children }: PanelActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`inline-flex h-8 w-8 items-center justify-center rounded-full border border-[color:var(--color-border)] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
        active ? 'bg-[color:var(--color-primary)] text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
      }`}
    >
      {children}
    </button>
  )
}

/**
 * 转录引用的「代码查看」面板：与转录正文并列的第三列，也可作为折叠轨浮层卡片内容。
 * 与旧抽屉的差别：展示整份文件（不再按目标行截取上下文），只负责定位并高亮目标行。
 */
export function TranscriptReferencePanel({ projectId, projectPath, projectName, reference, currentCodeSession, variant = 'column', onClose, onOpenInCodeWorkspace }: TranscriptReferencePanelProps) {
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
  const [isComparing, setIsComparing] = useState(false)
  const [isBackfilling, setIsBackfilling] = useState(false)
  const viewerRef = useRef<MonacoTextViewerHandle | null>(null)

  const refKey = reference?.refKey ?? ''
  const lineNumber = reference?.lineNumber ?? 1
  const column = reference?.column ?? 1
  const loadSnapshotContent = useAppStore((s) => s.loadSnapshotContent)
  const compareSnapshotWithLive = useAppStore((s) => s.compareSnapshotWithLive)
  const closeSnapshotCompare = useAppStore((s) => s.closeSnapshotCompare)
  const backfillSnapshot = useAppStore((s) => s.backfillSnapshot)
  const comparison = useAppStore((s) => (refKey ? s.snapshotCompareByKey[refKey] : undefined))

  const filePathLabel = reference ? buildReferenceLabel(reference) : ''
  const totalLines = countLines(fileContent)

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

  const revealTargetLine = () => {
    viewerRef.current?.revealPosition(lineNumber, column, REFERENCE_REVEAL_TOP_OFFSET_LINES)
    viewerRef.current?.highlightLine(lineNumber)
  }

  useEffect(() => {
    if (status !== 'ready' || !reference) return
    const timer = window.setTimeout(() => {
      viewerRef.current?.revealPosition(lineNumber, column, REFERENCE_REVEAL_TOP_OFFSET_LINES)
      viewerRef.current?.highlightLine(lineNumber)
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [column, lineNumber, reference, status])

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

  return (
    <aside className={`flex h-full min-h-0 w-full flex-col overflow-hidden ${isCard ? 'bg-transparent' : 'rounded-[24px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]'}`} aria-label={t('referenceDrawer.panelTitle')}>
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[color:var(--color-border)] px-4 py-3">
        <div className="min-w-0">
          <p className="section-label">{t('referenceDrawer.panelTitle')}</p>
          <p className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">
            {projectName} · {middleTruncatePath(projectPath, 20, 18)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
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

      <div className="flex shrink-0 flex-col gap-1.5 border-b border-[color:var(--color-border)] px-4 py-3">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
          <FileCode2 className="h-3.5 w-3.5" />
          {t('referenceDrawer.projectFileReference')}
        </div>
        <p className="truncate font-mono text-[12.5px] font-semibold text-[color:var(--color-foreground)]" title={reference.rawText}>
          {filePathLabel}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={`min-w-0 max-w-full shrink truncate rounded-full border px-2 py-0.5 text-[10px] ${
              hasSnapshot ? 'border-[color:var(--color-border)] bg-[color:color-mix(in_srgb,var(--color-primary)_12%,var(--color-card))] text-[color:var(--color-foreground)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] text-[color:var(--color-muted-foreground)]'
            }`}
            title={t('referenceDrawer.sourceHint')}
          >
            {sourceLabel}
          </span>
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
        </div>
      </div>

      <div className="min-h-0 flex-1">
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

            {status === 'ready' && (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex shrink-0 items-center justify-between gap-2 px-3.5 pb-1 pt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">
                  <span className="truncate">{t('referenceDrawer.fullFileMeta', { language: fileLanguage, lines: totalLines, target: `${lineNumber}${reference.column ? `:${reference.column}` : ''}` })}</span>
                  {currentCodeSession?.tabs?.length ? <span className="shrink-0">{t('referenceDrawer.rememberedTabs', { count: currentCodeSession.tabs.length })}</span> : null}
                </div>
                <div className="min-h-0 flex-1">
                  <MonacoTextViewer ref={viewerRef} value={fileContent} filePath={reference.relativePath} language={fileLanguage} readOnly focusOnReveal={false} modelNamespace="transcript-reference-panel" stickyScroll />
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
