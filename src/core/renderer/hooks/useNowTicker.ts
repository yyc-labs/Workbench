import { useEffect, useState } from 'react'

/**
 * 全应用共享的走表时钟。
 *
 * 长会话里几十张工具卡各自 `setInterval(100)` 会让隐藏/前台都空转几十个定时器；
 * 这里只保留一个 interval，按订阅者数量启停，所有卡片共用同一个 now。
 */
const TICK_MS = 250

type Listener = () => void
const listeners = new Set<Listener>()
let timer: ReturnType<typeof setInterval> | null = null
let currentNow = Date.now()

function ensureTicker(): void {
  if (timer !== null) return
  timer = setInterval(() => {
    currentNow = Date.now()
    for (const listener of listeners) listener()
  }, TICK_MS)
  // 定时器不该拖住应用退出。
  timer.unref?.()
}

function releaseTicker(): void {
  if (listeners.size > 0 || timer === null) return
  clearInterval(timer)
  timer = null
}

/**
 * `active` 为 true 时返回每 250ms 刷新的时间戳；为 false 时不订阅、不建立任何定时器。
 * 返回的时间戳只在 active 期间推进，未订阅时调用方应按需自取 `Date.now()`。
 */
export function useNowTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    const listener = () => setNow((previous) => (previous === currentNow ? previous : currentNow))
    listeners.add(listener)
    setNow(currentNow)
    ensureTicker()
    return () => {
      listeners.delete(listener)
      releaseTicker()
    }
  }, [active])

  return now
}
