import { Check, ClipboardCopy, GitCommitHorizontal, History, Loader2, X } from 'lucide-react'
import { type Dispatch, type MouseEvent as ReactMouseEvent, type ReactNode, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from '../code/code.clipboard'
import { DetailAiCommitErrorCopyPopover } from './DetailAiCommitErrorCopyPopover'
import { AI_COMMIT_STATUS_TEXT_CLASS, AiStepStatusIcon, DetailAiCommitLogFeed } from './DetailAiCommitLogFeed'
import { DetailCommitFilesCard } from './DetailCommitFilesCard'
import type { AiCommitLogEntry, AiCommitPreflightItem } from './detail.aiCommitPanel.types'
import { type CommitHistoryDisplayItem, CommitHistoryItem } from './detail.commitHistory'
import { buildErrorReportItems, buildErrorReportText, type ErrorReportItem } from './detail.errorReport'
import type { AiCommitStatus } from './detail.types'

type DetailAiCommitMiddleColumnProps = {
  expandedCommitHashes: ReadonlySet<string>
  aiCommitBlockedReason?: string | null
  aiCommitStatus: AiCommitStatus
  aiCommitStatusText?: string
  aiCommitUndoError?: string | null
  aiCommitUndoGraceActive?: boolean
  aiCommitUndoGraceRemainingSeconds?: number
  commitHistoryItems: CommitHistoryDisplayItem[]
  gitErrors?: string[]
  hasMoreCommits: boolean
  loadingMoreCommits: boolean
  onLoadMoreCommits: () => void
  logEntries: AiCommitLogEntry[]
  onUseCommitMessage?: (message: string) => void
  onCopyCommitPrompt?: () => Promise<boolean>
  preflightItems?: AiCommitPreflightItem[]
  setExpandedCommitHashes: Dispatch<SetStateAction<Set<string>>>
  showCommitHistoryLoading: boolean
}

const PREFLIGHT_TEXT_CLASS_BY_TONE: Record<AiCommitPreflightItem['tone'], string> = {
  success: 'text-[color:var(--color-success)]',
  warning: 'text-[color:var(--color-warning)]',
  danger: 'text-[color:var(--color-destructive)]',
  neutral: 'text-[color:var(--color-muted-foreground)]',
}

const HISTORY_SKELETON_WIDTHS = ['w-[58%]', 'w-[42%]', 'w-[66%]', 'w-[50%]', 'w-[61%]', 'w-[47%]', 'w-[55%]', 'w-[64%]']

/** 提交历史与日志的高度比例（全局共享，不按项目分）。 */
const MIDDLE_SPLIT_STORAGE_KEY = 'app:aicommit-middle-column-split'
const MIDDLE_SPLIT_DEFAULT = 50
const MIDDLE_SPLIT_MIN = 20
const MIDDLE_SPLIT_MAX = 80

function clampMiddleSplit(value: number): number {
  return Math.min(MIDDLE_SPLIT_MAX, Math.max(MIDDLE_SPLIT_MIN, value))
}

function readMiddleSplit(): number {
  try {
    const raw = window.localStorage.getItem(MIDDLE_SPLIT_STORAGE_KEY)
    if (!raw) return MIDDLE_SPLIT_DEFAULT
    const value = Number(raw)
    return Number.isFinite(value) ? clampMiddleSplit(value) : MIDDLE_SPLIT_DEFAULT
  } catch {
    return MIDDLE_SPLIT_DEFAULT
  }
}

function writeMiddleSplit(value: number): void {
  try {
    window.localStorage.setItem(MIDDLE_SPLIT_STORAGE_KEY, String(value))
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

function PaneHeader({ icon: Icon, title, description, trailing }: { icon: typeof History; title: string; description: string; trailing?: ReactNode }) {
  return (
    <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2">
      <div className="inline-flex min-w-0 items-center gap-2">
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[13.5px] font-semibold tracking-[-0.01em] text-[color:var(--color-foreground)]">{title}</p>
          <p className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">{description}</p>
        </div>
      </div>
      {trailing ? <div className="flex shrink-0 items-center gap-2">{trailing}</div> : null}
    </div>
  )
}

function HistoryLoadingState() {
  return (
    <div className="git-panel-loading-surface min-h-0 flex-1 overflow-hidden pr-1">
      {HISTORY_SKELETON_WIDTHS.map((width, index) => (
        <div key={width} className="relative pl-5">
          {index < HISTORY_SKELETON_WIDTHS.length - 1 && <span aria-hidden className="absolute bottom-[-14px] left-[5px] top-[22px] w-px bg-[color:var(--color-border)]" />}
          <span aria-hidden className="git-panel-skeleton absolute left-[2px] top-[14px] h-2 w-2 rounded-full" />
          <div className="flex items-center gap-2 px-2 py-2">
            <div className={`git-panel-skeleton h-3.5 rounded ${width}`} />
            <div className="git-panel-skeleton ml-auto h-3 w-14 rounded" />
            <div className="git-panel-skeleton h-3 w-16 rounded" />
          </div>
        </div>
      ))}
    </div>
  )
}

function EmptyPane({ text }: { text: string }) {
  return <p className="flex min-h-0 flex-1 items-center justify-center rounded-[16px] border border-dashed border-[color:var(--color-border)] px-3 py-5 text-center text-xs text-[color:var(--color-muted-foreground)]">{text}</p>
}

type CopyFeedback = 'idle' | 'copied' | 'failed'

/** 复制结果只在按钮内部回显：短暂切换图标与文案，不弹 toast。 */
function useCopyFeedback(duration = 1400) {
  const [feedback, setFeedback] = useState<CopyFeedback>('idle')
  const timerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    [],
  )

  const flash = useCallback(
    (next: Exclude<CopyFeedback, 'idle'>) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      setFeedback(next)
      timerRef.current = window.setTimeout(() => setFeedback('idle'), duration)
    },
    [duration],
  )

  return [feedback, flash] as const
}

function HistoryAutoLoad({ enabled, loading, onLoadMore }: { enabled: boolean; loading: boolean; onLoadMore: () => void }) {
  const { t } = useI18n()
  const sentinelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = sentinelRef.current
    if (!element || !enabled) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore()
      },
      { rootMargin: '160px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, onLoadMore])

  if (!enabled) return null
  return (
    <div ref={sentinelRef} className="relative pl-5">
      <span aria-hidden className="absolute left-[5px] top-[-14px] h-[32px] w-px bg-[color:var(--color-border)]" />
      <span aria-hidden className={`absolute left-[2px] top-[14px] h-2 w-2 rounded-full ${loading ? 'animate-pulse bg-[color:var(--color-muted-foreground)]/40' : 'bg-[color:var(--color-border)]'}`} />
      <div className="flex items-center gap-1.5 px-2 py-2 text-[12px] text-[color:var(--color-muted-foreground)]/80">
        {loading && <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.8} />}
        {loading ? t('detail.middlePanelHistoryLoadingMore') : null}
      </div>
    </div>
  )
}

