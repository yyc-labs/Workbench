import { ArrowRight, ListTree } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { useI18n } from '../../i18n'
import { parseConflictMarkers } from './detail.gitDiffConflicts'
import { buildDiffChangeGroups, parseGitDiffSourceRows } from './detail.gitDiffSource'

export type GitDiffStructureJump = { kind: 'diff'; rowIndex: number } | { kind: 'conflict'; blockIndex: number }

type DetailGitDiffStructureCardProps = {
  filePath: string
  isConflict: boolean
  diffContent: string
  conflictContent: string
  loading: boolean
  /** 当前视口所在的改动块序号，由 diff 视图实时回传。 */
  activeIndex: number | null
  onJump: (target: GitDiffStructureJump) => void
}

type StructureItem = {
  key: string
  lineRange: string
  preview: string
  added: number
  deleted: number
  jump: GitDiffStructureJump
}

export function DetailGitDiffStructureCard({ filePath, isConflict, diffContent, conflictContent, loading, activeIndex, onJump }: DetailGitDiffStructureCardProps) {
  const { t } = useI18n()
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (activeIndex === null) return
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const items = useMemo<StructureItem[]>(() => {
    if (isConflict) {
      return parseConflictMarkers(conflictContent).blocks.map((block, index) => ({
        key: `conflict-${block.id}`,
        lineRange: t('detail.diffStructureLineRange', { start: block.startLine, end: block.endLine }),
        preview: `${block.oursLabel} / ${block.theirsLabel}`,
        added: 0,
        deleted: 0,
        jump: { kind: 'conflict' as const, blockIndex: index },
      }))
    }
    return buildDiffChangeGroups(parseGitDiffSourceRows(diffContent)).map((group) => ({
      key: `diff-${group.rowIndex}`,
      lineRange: t('detail.diffStructureLineRange', { start: group.startLine, end: group.endLine }),
      preview: group.preview || t('detail.diffStructureChange'),
      added: group.added,
      deleted: group.deleted,
      jump: { kind: 'diff' as const, rowIndex: group.rowIndex },
    }))
  }, [conflictContent, diffContent, isConflict, t])

  return (
    <div className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-2.5">
      <div className="flex items-center gap-2 px-0.5 pb-2">
        <ListTree className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-[color:var(--color-foreground)]">{t('detail.diffStructureTitle')}</span>
        <span className="shrink-0 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('detail.diffStructureCount', { count: items.length })}</span>
      </div>
      <p className="mb-2 truncate px-0.5 font-mono text-[10px] text-[color:var(--color-muted-foreground)]" title={filePath}>
        {filePath}
      </p>
      {loading ? (
        <p className="px-1 py-3 text-center text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.diffStructureLoading')}</p>
      ) : items.length === 0 ? (
        <p className="px-1 py-3 text-center text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.diffStructureEmpty')}</p>
      ) : (
        <div className="space-y-1">
          {items.map((item, index) => (
            <button
              key={item.key}
              ref={(element) => {
                itemRefs.current[index] = element
              }}
              type="button"
              className={`flex w-full items-center gap-2 rounded-[9px] border px-2 py-1.5 text-left transition-colors ${index === activeIndex ? 'border-[color:var(--color-primary)]/35 bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'border-transparent hover:border-[color:var(--color-border)] hover:bg-[color:var(--color-accent)]'}`}
              onClick={() => onJump(item.jump)}
              title={t('detail.diffStructureJump')}
            >
              <span className="shrink-0 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">#{index + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{item.lineRange}</span>
                <span className="block truncate text-[10px] text-[color:var(--color-muted-foreground)]">{item.preview}</span>
              </span>
              <span className="shrink-0 font-mono text-[10px]">
                {item.added > 0 ? <span className="text-[color:var(--color-success)]">+{item.added}</span> : null}
                {item.deleted > 0 ? <span className="text-[color:var(--color-destructive)]">-{item.deleted}</span> : null}
              </span>
              <ArrowRight className="h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
