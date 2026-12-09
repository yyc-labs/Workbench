export function formatTime(ts: number): string {
  if (!ts) return ''
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts))
}

export function formatDateTime(ts: number): string {
  if (!ts) return ''
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts))
}

export function formatRelative(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const minute = 60_000
  const hour = 60 * minute
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < 24 * hour) return `${Math.floor(diff / hour)} 小时前`
  const date = new Date(ts)
  const today = new Date()
  const sameYear = date.getFullYear() === today.getFullYear()
  return sameYear ? `${date.getMonth() + 1}月${date.getDate()}日` : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

export function formatElapsed(startedAt: number, endedAt: number | null): string {
  const totalSeconds = Math.max(0, Math.floor(((endedAt ?? Date.now()) - startedAt) / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value >= 100 || unitIndex === 0 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`
}

export function truncate(value: string, max = 80): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'waiting-approval':
      return '待审批'
    case 'retrying':
      return '重连中'
    case 'queued':
      return '排队中'
    case 'success':
      return '已完成'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
    case 'stalled':
      return '已停滞'
    case 'interrupted':
      return '已中断'
    default:
      return status || '未知'
  }
}

export function isActiveStatus(status: string | undefined | null): boolean {
  return status === 'running' || status === 'waiting-approval' || status === 'retrying' || status === 'queued'
}
