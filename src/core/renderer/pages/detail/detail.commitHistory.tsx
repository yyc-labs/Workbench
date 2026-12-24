import { Copy } from 'lucide-react'
import { type Dispatch, type MouseEvent as ReactMouseEvent, type SetStateAction, useEffect, useRef, useState } from 'react'
import { Tooltip } from '../../components/ui/tooltip'
import { translateCurrent } from '../../i18n'
import { formatCommitDate } from './detail.aiFlow'
import type { DetailGitSnapshot } from './detail.types'

type GitHistoryCommit = DetailGitSnapshot['recentCommits'][number]
type CopyStatus = 'idle' | 'success' | 'error'

export type CommitHistoryDisplayItem = GitHistoryCommit & {
  withinRecentBatch: boolean
  isLocalHead: boolean
  isUpstreamHead: boolean
  relationLabel: string
}

export function formatFilesChangedLabel(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return translateCurrent('detail.commitHistoryFilesChanged', { count: 0 })
  return count === 1 ? translateCurrent('detail.commitHistoryFilesChanged', { count }) : translateCurrent('detail.commitHistoryFilesChangedPlural', { count })
}

export function buildCommitHistoryDisplayItems(
  commits: GitHistoryCommit[],
  options: {
    localHead?: string
    upstreamHead?: string
    hasUpstream: boolean
    upstreamGone: boolean
    branchAhead: number
    branchBehind: number
  },
): CommitHistoryDisplayItem[] {
  const COMMIT_BATCH_WINDOW_MS = 15_000
  const commitTimes = commits.map((commit) => new Date(commit.committedAt).getTime())
  const localHeadLower = options.localHead?.toLowerCase()
  const upstreamHeadLower = options.upstreamHead?.toLowerCase()
  const relationLabel = !options.hasUpstream
    ? translateCurrent('detail.commitHistoryRelationNoUpstream')
    : options.upstreamGone
      ? translateCurrent('detail.commitHistoryRelationUpstreamGone')
      : options.branchAhead === 0 && options.branchBehind === 0
        ? translateCurrent('detail.commitHistoryRelationSynced')
        : options.branchAhead > 0 && options.branchBehind > 0
          ? translateCurrent('detail.commitHistoryRelationAheadBehind', { ahead: options.branchAhead, behind: options.branchBehind })
          : options.branchAhead > 0
            ? translateCurrent('detail.commitHistoryRelationAhead', { ahead: options.branchAhead })
            : options.branchBehind > 0
              ? translateCurrent('detail.commitHistoryRelationBehind', { behind: options.branchBehind })
              : translateCurrent('detail.commitHistoryRelationUnknown')

  return commits.map((commit, index) => {
    const currentTime = commitTimes[index]
    const commitHashLower = commit.hash.toLowerCase()
    const isLocalHead = Boolean(localHeadLower && commitHashLower === localHeadLower)
    const isUpstreamHead = Boolean(upstreamHeadLower && commitHashLower === upstreamHeadLower)
    if (!Number.isFinite(currentTime)) {
      return {
        ...commit,
        withinRecentBatch: false,
        isLocalHead,
        isUpstreamHead,
        relationLabel,
      }
    }

    const prevTime = index > 0 ? commitTimes[index - 1] : Number.NaN
    const nextTime = index < commits.length - 1 ? commitTimes[index + 1] : Number.NaN
    const nearPrev = Number.isFinite(prevTime) && Math.abs(prevTime - currentTime) <= COMMIT_BATCH_WINDOW_MS
    const nearNext = Number.isFinite(nextTime) && Math.abs(nextTime - currentTime) <= COMMIT_BATCH_WINDOW_MS
    const withinRecentBatch = nearPrev || nearNext

    return {
      ...commit,
      withinRecentBatch,
      isLocalHead,
      isUpstreamHead,
      relationLabel,
    }
  })
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fallback below.
    }
  }

  if (typeof document === 'undefined') return false

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.top = '0'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)

  textarea.focus()
  textarea.select()

  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    document.body.removeChild(textarea)
  }

  return copied
}