function HistoryPane({
  commitHistoryItems,
  expandedCommitHashes,
  hasMoreCommits,
  loadingMoreCommits,
  onLoadMoreCommits,
  setExpandedCommitHashes,
  showCommitHistoryLoading,
}: Pick<DetailAiCommitMiddleColumnProps, 'commitHistoryItems' | 'expandedCommitHashes' | 'hasMoreCommits' | 'loadingMoreCommits' | 'onLoadMoreCommits' | 'setExpandedCommitHashes' | 'showCommitHistoryLoading'>) {
  const { t } = useI18n()
  const [commitFilesCard, setCommitFilesCard] = useState<{ x: number; y: number; commit: CommitHistoryDisplayItem } | null>(null)

  useEffect(() => {
    if (commitFilesCard && !commitHistoryItems.some((commit) => commit.hash === commitFilesCard.commit.hash)) {
      setCommitFilesCard(null)
    }
  }, [commitFilesCard, commitHistoryItems])

  return (
    <section className="project-flush-main flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-3.5" style={{ contain: 'layout paint', isolation: 'isolate' }}>
      <PaneHeader icon={History} title={t('detail.middlePanelHistoryTitle')} description={t('detail.middlePanelHistoryDescription')} />
      {showCommitHistoryLoading ? (
        <HistoryLoadingState />
      ) : commitHistoryItems.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-auto pr-1">
          {commitHistoryItems.map((commit, index) => (
            <CommitHistoryItem
              key={commit.hash}
              commit={commit}
              expandedCommitHashes={expandedCommitHashes}
              setExpandedCommitHashes={setExpandedCommitHashes}
              onOpenCommitFiles={(event, target) => setCommitFilesCard({ x: event.clientX, y: event.clientY, commit: target })}
              isLast={index === commitHistoryItems.length - 1 && !hasMoreCommits}
            />
          ))}
          <HistoryAutoLoad enabled={hasMoreCommits} loading={loadingMoreCommits} onLoadMore={onLoadMoreCommits} />
        </div>
      ) : (
        <EmptyPane text={t('detail.middlePanelNoHistory')} />
      )}
      {commitFilesCard && <DetailCommitFilesCard x={commitFilesCard.x} y={commitFilesCard.y} commit={commitFilesCard.commit} onClose={() => setCommitFilesCard(null)} />}
    </section>
  )
}

