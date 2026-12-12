import { AlertTriangle, CheckCheck, ChevronLeft, ChevronRight, RefreshCw, Save, X } from 'lucide-react'
import type { Ref, RefObject } from 'react'
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { MonacoTextViewer, type MonacoTextViewerHandle, type MonacoTextViewerHiddenLineRange } from '../../components/MonacoTextViewer'
import { useMonacoEditorFontSize } from '../../hooks/useMonacoEditorFontSize'
import { useI18n } from '../../i18n'
import { monacoLineHeightForFontSize } from '../../lib/monacoFontPreference'
import { inferLanguageFromRelativePath } from '../code/code.helpers'
import { DetailGitDiffEditor } from './DetailGitDiffEditor'
import { formatBytes, parseConflictMarkers, replaceConflictBlock } from './detail.gitDiffConflicts'
import { buildDiffChangeGroups, type GitDiffSourceRow, parseGitDiffSourceRows } from './detail.gitDiffSource'
import { getScopeLabel } from './detail.gitOperations'
import type { DetailGitSnapshot, GitConflictFileResult, GitDiffViewMode, GitFileDiffSidesResult } from './detail.types'

type GitChangedFile = DetailGitSnapshot['changedFiles'][number]
type ConflictResolutionMode = 'ours' | 'theirs' | 'both-ours-first' | 'both-theirs-first' | 'ignore'
type ConflictLayoutMode = 'horizontal' | 'vertical'

const MAX_SOURCE_DIFF_ROWS = 2400

type DetailGitDiffContentProps = {
  activeFile: GitChangedFile
  diffViewMode: GitDiffViewMode
  diffLoading: boolean
  diffContent: string
  diffError: string | null
  diffTruncated: boolean
  diffSides: GitFileDiffSidesResult | null
  canViewUnstaged: boolean
  canViewStaged: boolean
  conflictLoading: boolean
  conflictData: GitConflictFileResult | null
  conflictError: string | null
  conflictSaving: boolean
  onChangeDiffViewMode: (mode: GitDiffViewMode) => void
  /** 当前视口所在的改动块序号，供右侧“结构”卡片跟随高亮。 */
  onActiveChangeIndexChange?: (index: number | null) => void
  onClose: () => void
  onLoadConflict: (filePath: string) => void
  onSaveConflict: (payload: { filePath: string; content: string; markResolved: boolean }) => void
}

type SourceCardProps = {
  title: string
  subtitle: string
  content: string
  filePath: string
  language: string
  missingText: string
  canRenderViewer: boolean
  badgeLabel?: string | null
  badgeClassName?: string
  outputLimit?: { keptBytes: number; totalBytes: number } | null
  actionLabel?: string
  actionDisabled?: boolean
  actionTitle?: string
  onAction?: () => void
  viewerRef?: Ref<MonacoTextViewerHandle>
}

