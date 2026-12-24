import { Files, Folder, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import type { CommitHistoryDisplayItem } from './detail.commitHistory'

type DetailCommitFilesCardProps = {
  x: number
  y: number
  commit: CommitHistoryDisplayItem
  onClose: () => void
}

type FileGroup = {
  directory: string
  files: { path: string; name: string }[]
}

const CARD_WIDTH = 440
const LIST_MAX_HEIGHT = 340
const VIEWPORT_PADDING = 10
const POINTER_GAP = 8
const HEADER_ESTIMATED_HEIGHT = 76
const ROW_ESTIMATED_HEIGHT = 22

function groupCommitFiles(paths: string[]): FileGroup[] {
  const groups: FileGroup[] = []
  const byDirectory = new Map<string, FileGroup>()
  for (const path of paths) {
    const slashIndex = path.lastIndexOf('/')
    const directory = slashIndex >= 0 ? path.slice(0, slashIndex + 1) : ''
    const name = slashIndex >= 0 ? path.slice(slashIndex + 1) : path
    let group = byDirectory.get(directory)
    if (!group) {
      group = { directory, files: [] }
      byDirectory.set(directory, group)
      groups.push(group)
    }
    group.files.push({ path, name })
  }
  return groups
}

/** 右键提交历史项时弹出的提交文件清单卡片：按目录分组，数据来自提交历史自身的 changedFiles。 */
export function DetailCommitFilesCard({ x, y, commit, onClose }: DetailCommitFilesCardProps) {
  const { t } = useI18n()
  const groups = groupCommitFiles(commit.changedFiles)
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && cardRef.current?.contains(target)) return
      onClose()
    }
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [onClose])

  const estimatedHeight = HEADER_ESTIMATED_HEIGHT + Math.min(LIST_MAX_HEIGHT, Math.max(1, commit.changedFiles.length + groups.length) * ROW_ESTIMATED_HEIGHT)
  const height = measuredHeight ?? estimatedHeight
  const width = Math.min(CARD_WIDTH, Math.max(240, window.innerWidth - VIEWPORT_PADDING * 2))
  const left = Math.min(Math.max(VIEWPORT_PADDING, x), Math.max(VIEWPORT_PADDING, window.innerWidth - width - VIEWPORT_PADDING))
  const spaceBelow = window.innerHeight - y - POINTER_GAP - VIEWPORT_PADDING
  const opensUpward = spaceBelow < height && y > spaceBelow
  const top = opensUpward ? Math.max(VIEWPORT_PADDING, y - height - POINTER_GAP) : Math.min(y + POINTER_GAP, Math.max(VIEWPORT_PADDING, window.innerHeight - height - VIEWPORT_PADDING))

  useLayoutEffect(() => {
    const element = cardRef.current
    if (!element) return
    const next = element.offsetHeight
    setMeasuredHeight((prev) => (prev === next ? prev : next))
  })

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={t('detail.commitHistoryFilesCardTitle')}
      className="fixed flex flex-col overflow-hidden rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/98 text-[color:var(--color-popover-foreground)] shadow-[var(--shadow-popover)] backdrop-blur-[16px]"
      style={{ top, left, width, zIndex: 9998, WebkitBackdropFilter: 'saturate(160%) blur(16px)' }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="flex shrink-0 items-center gap-2 px-3.5 py-2.5">
        <Files className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
        <span className="text-[12.5px] font-semibold text-[color:var(--color-foreground)]">{t('detail.commitHistoryFilesCardTitle')}</span>
        <span className="rounded-full bg-[color:var(--color-secondary)] px-2 py-0.5 text-[10.5px] font-medium tabular-nums text-[color:var(--color-secondary-foreground)]">{commit.changedFiles.length}</span>
        <button
          type="button"
          className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={onClose}
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.8} />
        </button>
      </div>

      <div className="shrink-0 border-t border-[color:var(--color-border)]/60 px-3.5 py-2">
        <p className="flex min-w-0 items-baseline gap-2 text-[11.5px]">
          <span className="min-w-0 flex-1 truncate text-[color:var(--color-secondary-foreground)]" title={commit.subject}>
            {commit.subject}
          </span>
          <span className="shrink-0 font-mono text-[10.5px] text-[color:var(--color-muted-foreground)]">{commit.shortHash}</span>
        </p>
      </div>

      <div className="overflow-y-auto border-t border-[color:var(--color-border)]/60 px-2.5 py-2" style={{ maxHeight: LIST_MAX_HEIGHT }}>
        {groups.length === 0 ? (
          <p className="px-2 py-4 text-center text-[12px] text-[color:var(--color-muted-foreground)]">{t('detail.commitHistoryFilesCardEmpty')}</p>
        ) : (
          groups.map((group) => (
            <div key={group.directory || '.'} className="mb-2 last:mb-0">
              <div className="flex min-w-0 items-center gap-1.5 px-2 pb-1">
                <Folder className="h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]/70" strokeWidth={1.8} />
                <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[color:var(--color-muted-foreground)]" title={group.directory || '.'}>
                  {group.directory || '.'}
                </span>
                <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]/70">{group.files.length}</span>
              </div>
              <ul className="ml-[5px] border-l border-[color:var(--color-border)] pl-2.5">
                {group.files.map((file) => (
                  <li key={file.path} className="flex min-w-0 items-center gap-2 rounded-[7px] px-2 py-1 transition-colors hover:bg-[color:var(--color-accent)]/80" title={file.path}>
                    <span className="h-1 w-1 shrink-0 rounded-full bg-[color:var(--color-muted-foreground)]/55" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[color:var(--color-foreground)]">{file.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </div>,
    document.body,
  )
}
