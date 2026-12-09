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
  return formatElapsedMs((endedAt ?? Date.now()) - startedAt)
}

export function formatElapsedMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/**
 * 手机上亲眼看到的一轮 run：`startedAt` 是主机时钟，`seenAt` 是本机收到事件的时钟。
 * 计时只用「seenAt 之后的本地流逝」累加，所以两台设备时钟有偏差也不会把耗时算成 0 或负数。
 */
export type RunAnchor = { runId: string; startedAt: number; seenAt: number }

/**
 * 运行中会话已经跑了多久（毫秒）。
 *
 * 优先用本机锚点（自己看见这一轮开始，计时最准）；看不到时退回主机下发的活跃 run 开始时间，
 * 再退回会话创建时间。三者都没有则返回 null，界面不显示计时。
 */
export function runElapsedMs(input: { now: number; anchor?: RunAnchor; runId?: string; activeRunStartedAt?: number | null; createdAt?: number }): number | null {
  const { now, anchor, runId, activeRunStartedAt, createdAt } = input
  if (anchor && (!runId || anchor.runId === runId)) {
    return Math.max(0, anchor.seenAt - anchor.startedAt) + Math.max(0, now - anchor.seenAt)
  }
  const startedAt = activeRunStartedAt || createdAt || 0
  return startedAt > 0 ? Math.max(0, now - startedAt) : null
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

/**
 * 花费展示：手机界面是中文，所以优先人民币（与桌面「界面是中文就看 ¥ 价」同一口径）；
 * 只配了美元价时退回美元，不做汇率换算。没有金额就返回空串，由调用方决定隐不隐藏。
 */
export function formatSpend(spend: { CNY?: number; USD?: number } | undefined | null): string {
  if (!spend) return ''
  if (typeof spend.CNY === 'number') return `¥${spendAmount(spend.CNY)}`
  if (typeof spend.USD === 'number') return `$${spendAmount(spend.USD)}`
  return ''
}

/** 单次调用常在分位以下，小数位与桌面保持一致（≥100 两位、≥1 三位、其余四位）。 */
function spendAmount(amount: number): string {
  const abs = Math.abs(amount)
  const digits = abs >= 100 ? 2 : abs >= 1 ? 3 : 4
  return amount.toFixed(digits)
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