function LogPane({
  aiCommitBlockedReason,
  aiCommitStatus,
  aiCommitStatusText,
  aiCommitUndoError,
  aiCommitUndoGraceActive = false,
  aiCommitUndoGraceRemainingSeconds = 0,
  gitErrors = [],
  logEntries,
  onUseCommitMessage,
  onCopyCommitPrompt,
  preflightItems = [],
}: Pick<DetailAiCommitMiddleColumnProps, 'aiCommitBlockedReason' | 'aiCommitStatus' | 'aiCommitStatusText' | 'aiCommitUndoError' | 'aiCommitUndoGraceActive' | 'aiCommitUndoGraceRemainingSeconds' | 'gitErrors' | 'logEntries' | 'onUseCommitMessage' | 'onCopyCommitPrompt' | 'preflightItems'>) {
  const { t } = useI18n()
  const statusTrailing = aiCommitStatusText ? (
    <span className={`inline-flex min-w-0 items-center gap-1.5 truncate text-[11.5px] font-medium ${AI_COMMIT_STATUS_TEXT_CLASS[aiCommitStatus]}`} title={aiCommitStatusText}>
      <AiStepStatusIcon status={aiCommitStatus === 'idle' ? 'pending' : aiCommitStatus} />
      <span className="truncate">{aiCommitStatusText}</span>
    </span>
  ) : null

  const [errorPicker, setErrorPicker] = useState<{ x: number; y: number; pickedIds: string[] } | null>(null)
  const [copyFeedback, flashCopyFeedback] = useCopyFeedback()

  const stateLabels = useMemo(() => preflightItems.map((item) => item.label), [preflightItems])
  const errorItems = useMemo(() => buildErrorReportItems(t, gitErrors, logEntries), [gitErrors, logEntries, t])
  const latestError = errorItems[0]

  const copyErrorItems = (items: ErrorReportItem[]): Promise<boolean> => {
    if (items.length === 0) return Promise.resolve(false)
    return copyTextToClipboard(buildErrorReportText(t, items, stateLabels))
  }

  const openErrorPicker = (event: ReactMouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setErrorPicker({ x: event.clientX, y: event.clientY, pickedIds: latestError ? [latestError.id] : [] })
  }

  return (
    <section className="project-flush-main flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-3.5" style={{ contain: 'layout paint', isolation: 'isolate' }}>
      <PaneHeader icon={GitCommitHorizontal} title={t('detail.middlePanelLogTitle')} description={t('detail.middlePanelLogDescription')} trailing={statusTrailing} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/60">
        {gitErrors.length > 0 && (
          <div className="shrink-0 border-b border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)]/70 px-3 py-1.5">
            {gitErrors.map((message) => (
              <p key={message} className="truncate text-[11px] leading-4 text-[color:var(--color-destructive)]" title={message}>
                {message}
              </p>
            ))}
          </div>
        )}
        {(preflightItems.length > 0 || aiCommitUndoGraceActive || aiCommitUndoError || aiCommitBlockedReason || errorItems.length > 0) && (
          <div className="shrink-0 border-b border-[color:var(--color-border)] px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px]">
              {preflightItems.map((item) => (
                <span key={item.key} className={`max-w-[220px] truncate ${PREFLIGHT_TEXT_CLASS_BY_TONE[item.tone]}`} title={item.title}>
                  {item.label}
                </span>
              ))}
              {aiCommitUndoGraceActive && (
                <span className="text-[color:var(--color-warning)]">
                  {t('detail.aiCommitUndoAuthActive')} {aiCommitUndoGraceRemainingSeconds}s
                </span>
              )}
              {aiCommitUndoError && (
                <span className="max-w-[360px] truncate text-[color:var(--color-destructive)]" title={aiCommitUndoError}>
                  {aiCommitUndoError}
                </span>
              )}
              {aiCommitBlockedReason && <span className="text-[color:var(--color-warning)]">{aiCommitBlockedReason}</span>}
              {errorItems.length > 0 && (
                <button
                  type="button"
                  className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  onClick={() => {
                    void copyErrorItems(latestError ? [latestError] : []).then((copied) => flashCopyFeedback(copied ? 'copied' : 'failed'))
                  }}
                  onContextMenu={openErrorPicker}
                  title={t('detail.middlePanelCopyErrorsHint')}
                >
                  <span key={`${latestError?.id ?? 'none'}:${errorItems.length}`} className="log-error-copy-nudge inline-flex">
                    <span key={copyFeedback} className={copyFeedback === 'idle' ? 'inline-flex text-[color:var(--color-destructive)]' : 'log-error-copy-confirm inline-flex'}>
                      {copyFeedback === 'copied' ? <Check className="h-3 w-3 text-[color:var(--color-success)]" /> : copyFeedback === 'failed' ? <X className="h-3 w-3 text-[color:var(--color-destructive)]" /> : <ClipboardCopy className="h-3 w-3" />}
                    </span>
                  </span>
                  <span className={copyFeedback === 'copied' ? 'text-[color:var(--color-success)]' : copyFeedback === 'failed' ? 'text-[color:var(--color-destructive)]' : undefined}>
                    {copyFeedback === 'copied' ? t('detail.middlePanelCopyErrorsCopied') : copyFeedback === 'failed' ? t('detail.middlePanelCopyErrorsFailedShort') : t('detail.middlePanelCopyErrors')}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
        <DetailAiCommitLogFeed entries={logEntries} onUseCommitMessage={onUseCommitMessage} onCopyCommitPrompt={onCopyCommitPrompt} />
      </div>

      {errorPicker && <DetailAiCommitErrorCopyPopover x={errorPicker.x} y={errorPicker.y} items={errorItems} initialPickedIds={errorPicker.pickedIds} onCopy={copyErrorItems} onClose={() => setErrorPicker(null)} />}
    </section>
  )
}

export function DetailAiCommitMiddleColumn(props: DetailAiCommitMiddleColumnProps) {
  const { t } = useI18n()
  const [historyRatio, setHistoryRatio] = useState(readMiddleSplit)
  const [isResizing, setIsResizing] = useState(false)
  const [isDividerHover, setIsDividerHover] = useState(false)
  const ratioRef = useRef(historyRatio)
  const containerRef = useRef<HTMLDivElement>(null)
  const cleanupDragRef = useRef<(() => void) | null>(null)

  useEffect(() => () => cleanupDragRef.current?.(), [])

  const updateRatio = useCallback((next: number) => {
    const clamped = clampMiddleSplit(next)
    ratioRef.current = clamped
    setHistoryRatio(clamped)
    return clamped
  }, [])

  const startResize = (event: React.PointerEvent<HTMLHRElement>) => {
    if (event.button !== 0) return
    const height = containerRef.current?.getBoundingClientRect().height ?? 0
    if (height <= 0) return
    event.preventDefault()
    cleanupDragRef.current?.()
    const startY = event.clientY
    const startRatio = ratioRef.current
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
    setIsResizing(true)

    const onMove = (moveEvent: PointerEvent) => {
      updateRatio(startRatio + ((moveEvent.clientY - startY) / height) * 100)
    }
    const onEnd = () => {
      cleanupDragRef.current?.()
      writeMiddleSplit(ratioRef.current)
      setIsResizing(false)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      cleanupDragRef.current = null
    }
    cleanupDragRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  const resetSplit = () => {
    updateRatio(MIDDLE_SPLIT_DEFAULT)
    writeMiddleSplit(MIDDLE_SPLIT_DEFAULT)
  }

  return (
    <div ref={containerRef} className="project-flush-stack flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-col" style={{ flex: `${historyRatio} 1 0%` }}>
        <HistoryPane
          commitHistoryItems={props.commitHistoryItems}
          expandedCommitHashes={props.expandedCommitHashes}
          hasMoreCommits={props.hasMoreCommits}
          loadingMoreCommits={props.loadingMoreCommits}
          onLoadMoreCommits={props.onLoadMoreCommits}
          setExpandedCommitHashes={props.setExpandedCommitHashes}
          showCommitHistoryLoading={props.showCommitHistoryLoading}
        />
      </div>
      <div
        className="relative flex min-h-0 flex-col border-t border-[color:var(--color-border)] transition-colors"
        style={{
          flex: `${100 - historyRatio} 1 0%`,
          ...(isDividerHover || isResizing ? { borderTopColor: 'color-mix(in srgb, var(--color-primary) 55%, transparent)' } : {}),
        }}
      >
        <hr
          aria-orientation="horizontal"
          aria-valuenow={Math.round(historyRatio)}
          aria-valuemin={MIDDLE_SPLIT_MIN}
          aria-valuemax={MIDDLE_SPLIT_MAX}
          tabIndex={0}
          title={t('detail.middlePanelResizeDivider')}
          className="absolute inset-x-0 -top-1.5 z-20 m-0 h-3 cursor-row-resize touch-none border-0"
          onPointerEnter={() => setIsDividerHover(true)}
          onPointerLeave={() => setIsDividerHover(false)}
          onPointerDown={startResize}
          onDoubleClick={resetSplit}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            writeMiddleSplit(updateRatio(ratioRef.current + (event.key === 'ArrowDown' ? 2 : -2)))
          }}
        />
        <LogPane
          aiCommitBlockedReason={props.aiCommitBlockedReason}
          aiCommitStatus={props.aiCommitStatus}
          aiCommitStatusText={props.aiCommitStatusText}
          aiCommitUndoError={props.aiCommitUndoError}
          aiCommitUndoGraceActive={props.aiCommitUndoGraceActive}
          aiCommitUndoGraceRemainingSeconds={props.aiCommitUndoGraceRemainingSeconds}
          gitErrors={props.gitErrors}
          logEntries={props.logEntries}
          onUseCommitMessage={props.onUseCommitMessage}
          onCopyCommitPrompt={props.onCopyCommitPrompt}
          preflightItems={props.preflightItems}
        />
      </div>
    </div>
  )
}
