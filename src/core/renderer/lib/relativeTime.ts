/** 相对时间格式化（"10分钟前"风格）。色板与主题无关，纯函数便于测试。 */
const formatters = new Map<string, Intl.RelativeTimeFormat>()

function formatter(locale: string): Intl.RelativeTimeFormat {
  let instance = formatters.get(locale)
  if (!instance) {
    instance = new Intl.RelativeTimeFormat(locale, { style: 'narrow' })
    formatters.set(locale, instance)
  }
  return instance
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY

/** 返回 "10分钟前 / 2天前" 之类的窄格式；不足 1 分钟返回空串，由调用方给"刚刚"文案。 */
export function formatRelativeTime(timestamp: number, locale: string, now = Date.now()): string {
  const diff = timestamp - now
  const abs = Math.abs(diff)
  if (abs < MINUTE) return ''
  if (abs < HOUR) return formatter(locale).format(Math.round(diff / MINUTE), 'minute')
  if (abs < DAY) return formatter(locale).format(Math.round(diff / HOUR), 'hour')
  if (abs < WEEK) return formatter(locale).format(Math.round(diff / DAY), 'day')
  return formatter(locale).format(Math.round(diff / WEEK), 'week')
}

export function isJustNow(timestamp: number, now = Date.now()): boolean {
  return Math.abs(timestamp - now) < MINUTE
}