export function CommitHistoryItem({
  commit,
  expandedCommitHashes,
  setExpandedCommitHashes,
  onOpenCommitFiles,
  isLast = false,
}: {
  commit: CommitHistoryDisplayItem
  expandedCommitHashes: ReadonlySet<string>
  setExpandedCommitHashes: Dispatch<SetStateAction<Set<string>>>
  onOpenCommitFiles: (event: ReactMouseEvent<HTMLDivElement>, commit: CommitHistoryDisplayItem) => void
  isLast?: boolean
}) {
  const active = expandedCommitHashes.has(commit.hash)
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle')
  const hashLabel = copyStatus === 'success' ? translateCurrent('detail.commitHistoryCopied') : copyStatus === 'error' ? translateCurrent('detail.commitHistoryCopyFailed') : commit.shortHash
  const showRelationBadge = commit.isLocalHead || commit.isUpstreamHead
  const dotTone = active || commit.isLocalHead ? 'bg-[color:var(--color-primary)]' : commit.isUpstreamHead ? 'bg-[color:var(--color-success)]' : commit.withinRecentBatch ? 'bg-[color:var(--color-warning)]' : 'bg-[color:var(--color-muted-foreground)]/35'
  const subjectRef = useRef<HTMLSpanElement | null>(null)
  const [subjectTruncated, setSubjectTruncated] = useState(false)

  useEffect(() => {
    const el = subjectRef.current
    if (!el) return
    const measure = () => setSubjectTruncated(el.scrollWidth > el.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [commit.subject])

  useEffect(() => {
    if (copyStatus === 'idle') return
    const timer = window.setTimeout(() => {
      setCopyStatus('idle')
    }, 1500)
    return () => {
      window.clearTimeout(timer)
    }
  }, [copyStatus])

  const handleCopyHash = async () => {
    const ok = await copyTextToClipboard(commit.hash)
    setCopyStatus(ok ? 'success' : 'error')
  }

  const toggleCommit = () =>
    setExpandedCommitHashes((prev) => {
      const next = new Set(prev)
      if (next.has(commit.hash)) next.delete(commit.hash)
      else next.add(commit.hash)
      return next
    })

  return (
    <div className="relative pl-5">
      {!isLast && <span aria-hidden className="absolute bottom-[-14px] left-[5px] top-[22px] w-px bg-[color:var(--color-border)]" />}
      <span aria-hidden className={`absolute left-[2px] top-[14px] h-2 w-2 rounded-full ${dotTone} ${active ? 'ring-4 ring-[color:var(--color-primary)]/15' : ''}`} />
      <div
        role="button"
        tabIndex={0}
        className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-2 transition-colors ${active ? 'bg-[color:var(--color-primary)]/10' : 'hover:bg-[color:var(--color-accent)]/50'}`}
        onClick={toggleCommit}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onOpenCommitFiles(event, commit)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggleCommit()
        }}
      >
        <Tooltip content={commit.subject} disabled={!subjectTruncated} className="min-w-0 flex-1">
          <span ref={subjectRef} className="block truncate text-[13.5px] font-medium tracking-[-0.01em] text-[color:var(--color-foreground)]">
            {commit.subject}
          </span>
        </Tooltip>
        <span className="flex shrink-0 items-center gap-2 text-[12px] text-[color:var(--color-muted-foreground)]">
          {commit.isLocalHead && <span className="rounded-full border border-[color:var(--color-primary)]/40 bg-[color:var(--color-primary)]/12 px-1.5 py-px text-[10.5px] font-medium text-[color:var(--color-primary)]">{translateCurrent('detail.commitHistoryLocalHead')}</span>}
          {commit.isUpstreamHead && <span className="rounded-full border border-[color:var(--color-success)]/45 bg-[color:var(--color-success-background)] px-1.5 py-px text-[10.5px] font-medium text-[color:var(--color-success)]">{translateCurrent('detail.commitHistoryUpstream')}</span>}
          {showRelationBadge && <span className="hidden 2xl:inline">{commit.relationLabel}</span>}
          {commit.withinRecentBatch && <span className="hidden text-[color:var(--color-warning)] xl:inline">{translateCurrent('detail.commitHistorySameBatch')}</span>}
          <span className="hidden md:inline">{formatFilesChangedLabel(commit.filesChanged)}</span>
          <span className="hidden shrink-0 tabular-nums md:inline">{formatCommitDate(commit.committedAt)}</span>
          <button
            type="button"
            className={`inline-flex shrink-0 cursor-pointer select-none items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
              copyStatus === 'success'
                ? 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]'
                : copyStatus === 'error'
                  ? 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)]'
                  : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
            }`}
            onClick={(event) => {
              event.stopPropagation()
              void handleCopyHash()
            }}
            title={translateCurrent('detail.commitHistoryCopyHashTooltip')}
          >
            <Copy className="h-3 w-3" />
            {hashLabel}
          </button>
        </span>
      </div>

      {active && (
        <div className="ml-1 mt-2 border-l-2 border-[color:var(--color-border)] pb-1 pl-2.5">
          <p className="text-[11.5px] text-[color:var(--color-muted-foreground)]">
            {commit.authorName || translateCurrent('detail.commitHistoryUnknownAuthor')}
            {commit.refs.length > 0 ? ` · ${commit.refs.join(', ')}` : ''}
          </p>
          {commit.bullets.length > 0 && (
            <div className="mt-2 space-y-1">
              {commit.bullets.map((line, idx) => (
                <div key={`${commit.hash}-b-${idx}`} className="flex items-start gap-1.5 text-[12.5px] leading-[21px] text-[color:var(--color-foreground)]">
                  <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[color:var(--color-muted-foreground)]/70" />
                  <span className="min-w-0 break-words">{line.replace(/^-+\s*/, '')}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
