export type RecentProjectOpenedLabels = {
  today: string
  yesterday: string
  notOpened: string
  unknown: string
}

const DAY_MS = 86_400_000

/** 「今天 16:08 / 昨天 14:23 / 12/09 11:20」风格的最近打开时间。 */
export function formatRecentProjectOpened(timestamp: number | undefined, locale: string, labels: RecentProjectOpenedLabels, now = Date.now()): string {
  if (timestamp === undefined || timestamp === null) return labels.notOpened
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return labels.unknown
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date)
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  if (timestamp >= startOfToday.getTime()) return `${labels.today} ${time}`
  if (timestamp >= startOfToday.getTime() - DAY_MS) return `${labels.yesterday} ${time}`
  return new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date)
}
