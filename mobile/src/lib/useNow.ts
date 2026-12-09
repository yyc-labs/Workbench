import { useEffect, useState } from 'react'

/**
 * 每秒走一次的「当前时间」。
 *
 * 计时类展示（运行中会话的耗时）不能只在渲染时取一次 Date.now()：没有新事件进来时
 * 组件不会重新渲染，数字就永远停在挂载那一刻。`active` 为 false 时不挂定时器，
 * 页面上没有运行中会话就没有必要每秒唤醒一次。
 */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(timer)
  }, [active, intervalMs])
  return now
}
