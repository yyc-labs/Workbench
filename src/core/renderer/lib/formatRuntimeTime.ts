/** 运行时时间展示（会话 / 连接活动时间）：短月日 + 时分，跟随界面语言。 */
export function formatRuntimeTime(at: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(at))
  } catch {
    return new Date(at).toLocaleString()
  }
}
