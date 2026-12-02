import type { RequirementDayBucket } from '../../../shared/requirement/requirement.rules'
import { requirementDayBucket } from '../../../shared/requirement/requirement.rules'
import type { RequirementPriority, RequirementStatus } from '../../../shared/types/requirement'
import type { InterpolationValues } from '../../i18n/messages'

type Translator = (key: string, values?: InterpolationValues) => string

export const REQUIREMENT_STATUS_KEYS: RequirementStatus[] = ['scheduled', 'dispatched', 'verifying', 'todo', 'done', 'dropped']
export const REQUIREMENT_PRIORITY_KEYS: RequirementPriority[] = ['high', 'normal', 'low']

export type RequirementStatusFilter = 'open' | 'all' | RequirementStatus

/** 状态色只借用已有 token，保证深浅两套主题都能读。 */
export function requirementStatusClasses(status: RequirementStatus): string {
  switch (status) {
    case 'dispatched':
      return 'bg-primary/10 text-primary'
    case 'verifying':
      return 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]'
    case 'done':
      return 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]'
    case 'scheduled':
      return 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]'
    case 'dropped':
      return 'bg-[color:var(--color-muted)] text-[color:var(--color-muted-foreground)]'
    default:
      return 'bg-[color:var(--color-muted)] text-[color:var(--color-muted-foreground)]'
  }
}

export function requirementStatusLabel(status: RequirementStatus, t: Translator): string {
  return t(`requirement.status.${status}`)
}

/** 折叠轨 / 列表行首的状态点，只借用语义色 token。 */
export function requirementStatusDotClass(status: RequirementStatus): string {
  switch (status) {
    case 'dispatched':
      return 'bg-[color:var(--color-primary)]'
    case 'verifying':
      return 'bg-[color:var(--color-warning)]'
    case 'done':
      return 'bg-[color:var(--color-success)]'
    case 'scheduled':
      return 'bg-[color:var(--color-foreground)]/40'
    default:
      return 'bg-[color:var(--color-muted-foreground)]/40'
  }
}

export function requirementPriorityLabel(priority: RequirementPriority, t: Translator): string {
  return t(`requirement.priority.${priority}`)
}

export function requirementDayBucketLabel(bucket: RequirementDayBucket, t: Translator): string {
  return t(`requirement.bucket.${bucket}`)
}

export function requirementDayBucketOrder(bucket: RequirementDayBucket): number {
  const order: RequirementDayBucket[] = ['overdue', 'today', 'week', 'later', 'unscheduled']
  return order.indexOf(bucket)
}

/** 逾期单独成组，其余按排期日历归组（与设置页手势演示条同用一套分桶逻辑）。 */
export function requirementBucketOf(scheduledAt: number | null, now: Date = new Date()): RequirementDayBucket {
  return requirementDayBucket(scheduledAt, now)
}

function formatDateKey(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 排期胶囊文案：今天/明天用相对说法，其余给日期；晚上排期额外标时段。 */
export function requirementScheduleLabel(scheduledAt: number | null, t: Translator, now: Date = new Date()): string {
  if (scheduledAt === null) return t('requirement.unscheduled')
  const date = new Date(scheduledAt)
  const todayKey = formatDateKey(now.getTime())
  const tomorrowKey = formatDateKey(now.getTime() + 86_400_000)
  const key = formatDateKey(scheduledAt)
  const suffix = date.getHours() >= 18 ? ` ${t('requirement.evening')}` : ''
  if (key === todayKey) return `${t('requirement.day.today')}${suffix}`
  if (key === tomorrowKey) return `${t('requirement.day.tomorrow')}${suffix}`
  return `${date.getMonth() + 1}/${date.getDate()}${suffix}`
}

export function requirementCounts(summaries: Array<{ status: RequirementStatus }>): Record<RequirementStatus, number> {
  const counts = { todo: 0, scheduled: 0, dispatched: 0, verifying: 0, done: 0, dropped: 0 } as Record<RequirementStatus, number>
  for (const item of summaries) counts[item.status] += 1
  return counts
}

export function isOpenRequirementStatus(status: RequirementStatus): boolean {
  return status !== 'done' && status !== 'dropped'
}

export const REQUIREMENT_FILTER_OPTIONS: RequirementStatusFilter[] = ['open', 'todo', 'scheduled', 'dispatched', 'verifying', 'done', 'dropped', 'all']
