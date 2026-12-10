import { useEffect, useState } from 'react'

/** 收起动画（450ms 高度 + 40ms 延迟）走完之后才允许限高：动画中途改 max-height，收起会从被裁掉的高度开始。 */
const SETTLE_DELAY_MS = 520

/**
 * 「跑完才限高」的延迟版：只有「已经收起过一次、后来又展开回看」时才返回 true。
 *
 * 按「写完了就限高」的做法，内容落定的那一刻块会在原地砍掉几百像素（内容被裁、滚动条顶出来），
 * 一次就是一次肉眼可见的高度跳变——正好发生在流式刚结束、用户注意力还在内容上的时候。
 * 这里让结束那一刻保持原样，把减高度交给收起动画，限高只服务于之后的手动回看。
 */
export function useSettledClip({ open, settled }: { open: boolean; settled: boolean }): boolean {
  const [capped, setCapped] = useState(false)
  useEffect(() => {
    // 展开着就不限高：内容可能还要长，跑完那一刻也要留在原地。
    if (open) return
    const timer = setTimeout(() => setCapped(true), SETTLE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [open])
  useEffect(() => {
    // 没 settled 就重新展开（用户手动开、或新一段产出）：把限高撑开，别让它在过程中生效。
    if (open && !settled) setCapped(false)
  }, [open, settled])
  return capped && settled
}
