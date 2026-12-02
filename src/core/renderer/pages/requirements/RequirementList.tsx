import { Check, Moon, Send } from 'lucide-react'
import { REQUIREMENT_LOCAL_AGENT_ID, type RequirementDayBucket } from '../../../shared/requirement/requirement.rules'
import type { RequirementStatus, RequirementSummary } from '../../../shared/types/requirement'
import { Tooltip } from '../../components/ui/tooltip'
import type { InterpolationValues } from '../../i18n/messages'
import { requirementDayBucketLabel, requirementPriorityLabel, requirementScheduleLabel, requirementStatusClasses, requirementStatusLabel } from './requirementPage.utils'

export type RequirementGroup = { bucket: RequirementDayBucket; items: RequirementSummary[] }

type RequirementListProps = {
  groups: RequirementGroup[]
  activeId: string | null
  busyId: string | null
  loading: boolean
  totalCount: number
  onSelect: (id: string) => void
  onAdvance: (id: string, status: RequirementStatus) => void
  onScheduleTonight: (id: string) => void
  onDispatch: (id: string) => void
  t: (key: string, values?: InterpolationValues) => string
}

/** 行内动作的 tip 要即时出现，比 Tooltip 默认 180ms 更快。 */
const ROW_ACTION_TIP_DELAY_MS = 80

const NEXT_STATUS: Partial<Record<RequirementStatus, RequirementStatus>> = {
  todo: 'scheduled',
  scheduled: 'dispatched',
  dispatched: 'verifying',
  verifying: 'done',
}

function GroupHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="sticky top-0 z-10 flex justify-center py-1.5">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)]/92 px-3 py-0.5 text-[11px] font-medium tracking-wide text-[color:var(--color-muted-foreground)] backdrop-blur-sm">
        {label}
        <span className="tabular-nums opacity-70">{count}</span>
      </span>
    </div>
  )
}

function RowAction({ label, icon, onClick, disabled }: { label: string; icon: React.ReactNode; onClick: () => void; disabled: boolean }) {
  return (
    <Tooltip content={label} delayMs={ROW_ACTION_TIP_DELAY_MS}>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onClick()
        }}
        disabled={disabled}
        aria-label={label}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        {icon}
      </button>
    </Tooltip>
  )
}

/** 右栏需求列表：按排期分桶的行式时间线，条目只暴露「往下一步 / 排今晚 / 派发」三个动作，正文在中间查看区看。 */
export function RequirementList({ groups, activeId, busyId, loading, totalCount, onSelect, onAdvance, onScheduleTonight, onDispatch, t }: RequirementListProps) {
  return (
    <section className="surface-card flex h-full min-h-0 flex-col overflow-hidden rounded-[20px]">
      <div className="mx-3 my-3 min-h-0 flex-1 overflow-y-auto rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
        {loading && totalCount === 0 && <p className="px-1 py-6 text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>}
        {!loading && totalCount === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-sm text-[color:var(--color-foreground)]">{t('requirement.empty.title')}</p>
            <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.empty.hint')}</p>
          </div>
        )}

        {groups.map((group) => (
          <div key={group.bucket} className="mb-4 last:mb-0">
            <GroupHeader count={group.items.length} label={requirementDayBucketLabel(group.bucket, t)} />
            <div className="space-y-2">
              {group.items.map((item) => {
                const active = item.id === activeId
                const next = NEXT_STATUS[item.status]
                return (
                  <div key={item.id} className={`surface-card surface-card-hover flex items-start gap-3 rounded-2xl px-3.5 py-3 ${active ? 'ring-1 ring-[color:var(--color-primary)]/45' : ''}`}>
                    <button type="button" onClick={() => onSelect(item.id)} className="min-w-0 flex-1 text-left">
                      <div className="flex items-start gap-2">
                        <span className="min-w-0 flex-1 text-sm font-medium leading-snug text-[color:var(--color-foreground)]">{item.title}</span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${requirementStatusClasses(item.status)}`}>{requirementStatusLabel(item.status, t)}</span>
                      </div>
                      {item.excerpt && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{item.excerpt}</p>}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[color:var(--color-muted-foreground)]">
                        <span>{requirementScheduleLabel(item.scheduledAt, t)}</span>
                        {item.priority !== 'normal' && <span>· {requirementPriorityLabel(item.priority, t)}</span>}
                        {item.tags.map((tag) => (
                          <span key={tag} className="rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/70 px-1.5 py-0.5">
                            {tag}
                          </span>
                        ))}
                        {item.dispatchAgent && (
                          <span className="rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/70 px-1.5 py-0.5">
                            {item.dispatchAgent === REQUIREMENT_LOCAL_AGENT_ID ? t('requirement.dispatch.localAgent') : item.dispatchAgent}
                            {item.dispatchedAt ? ` · ${requirementScheduleLabel(item.dispatchedAt, t)}` : ''}
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1 pt-0.5">
                      <RowAction label={t('requirement.action.tonight')} icon={<Moon className="h-3.5 w-3.5" />} onClick={() => onScheduleTonight(item.id)} disabled={busyId === item.id} />
                      {item.status !== 'done' && item.status !== 'dropped' && <RowAction label={t('requirement.action.dispatch')} icon={<Send className="h-3.5 w-3.5" />} onClick={() => onDispatch(item.id)} disabled={busyId === item.id || item.status === 'dispatched' || item.status === 'verifying'} />}
                      {next && next !== 'dispatched' && <RowAction label={t(`requirement.action.next.${next}`)} icon={<Check className="h-3.5 w-3.5" />} onClick={() => onAdvance(item.id, next)} disabled={busyId === item.id} />}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
