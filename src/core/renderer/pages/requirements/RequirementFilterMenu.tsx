import { ChevronDown, Funnel } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, useDropdownLayer } from '../../components/ui/dropdown'
import type { InterpolationValues } from '../../i18n/messages'
import type { RequirementStatusFilter } from './requirementPage.utils'
import { REQUIREMENT_FILTER_OPTIONS, requirementCounts, requirementStatusLabel } from './requirementPage.utils'

type RequirementFilterMenuProps = {
  summaries: RequirementSummary[]
  filter: RequirementStatusFilter
  onFilterChange: (filter: RequirementStatusFilter) => void
  tags: string[]
  activeTag: string | null
  onTagChange: (tag: string | null) => void
  t: (key: string, values?: InterpolationValues) => string
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{children}</p>
}

/** 应用头部的筛选入口：一个按钮 + 一个下拉，内部按「状态 / 标签」分两节。 */
export function RequirementFilterMenu({ summaries, filter, onFilterChange, tags, activeTag, onTagChange, t }: RequirementFilterMenuProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const { layout } = useDropdownLayer({ open, onClose: () => setOpen(false), triggerRef, contentRef, matchTriggerWidth: false, minWidth: 232, preferredMaxHeight: 380 })

  const counts = useMemo(() => requirementCounts(summaries), [summaries])
  const openCount = summaries.filter((item) => item.status !== 'done' && item.status !== 'dropped').length
  const filterLabel = filter === 'open' ? t('requirement.filter.open') : filter === 'all' ? t('requirement.filter.all') : requirementStatusLabel(filter, t)
  const triggerLabel = activeTag ? `${filterLabel} · ${activeTag}` : filterLabel

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title={t('requirement.filters.title')}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors ${
          open || activeTag !== null || filter !== 'open' ? 'border-[color:var(--color-primary)]/45 bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'border-[color:var(--color-border)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
        }`}
      >
        <Funnel className="h-3.5 w-3.5" />
        <span className="max-w-[150px] truncate">{triggerLabel}</span>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open ? (
        <div
          ref={contentRef}
          role="menu"
          className={dropdownSurfaceClassName}
          style={{
            ...dropdownSurfaceStyle,
            top: layout?.top ?? 0,
            left: layout?.left ?? 0,
            width: layout?.width ?? 232,
            maxHeight: layout?.maxHeight ?? 380,
            visibility: layout ? 'visible' : 'hidden',
          }}
        >
          <div className="max-h-[inherit] overflow-y-auto">
            <SectionLabel>{t('requirement.detail.statusSection')}</SectionLabel>
            {REQUIREMENT_FILTER_OPTIONS.map((option) => {
              const active = filter === option
              const label = option === 'open' ? t('requirement.filter.open') : option === 'all' ? t('requirement.filter.all') : requirementStatusLabel(option, t)
              const count = option === 'all' ? summaries.length : option === 'open' ? openCount : counts[option]
              return (
                <button
                  key={option}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onFilterChange(option)
                    setOpen(false)
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-[13px] px-3 py-2 text-left text-[13px] transition-colors ${active ? 'bg-[color:var(--color-accent)] font-medium text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'}`}
                >
                  <span>{label}</span>
                  <span className={`tabular-nums text-[11px] ${count === 0 ? 'opacity-60' : ''}`}>{count}</span>
                </button>
              )
            })}

            {tags.length > 0 && (
              <>
                <SectionLabel>{t('requirement.filters.tags')}</SectionLabel>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onTagChange(null)
                    setOpen(false)
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-[13px] px-3 py-2 text-left text-[13px] transition-colors ${activeTag === null ? 'bg-[color:var(--color-accent)] font-medium text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'}`}
                >
                  {t('requirement.filter.all')}
                </button>
                {tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onTagChange(activeTag === tag ? null : tag)
                      setOpen(false)
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-[13px] px-3 py-2 text-left text-[13px] transition-colors ${activeTag === tag ? 'bg-[color:var(--color-accent)] font-medium text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'}`}
                  >
                    <span className="min-w-0 truncate">{tag}</span>
                    <span className="tabular-nums text-[11px] opacity-70">{summaries.filter((item) => item.tags.includes(tag)).length}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      ) : null}
    </>
  )
}
