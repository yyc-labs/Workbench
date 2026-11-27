import { useMemo } from 'react'
import type { RequirementSummary } from '../../../shared/types/requirement'
import type { InterpolationValues } from '../../i18n/messages'
import type { RequirementStatusFilter } from './requirementPage.utils'
import { REQUIREMENT_FILTER_OPTIONS, requirementCounts, requirementStatusLabel } from './requirementPage.utils'

type RequirementFiltersProps = {
  summaries: RequirementSummary[]
  filter: RequirementStatusFilter
  onFilterChange: (filter: RequirementStatusFilter) => void
  tags: string[]
  activeTag: string | null
  onTagChange: (tag: string | null) => void
  t: (key: string, values?: InterpolationValues) => string
}

/** 左栏只做「看规模、挑范围」，计数直接来自当前列表，不额外请求。 */
export function RequirementFilters({ summaries, filter, onFilterChange, tags, activeTag, onTagChange, t }: RequirementFiltersProps) {
  const counts = useMemo(() => requirementCounts(summaries), [summaries])
  const openCount = summaries.filter((item) => item.status !== 'done' && item.status !== 'dropped').length

  return (
    <section className="surface-card flex h-full min-h-0 flex-col gap-3 overflow-hidden rounded-[20px] p-3">
      <div className="shrink-0">
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('requirement.filters.title')}</h3>
        <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{t('requirement.filters.openHint', { count: openCount })}</p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {REQUIREMENT_FILTER_OPTIONS.map((option) => {
          const active = filter === option
          const label = option === 'open' ? t('requirement.filter.open') : option === 'all' ? t('requirement.filter.all') : requirementStatusLabel(option, t)
          const count = option === 'all' ? summaries.length : option === 'open' ? openCount : counts[option]
          return (
            <button
              key={option}
              type="button"
              onClick={() => onFilterChange(option)}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${active ? 'bg-[color:var(--color-accent)] font-medium text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'}`}
            >
              <span>{label}</span>
              <span className={`tabular-nums ${count === 0 ? 'text-[color:var(--color-muted-foreground)]/60' : ''}`}>{count}</span>
            </button>
          )
        })}
      </div>

      {tags.length > 0 && (
        <div className="shrink-0 border-t border-[color:var(--color-border)]/60 pt-3">
          <h4 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.filters.tags')}</h4>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => onTagChange(null)}
              className={`rounded-full border border-[color:var(--color-border)]/60 px-2 py-1 text-[11px] transition-colors ${activeTag === null ? 'border-transparent bg-primary text-white' : 'bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
            >
              {t('requirement.filter.all')}
            </button>
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onTagChange(activeTag === tag ? null : tag)}
                className={`rounded-full border border-[color:var(--color-border)]/60 px-2 py-1 text-[11px] transition-colors ${activeTag === tag ? 'border-transparent bg-primary text-white' : 'bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