function SourceCard({ title, subtitle, content, filePath, language, missingText, canRenderViewer, badgeLabel, badgeClassName, outputLimit, actionLabel, actionDisabled, actionTitle, onAction, viewerRef }: SourceCardProps) {
  return (
    <div className="flex h-full min-h-[clamp(160px,24vh,210px)] min-w-0 flex-col overflow-hidden rounded-[10px] border border-[color:var(--color-border)]/90 bg-[color:var(--color-background)]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--color-border)]/85 bg-[color:var(--color-background-sunken)]/46 px-3 py-2">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-[10.5px] font-semibold tracking-[0.02em] text-[color:var(--color-foreground)]">{title}</p>
            {badgeLabel ? <span className={`shrink-0 rounded-[6px] border px-1.5 py-0.5 text-[9px] font-medium ${badgeClassName ?? 'border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-muted-foreground)]'}`}>{badgeLabel}</span> : null}
          </div>
          <p className="text-[10px] text-[color:var(--color-muted-foreground)]">{subtitle}</p>
        </div>
        {actionLabel && onAction ? (
          <button
            type="button"
            className="inline-flex h-6 shrink-0 items-center rounded-[7px] border border-[color:var(--color-border)] bg-[color:var(--color-background)] px-2.5 text-[10px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
            disabled={actionDisabled}
            onClick={onAction}
            title={actionTitle}
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
      {outputLimit ? (
        <div className="shrink-0 px-3 pb-2 pt-1 text-[10px] text-[color:var(--color-warning)]">
          Diff truncated {formatBytes(outputLimit.keptBytes)} / {formatBytes(outputLimit.totalBytes)}
        </div>
      ) : null}
      <div className="min-h-[clamp(120px,18vh,150px)] flex-1 overflow-hidden">
        {canRenderViewer ? <MonacoTextViewer ref={viewerRef} value={content} filePath={filePath} language={language} readOnly modelNamespace="git-conflict-source-preview" /> : <div className="flex h-full items-center justify-center px-4 text-[11px] text-[color:var(--color-muted-foreground)]">{missingText}</div>}
      </div>
    </div>
  )
}

function SourceDiffViewer({ rows, truncatedCount, containerRef, jumpedRowIndex, onVisibleRowChange }: { rows: GitDiffSourceRow[]; truncatedCount: number; containerRef: RefObject<HTMLDivElement>; jumpedRowIndex: number | null; onVisibleRowChange?: (rowIndex: number | null) => void }) {
  const { t } = useI18n()
  const fontSize = useMonacoEditorFontSize()
  const lineHeight = monacoLineHeightForFontSize(fontSize)
  const lineHeightStyle = { lineHeight: `${lineHeight}px` }
  const gutterFontSize = Math.max(9, Math.round(fontSize * 0.82))
  const rowElementsRef = useRef<HTMLTableRowElement[]>([])
  const scrollFrameRef = useRef<number | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    rowElementsRef.current = Array.from(container.querySelectorAll<HTMLTableRowElement>('[data-source-row-index]'))
  }, [rows, containerRef])

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) window.cancelAnimationFrame(scrollFrameRef.current)
    }
  }, [])

  const handleScroll = () => {
    if (!onVisibleRowChange || scrollFrameRef.current !== null) return
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      const container = containerRef.current
      if (!container) return
      const viewportTop = container.getBoundingClientRect().top + 8
      let visibleRowIndex: number | null = null
      for (const row of rowElementsRef.current) {
        if (row.getBoundingClientRect().bottom < viewportTop) continue
        visibleRowIndex = Number(row.getAttribute('data-source-row-index'))
        break
      }
      onVisibleRowChange(visibleRowIndex)
    })
  }

  return (
    <div ref={containerRef} onScroll={handleScroll} className="h-full min-h-0 overflow-auto">
      <table className="w-max min-w-full border-collapse font-mono">
        <tbody>
          {rows.map((row, index) => {
            if (row.kind === 'hunk') {
              return (
                <tr key={`hunk-${index}`} data-source-row-index={index}>
                  <td colSpan={2} className="border-y border-[color:var(--color-border)]/65 bg-[color:var(--color-background-sunken)]/85 px-2.5 py-[3px] text-[color:var(--color-muted-foreground)]" style={{ fontSize: Math.max(10, Math.round(fontSize * 0.9)) }}>
                    <span className="truncate">{row.text || '@@'}</span>
                  </td>
                </tr>
              )
            }
            const rowClass = row.kind === 'add' ? 'bg-[color:var(--color-success-background)]/70' : row.kind === 'del' ? 'bg-[color:var(--color-destructive-background)]/60' : ''
            const gutterClass = row.kind === 'add' ? 'text-[color:var(--color-success)]' : row.kind === 'del' ? 'text-[color:var(--color-destructive)]' : ''
            const gutterStyle = { ...lineHeightStyle, fontSize: gutterFontSize }
            const gutterClassName = `w-[42px] select-none border-r border-[color:var(--color-border)]/35 px-1.5 text-right align-top text-[color:var(--color-muted-foreground)] ${gutterClass}`
            return (
              <tr key={`line-${index}`} data-source-row-index={index} className={`${rowClass} ${jumpedRowIndex === index ? 'outline outline-1 outline-[color:var(--color-primary)]' : ''}`}>
                <td className={gutterClassName} style={gutterStyle}>
                  {row.kind === 'del' ? row.oldLine : (row.newLine ?? row.oldLine ?? '')}
                </td>
                <td className="whitespace-pre px-2.5 pr-8 align-top text-[color:var(--color-foreground)]/92" style={{ ...lineHeightStyle, fontSize }}>
                  {row.text || ' '}
                </td>
              </tr>
            )
          })}
          {truncatedCount > 0 ? (
            <tr>
              <td colSpan={2} className="border-t border-[color:var(--color-border)]/65 bg-[color:var(--color-warning-background)]/60 px-2.5 py-1.5 text-[10.5px] font-sans text-[color:var(--color-warning)]">
                {t('detail.gitDiffRowsTruncated', { count: MAX_SOURCE_DIFF_ROWS })}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  )
}

export type DetailGitDiffContentHandle = {
  scrollToSourceRow: (rowIndex: number) => void
  scrollToConflictBlock: (blockIndex: number) => void
}

const DetailGitDiffContent = memo(
  forwardRef<DetailGitDiffContentHandle, DetailGitDiffContentProps>(function DetailGitDiffContent(
    { activeFile, diffViewMode, diffLoading, diffContent, diffError, diffTruncated, diffSides, canViewUnstaged, canViewStaged, conflictLoading, conflictData, conflictError, conflictSaving, onChangeDiffViewMode, onActiveChangeIndexChange, onClose, onLoadConflict, onSaveConflict },
    ref,
  ) {
    const { t, tHtml } = useI18n()
    const [activeConflictBlockIndex, setActiveConflictBlockIndex] = useState(0)
    const [conflictDraft, setConflictDraft] = useState('')
    const [showBaseView, setShowBaseView] = useState(false)
    const [conflictLayoutMode, setConflictLayoutMode] = useState<ConflictLayoutMode>('horizontal')
    const [jumpedRowIndex, setJumpedRowIndex] = useState<number | null>(null)
    const [monacoReadyTick, setMonacoReadyTick] = useState(0)
    const sourceScrollRef = useRef<HTMLDivElement>(null)
    const monacoJumpRef = useRef<((lineNumber: number) => void) | null>(null)
    const jumpTimerRef = useRef<number | null>(null)
    const autoJumpRef = useRef<{ path: string; tick: number } | null>(null)
    const conflictDraftDirtyRef = useRef(false)
    const conflictDraftPathRef = useRef(activeFile.path)
    const incomingViewerRef = useRef<MonacoTextViewerHandle | null>(null)
    const baseViewerRef = useRef<MonacoTextViewerHandle | null>(null)
    const currentViewerRef = useRef<MonacoTextViewerHandle | null>(null)
    const resultViewerRef = useRef<MonacoTextViewerHandle | null>(null)

    const languageHint = useMemo(() => inferLanguageFromRelativePath(activeFile.path), [activeFile.path])
    const isConflictFile = activeFile.scope === 'conflicted'
    const conflictDataForActiveFile = isConflictFile && conflictData?.filePath === activeFile.path ? conflictData : null
    const baseStage = conflictDataForActiveFile?.stageContents.find((item) => item.stage === 1) ?? null
    const oursStage = conflictDataForActiveFile?.stageContents.find((item) => item.stage === 2) ?? null
    const theirsStage = conflictDataForActiveFile?.stageContents.find((item) => item.stage === 3) ?? null
    const parsedConflicts = useMemo(() => parseConflictMarkers(conflictDraft), [conflictDraft])
    const conflictBlocks = parsedConflicts.blocks
    const activeConflictBlock = conflictBlocks[activeConflictBlockIndex] ?? null
    const hasConflictBlocks = conflictBlocks.length > 0
    const isOursStageTruncated = Boolean(oursStage?.outputLimit)
    const isTheirsStageTruncated = Boolean(theirsStage?.outputLimit)
    const canToggleBaseView = Boolean(baseStage?.exists)
    const activeIncomingLabel = activeConflictBlock?.theirsLabel || 'THEIRS'
    const activeCurrentLabel = activeConflictBlock?.oursLabel || 'OURS'
    const activeBaseLabel = activeConflictBlock?.ancestorLabel || 'BASE'
    const resultHiddenLineRanges = useMemo<MonacoTextViewerHiddenLineRange[]>(() => conflictBlocks.flatMap((block) => block.hiddenLineRanges), [conflictBlocks])
    const sourcePanelGridClassName = showBaseView ? (conflictLayoutMode === 'horizontal' ? 'grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]' : 'grid-cols-1') : conflictLayoutMode === 'horizontal' ? 'grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))]' : 'grid-cols-1'
    const resultViewerPadding = hasConflictBlocks ? { top: 62, bottom: 12 } : { top: 10, bottom: 12 }
    const parsedSourceRows = useMemo(() => (isConflictFile ? [] : parseGitDiffSourceRows(diffContent)), [diffContent, isConflictFile])
    const visibleSourceRows = parsedSourceRows.length > MAX_SOURCE_DIFF_ROWS ? parsedSourceRows.slice(0, MAX_SOURCE_DIFF_ROWS) : parsedSourceRows
    const hiddenSourceRowCount = parsedSourceRows.length - visibleSourceRows.length
    const sourceChangeGroups = useMemo(() => buildDiffChangeGroups(visibleSourceRows), [visibleSourceRows])

    const resolveGroupLine = useCallback(
      (groupIndex: number) => {
        const group = sourceChangeGroups[groupIndex]
        const row = group ? visibleSourceRows[group.rowIndex] : null
        return row && row.kind !== 'hunk' ? (row.newLine ?? row.oldLine) : null
      },
      [sourceChangeGroups, visibleSourceRows],
    )

    const jumpToSourceRow = useCallback(
      (rowIndex: number) => {
        const row = sourceScrollRef.current?.querySelector(`[data-source-row-index="${rowIndex}"]`)
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' })
          setJumpedRowIndex(rowIndex)
          if (jumpTimerRef.current !== null) window.clearTimeout(jumpTimerRef.current)
          jumpTimerRef.current = window.setTimeout(() => setJumpedRowIndex(null), 1600)
          return
        }
        // Monaco diff 视图没有表格行，按改动块的目标行号跳转。
        const targetRow = visibleSourceRows[rowIndex]
        const targetLine = targetRow && targetRow.kind !== 'hunk' ? (targetRow.newLine ?? targetRow.oldLine) : null
        if (targetLine) monacoJumpRef.current?.(targetLine)
      },
      [visibleSourceRows],
    )

    const jumpToConflictBlock = useCallback((blockIndex: number) => {
      setActiveConflictBlockIndex(Math.max(0, blockIndex))
    }, [])

    useImperativeHandle(ref, () => ({ scrollToSourceRow: jumpToSourceRow, scrollToConflictBlock: jumpToConflictBlock }), [jumpToConflictBlock, jumpToSourceRow])

    useEffect(() => {
      return () => {
        if (jumpTimerRef.current !== null) window.clearTimeout(jumpTimerRef.current)
      }
    }, [])

    // 打开文件后自动定位到第一个改动块；Monaco 异步就绪后再补跳一次。
    useEffect(() => {
      if (isConflictFile || diffLoading || diffError) return
      const firstGroup = sourceChangeGroups[0]
      if (!firstGroup) return
      const previous = autoJumpRef.current
      if (previous?.path === activeFile.path && previous.tick === monacoReadyTick) return
      autoJumpRef.current = { path: activeFile.path, tick: monacoReadyTick }
      jumpToSourceRow(firstGroup.rowIndex)
      onActiveChangeIndexChange?.(0)
    }, [activeFile.path, diffError, diffLoading, isConflictFile, jumpToSourceRow, monacoReadyTick, onActiveChangeIndexChange, sourceChangeGroups])

    const reportGroupForRow = useCallback(
      (rowIndex: number | null) => {
        if (!onActiveChangeIndexChange) return
        if (rowIndex === null) {
          onActiveChangeIndexChange(null)
          return
        }
        let groupIndex: number | null = null
        for (let index = 0; index < sourceChangeGroups.length; index += 1) {
          if (sourceChangeGroups[index].rowIndex > rowIndex) break
          groupIndex = index
        }
        onActiveChangeIndexChange(groupIndex)
      },
      [onActiveChangeIndexChange, sourceChangeGroups],
    )

    const reportGroupForLine = useCallback(
      (lineNumber: number | null) => {
        if (!onActiveChangeIndexChange) return
        if (lineNumber === null) {
          onActiveChangeIndexChange(null)
          return
        }
        let groupIndex: number | null = null
        for (let index = 0; index < sourceChangeGroups.length; index += 1) {
          const line = resolveGroupLine(index)
          if (line === null || line > lineNumber) break
          groupIndex = index
        }
        onActiveChangeIndexChange(groupIndex)
      },
      [onActiveChangeIndexChange, resolveGroupLine, sourceChangeGroups],
    )

    useEffect(() => {
      if (!isConflictFile) return
      onActiveChangeIndexChange?.(activeConflictBlockIndex)
    }, [activeConflictBlockIndex, isConflictFile, onActiveChangeIndexChange])

    useEffect(() => {
      if (conflictDraftPathRef.current === activeFile.path) return
      // 切换文件时必须丢弃上一个冲突文件的草稿，否则会把 A 的编辑内容套到 B 上。
      conflictDraftPathRef.current = activeFile.path
      conflictDraftDirtyRef.current = false
      setConflictDraft('')
      setActiveConflictBlockIndex(0)
      setShowBaseView(false)
    }, [activeFile.path])

    useEffect(() => {
      if (!isConflictFile) {
        conflictDraftDirtyRef.current = false
        setConflictDraft('')
        return
      }
      if (!conflictDataForActiveFile) return
      if (conflictDraftDirtyRef.current) return
      const nextDraft = conflictDataForActiveFile.workingTreeContent
      setConflictDraft((prev) => (prev === nextDraft ? prev : nextDraft))
    }, [isConflictFile, activeFile.path, conflictDataForActiveFile?.checkedAt, conflictDataForActiveFile?.workingTreeContent])

    useEffect(() => {
      if (conflictBlocks.length <= 0) {
        if (activeConflictBlockIndex !== 0) setActiveConflictBlockIndex(0)
        return
      }
      if (activeConflictBlockIndex >= conflictBlocks.length) setActiveConflictBlockIndex(conflictBlocks.length - 1)
    }, [conflictBlocks, activeConflictBlockIndex])

    useEffect(() => {
      if (!canToggleBaseView && showBaseView) setShowBaseView(false)
    }, [canToggleBaseView, showBaseView])

    useEffect(() => {
      if (!activeConflictBlock) return
      const timer = window.setTimeout(() => {
        incomingViewerRef.current?.revealPosition(activeConflictBlock.theirsRange.startLine, 1)
        incomingViewerRef.current?.highlightRange(activeConflictBlock.theirsRange.startLine, activeConflictBlock.theirsRange.endLine)
        currentViewerRef.current?.revealPosition(activeConflictBlock.oursRange.startLine, 1)
        currentViewerRef.current?.highlightRange(activeConflictBlock.oursRange.startLine, activeConflictBlock.oursRange.endLine)
        if (activeConflictBlock.ancestorRange) {
          baseViewerRef.current?.revealPosition(activeConflictBlock.ancestorRange.startLine, 1)
          baseViewerRef.current?.highlightRange(activeConflictBlock.ancestorRange.startLine, activeConflictBlock.ancestorRange.endLine)
        }
        resultViewerRef.current?.revealPosition(activeConflictBlock.resultVisibleRange.startLine, 1)
        resultViewerRef.current?.highlightRange(activeConflictBlock.resultVisibleRange.startLine, activeConflictBlock.resultVisibleRange.endLine)
      }, 48)
      return () => window.clearTimeout(timer)
    }, [activeConflictBlock?.id])

    const applyConflictBlockResolution = (mode: ConflictResolutionMode) => {
      if (!activeConflictBlock) return
      const replacement =
        mode === 'ours' ? activeConflictBlock.oursContent : mode === 'theirs' ? activeConflictBlock.theirsContent : mode === 'ignore' ? '' : mode === 'both-ours-first' ? `${activeConflictBlock.oursContent}${activeConflictBlock.theirsContent}` : `${activeConflictBlock.theirsContent}${activeConflictBlock.oursContent}`
      conflictDraftDirtyRef.current = true
      setConflictDraft(replaceConflictBlock(conflictDraft, activeConflictBlock, replacement))
    }

    const reloadConflict = () => {
      conflictDraftDirtyRef.current = false
      onLoadConflict(activeFile.path)
    }

    const changeMode = (mode: GitDiffViewMode) => {
      if (mode === diffViewMode) return
      onChangeDiffViewMode(mode)
    }

    const renderSourceBody = () => {
      if (diffLoading) return <div className="flex h-full items-center justify-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.gitDiffLoading')}</div>
      if (diffError) return <div className="flex h-full items-center justify-center px-4 text-[11px] text-[color:var(--color-destructive)]">{diffError}</div>
      if (diffSides) return <DetailGitDiffEditor filePath={diffSides.filePath} original={diffSides.original} modified={diffSides.modified} jumpRef={monacoJumpRef} onReady={() => setMonacoReadyTick((tick) => tick + 1)} onActiveLineChange={reportGroupForLine} />
      if (visibleSourceRows.length > 0) return <SourceDiffViewer rows={visibleSourceRows} truncatedCount={hiddenSourceRowCount} containerRef={sourceScrollRef} jumpedRowIndex={jumpedRowIndex} onVisibleRowChange={reportGroupForRow} />
      if (diffContent.trim())
        return (
          <div className="flex h-full items-center justify-center px-6">
            <pre className="whitespace-pre-wrap break-words text-center font-sans text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{diffContent}</pre>
          </div>
        )
      return <div className="flex h-full items-center justify-center px-4 text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.gitDiffNoChanges')}</div>
    }

    return (
      <div data-git-diff-view className="project-flush-main flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]">
        <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-[color:var(--color-border)]/85 px-4 py-2.5">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate font-mono text-[12px] text-[color:var(--color-foreground)]" title={activeFile.path}>
                {activeFile.path}
              </p>
              <span className="shrink-0 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-2 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{getScopeLabel(activeFile)}</span>
            </div>
            <p className="text-[10.5px] text-[color:var(--color-muted-foreground)]">{isConflictFile ? `${t('detail.gitDiffConflictMode')} · ${languageHint}` : `${diffViewMode === 'staged' ? t('detail.gitDiffStagedMode') : t('detail.gitDiffUnstagedMode')} · ${languageHint}`}</p>
            {!isConflictFile && diffTruncated && !diffSides ? <p className="mt-1 text-[10.5px] text-[color:var(--color-warning)]">{t('detail.gitDiffTruncated')}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isConflictFile ? (
              <>
                <div className="quiet-control flex items-center gap-1 rounded-full border border-[color:var(--color-border)]/75 p-1">
                  <button
                    type="button"
                    className={`rounded-full px-2.5 py-1 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${diffViewMode === 'unstaged' ? 'bg-primary text-[color:var(--color-primary-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
                    disabled={!canViewUnstaged || diffLoading}
                    onClick={() => changeMode('unstaged')}
                  >
                    {t('detail.gitDiffUnstagedMode')}
                  </button>
                  <button
                    type="button"
                    className={`rounded-full px-2.5 py-1 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${diffViewMode === 'staged' ? 'bg-primary text-[color:var(--color-primary-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
                    disabled={!canViewStaged || diffLoading}
                    onClick={() => changeMode('staged')}
                  >
                    {t('detail.gitDiffStagedMode')}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background)] px-3 text-[10.5px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={reloadConflict}
                  disabled={conflictLoading || conflictSaving}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${conflictLoading ? 'animate-spin' : ''}`} />
                  {t('detail.gitDiffReload')}
                </button>
                <button
                  type="button"
                  className={`inline-flex h-8 items-center rounded-full border px-3 text-[10.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${showBaseView ? 'border-[color:var(--color-primary)]/35 bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                  onClick={() => setShowBaseView((prev) => !prev)}
                  disabled={!canToggleBaseView || conflictLoading || conflictSaving}
                  aria-pressed={showBaseView}
                  title={showBaseView ? t('detail.gitDiffHideBase') : t('detail.gitDiffShowBase')}
                >
                  {showBaseView ? t('detail.gitDiffHideBase') : t('detail.gitDiffShowBase')}
                </button>
                <button
                  type="button"
                  className={`inline-flex h-8 items-center rounded-full border px-3 text-[10.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${conflictLayoutMode === 'vertical' ? 'border-[color:var(--color-primary)]/35 bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                  onClick={() => setConflictLayoutMode((prev) => (prev === 'horizontal' ? 'vertical' : 'horizontal'))}
                  disabled={conflictLoading || conflictSaving}
                  aria-pressed={conflictLayoutMode === 'vertical'}
                  title={conflictLayoutMode === 'vertical' ? t('detail.gitDiffLayoutHorizontal') : t('detail.gitDiffLayoutVertical')}
                >
                  {conflictLayoutMode === 'vertical' ? t('detail.gitDiffLayoutHorizontal') : t('detail.gitDiffLayoutVertical')}
                </button>
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background)] px-3 text-[10.5px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={() => {
                    conflictDraftDirtyRef.current = false
                    onSaveConflict({ filePath: activeFile.path, content: conflictDraft, markResolved: false })
                  }}
                  disabled={conflictLoading || conflictSaving || hasConflictBlocks}
                  title={hasConflictBlocks ? t('detail.gitDiffHasUnresolvedMarkers') : undefined}
                >
                  <Save className="h-3.5 w-3.5" />
                  {t('detail.gitDiffSaveOnly')}
                </button>
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3 text-[10.5px] font-medium text-[color:var(--color-primary-foreground)] transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
                  onClick={() => {
                    conflictDraftDirtyRef.current = false
                    onSaveConflict({ filePath: activeFile.path, content: conflictDraft, markResolved: true })
                  }}
                  disabled={conflictLoading || conflictSaving || hasConflictBlocks}
                  title={hasConflictBlocks ? t('detail.gitDiffHasUnresolvedMarkers') : undefined}
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  {t('detail.gitDiffSaveAndMarkResolved')}
                </button>
              </div>
            )}
            <button
              type="button"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onClose}
              title={t('detail.gitDiffClose')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1">
          {!isConflictFile ? (
            renderSourceBody()
          ) : (
            <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-hidden p-2.5">
              {conflictLoading ? (
                <div className="flex min-h-0 flex-1 items-center justify-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.gitDiffLoadingConflict')}</div>
              ) : conflictError ? (
                <div className="flex min-h-0 flex-1 items-center justify-center rounded-[12px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-4 text-[11px] text-[color:var(--color-destructive)]">{conflictError}</div>
              ) : !conflictDataForActiveFile ? (
                <div className="flex min-h-0 flex-1 items-center justify-center rounded-[12px] border border-dashed border-[color:var(--color-border)] px-4 text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.gitDiffConflictDetailsMissing')}</div>
              ) : (
                <>
                  <div className={`shrink-0 rounded-[10px] border px-3 py-2 ${hasConflictBlocks ? 'border-[color:var(--color-warning)]/35 bg-[color:var(--color-warning-background)]/48' : 'border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70'}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                          <span className={`inline-flex items-center gap-1.5 rounded-[7px] px-2 py-1 font-medium ${hasConflictBlocks ? 'bg-[color:var(--color-background)] text-[color:var(--color-warning)]' : 'bg-[color:var(--color-background)] text-[color:var(--color-muted-foreground)]'}`}>
                            <AlertTriangle className="h-3.5 w-3.5" />
                            {hasConflictBlocks ? t('detail.gitDiffConflictCount', { current: Math.min(activeConflictBlockIndex + 1, conflictBlocks.length), total: conflictBlocks.length }) : t('detail.gitDiffConflictDetailsMissing')}
                          </span>
                          {activeConflictBlock ? (
                            <span className="rounded-[7px] border border-[color:var(--color-border)] bg-[color:var(--color-background)] px-2 py-1 text-[color:var(--color-foreground)]">{t('detail.gitDiffLineRange', { start: activeConflictBlock.startLine, end: activeConflictBlock.endLine })}</span>
                          ) : null}
                          {activeConflictBlock ? (
                            <span className="rounded-[7px] border border-[color:var(--color-warning)]/35 bg-[color:var(--color-background)] px-2 py-1 text-[color:var(--color-warning)]">
                              {t('detail.gitDiffIncoming')}: {activeIncomingLabel}
                            </span>
                          ) : null}
                          {activeConflictBlock?.ancestorLabel ? (
                            <span className="rounded-[7px] border border-[color:var(--color-border)] bg-[color:var(--color-background)] px-2 py-1 text-[color:var(--color-muted-foreground)]">
                              {t('detail.gitDiffBase')}: {activeBaseLabel}
                            </span>
                          ) : null}
                          {activeConflictBlock ? (
                            <span className="rounded-[7px] border border-[color:var(--color-primary)]/25 bg-[color:var(--color-background)] px-2 py-1 text-[color:var(--color-primary)]">
                              {t('detail.gitDiffCurrent')}: {activeCurrentLabel}
                            </span>
                          ) : null}
                        </div>
                        {hasConflictBlocks ? (
                          <div className="mt-2 flex gap-1.5 overflow-x-auto overflow-y-hidden pr-1">
                            {conflictBlocks.map((block, index) => (
                              <button
                                key={block.id}
                                type="button"
                                className={`shrink-0 rounded-[7px] border px-2 py-1 text-[10px] transition-colors ${index === activeConflictBlockIndex ? 'border-[color:var(--color-primary)]/35 bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
                                onClick={() => setActiveConflictBlockIndex(index)}
                                title={t('detail.gitDiffOpenBlock')}
                              >
                                #{index + 1} · {block.startLine}-{block.endLine}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      {hasConflictBlocks ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                            onClick={() => setActiveConflictBlockIndex((prev) => Math.max(0, prev - 1))}
                            disabled={activeConflictBlockIndex <= 0}
                            title={t('detail.gitDiffPrevConflict')}
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-[color:var(--color-border)] bg-[color:var(--color-background)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                            onClick={() => setActiveConflictBlockIndex((prev) => Math.min(conflictBlocks.length - 1, prev + 1))}
                            disabled={activeConflictBlockIndex >= conflictBlocks.length - 1}
                            title={t('detail.gitDiffNextConflict')}
                          >
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className={`grid min-h-0 flex-[0.9] auto-rows-[minmax(150px,1fr)] items-stretch gap-2.5 overflow-y-auto overflow-x-hidden ${sourcePanelGridClassName}`}>
                    <SourceCard
                      title={t('detail.gitDiffIncoming')}
                      subtitle={t('detail.gitDiffIncomingReadonly')}
                      content={theirsStage?.output ?? ''}
                      filePath={`${activeFile.path}:incoming-preview`}
                      language={languageHint}
                      missingText={t('detail.gitDiffIncomingMissing')}
                      canRenderViewer={Boolean(theirsStage?.exists)}
                      badgeLabel={activeIncomingLabel}
                      badgeClassName="border-[color:var(--color-warning)]/35 bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]"
                      outputLimit={theirsStage?.outputLimit ?? null}
                      viewerRef={incomingViewerRef}
                      actionLabel={t('detail.gitDiffAcceptIncoming')}
                      actionDisabled={conflictLoading || conflictSaving || (!hasConflictBlocks && (!theirsStage?.exists || isTheirsStageTruncated))}
                      actionTitle={hasConflictBlocks ? t('detail.gitDiffAcceptIncoming') : t('detail.gitDiffAcceptIncomingWhole')}
                      onAction={() => {
                        if (hasConflictBlocks) {
                          applyConflictBlockResolution('theirs')
                          return
                        }
                        if (!theirsStage?.exists) return
                        conflictDraftDirtyRef.current = true
                        setConflictDraft(theirsStage.output)
                      }}
                    />
                    {showBaseView ? (
                      <SourceCard
                        title={t('detail.gitDiffBase')}
                        subtitle={t('detail.gitDiffBaseReadonly')}
                        content={baseStage?.output ?? ''}
                        filePath={`${activeFile.path}:base-preview`}
                        language={languageHint}
                        missingText={t('detail.gitDiffBaseMissing')}
                        canRenderViewer={Boolean(baseStage?.exists)}
                        badgeLabel={activeBaseLabel}
                        outputLimit={baseStage?.outputLimit ?? null}
                        viewerRef={baseViewerRef}
                      />
                    ) : null}
                    <SourceCard
                      title={t('detail.gitDiffCurrent')}
                      subtitle={t('detail.gitDiffCurrentReadonly')}
                      content={oursStage?.output ?? ''}
                      filePath={`${activeFile.path}:current-preview`}
                      language={languageHint}
                      missingText={t('detail.gitDiffCurrentMissing')}
                      canRenderViewer={Boolean(oursStage?.exists)}
                      badgeLabel={activeCurrentLabel}
                      badgeClassName="border-[color:var(--color-primary)]/25 bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]"
                      outputLimit={oursStage?.outputLimit ?? null}
                      viewerRef={currentViewerRef}
                      actionLabel={t('detail.gitDiffAcceptCurrent')}
                      actionDisabled={conflictLoading || conflictSaving || (!hasConflictBlocks && (!oursStage?.exists || isOursStageTruncated))}
                      actionTitle={hasConflictBlocks ? t('detail.gitDiffAcceptCurrent') : t('detail.gitDiffAcceptCurrentWhole')}
                      onAction={() => {
                        if (hasConflictBlocks) {
                          applyConflictBlockResolution('ours')
                          return
                        }
                        if (!oursStage?.exists) return
                        conflictDraftDirtyRef.current = true
                        setConflictDraft(oursStage.output)
                      }}
                    />
                  </div>

                  <div className="flex min-h-[240px] flex-[1.1] flex-col overflow-hidden rounded-[10px] border border-[color:var(--color-border)]/90 bg-[color:var(--color-background)]">
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--color-border)]/85 bg-[color:var(--color-background-sunken)]/46 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-[10.5px] font-semibold tracking-[0.02em] text-[color:var(--color-foreground)]">{t('detail.gitDiffResultTitle')}</p>
                        <p className="truncate text-[10px] text-[color:var(--color-muted-foreground)]" dangerouslySetInnerHTML={tHtml('detail.gitDiffResultDescription')} />
                      </div>
                      <div className="quiet-control flex flex-wrap items-center gap-1 rounded-[8px] border border-[color:var(--color-border)]/75 bg-[color:var(--color-background)] p-1">
                        {hasConflictBlocks ? (
                          <>
                            <button
                              type="button"
                              className="rounded-[6px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('both-ours-first')}
                              title={t('detail.gitDiffAcceptCombinedCurrentFirst')}
                            >
                              {t('detail.gitDiffAcceptCombinedCurrentFirst')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[6px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('both-theirs-first')}
                              title={t('detail.gitDiffAcceptCombinedIncomingFirst')}
                            >
                              {t('detail.gitDiffAcceptCombinedIncomingFirst')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[6px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-destructive)] transition-colors hover:bg-[color:var(--color-destructive-background)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('ignore')}
                              title={t('detail.gitDiffIgnoreCurrent')}
                            >
                              {t('detail.gitDiffIgnoreCurrent')}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="rounded-[6px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !oursStage?.exists || !theirsStage?.exists || isOursStageTruncated || isTheirsStageTruncated}
                              onClick={() => {
                                conflictDraftDirtyRef.current = true
                                setConflictDraft(`${oursStage?.output ?? ''}${theirsStage?.output ?? ''}`)
                              }}
                              title={t('detail.gitDiffAcceptWholeCurrentFirst')}
                            >
                              {t('detail.gitDiffAcceptWholeCurrentFirst')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[6px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !oursStage?.exists || !theirsStage?.exists || isOursStageTruncated || isTheirsStageTruncated}
                              onClick={() => {
                                conflictDraftDirtyRef.current = true
                                setConflictDraft(`${theirsStage?.output ?? ''}${oursStage?.output ?? ''}`)
                              }}
                              title={t('detail.gitDiffAcceptWholeIncomingFirst')}
                            >
                              {t('detail.gitDiffAcceptWholeIncomingFirst')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="relative min-h-0 flex-1">
                      {hasConflictBlocks ? (
                        <div className="pointer-events-none absolute inset-x-3 top-3 z-10">
                          <div className="pointer-events-auto inline-flex max-w-full flex-wrap items-center gap-1 rounded-[10px] border border-[color:var(--color-border)]/80 bg-[color:var(--color-popover)]/96 p-1 shadow-[0_10px_28px_rgba(15,15,20,0.12)] backdrop-blur-[8px]">
                            <button
                              type="button"
                              className="rounded-[7px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('theirs')}
                              title={t('detail.gitDiffAcceptIncoming')}
                            >
                              {t('detail.gitDiffAcceptIncoming')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[7px] bg-[color:var(--color-primary)]/12 px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-primary)]/18 disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('ours')}
                              title={t('detail.gitDiffAcceptCurrent')}
                            >
                              {t('detail.gitDiffAcceptCurrent')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[7px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('both-ours-first')}
                              title={t('detail.gitDiffAcceptCombinedCurrentFirst')}
                            >
                              {t('detail.gitDiffAcceptCombinedCurrentFirst')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[7px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('both-theirs-first')}
                              title={t('detail.gitDiffAcceptCombinedIncomingFirst')}
                            >
                              {t('detail.gitDiffAcceptCombinedIncomingFirst')}
                            </button>
                            <button
                              type="button"
                              className="rounded-[7px] px-2.5 py-1 text-[10px] font-medium text-[color:var(--color-destructive)] transition-colors hover:bg-[color:var(--color-destructive-background)] disabled:cursor-not-allowed disabled:opacity-45"
                              disabled={conflictLoading || conflictSaving || !activeConflictBlock}
                              onClick={() => applyConflictBlockResolution('ignore')}
                              title={t('detail.gitDiffIgnoreCurrent')}
                            >
                              {t('detail.gitDiffIgnoreCurrent')}
                            </button>
                          </div>
                        </div>
                      ) : null}
                      <MonacoTextViewer
                        ref={resultViewerRef}
                        value={conflictDraft}
                        filePath={`${activeFile.path}:resolved`}
                        language={languageHint}
                        readOnly={conflictSaving}
                        modelNamespace="git-conflict-resolved"
                        padding={resultViewerPadding}
                        hiddenLineRanges={resultHiddenLineRanges}
                        onChange={(nextValue) => {
                          conflictDraftDirtyRef.current = true
                          setConflictDraft(nextValue)
                        }}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }),
)

export { DetailGitDiffContent }
