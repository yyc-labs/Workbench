import { useEffect, useRef, useState } from 'react'

/** 逐字显示的节奏：约 25fps，足够顺滑又不会让 Markdown 每帧全量重解析。 */
const REVEAL_TICK_MS = 40
/** 积压多少内容时，让它在约这么长时间内追平：大块返回也能“流”起来而不至于卡住。 */
const REVEAL_CATCH_UP_MS = 240
/** 没有积压时的最低显示速度（字符/秒），避免小块增量逐字爬。 */
const REVEAL_MIN_CHARS_PER_SECOND = 140

/** 不把代理对或 CRLF 从中间截断。 */
function safeRevealEnd(text: string, end: number): number {
  if (end <= 0) return 0
  if (end >= text.length) return text.length
  const code = text.charCodeAt(end)
  if (code >= 0xdc00 && code <= 0xdfff) return Math.min(text.length, end + 1)
  if (text.charCodeAt(end - 1) === 13 && code === 10) return Math.min(text.length, end + 1)
  return end
}

/**
 * 流式展示缓冲：上游一次返回一大坨时，按“追赶速度”逐步显示，而不是瞬间整段跳出来。
 * active 结束（写完/工具参数阶段）立即补齐，保证最终内容完整。
 */
export function useStreamReveal(target: string, active: boolean): string {
  const [length, setLength] = useState(() => (active ? 0 : target.length))
  const targetRef = useRef(target)
  targetRef.current = target
  const lengthRef = useRef(length)
  lengthRef.current = length
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (!active) {
      lengthRef.current = target.length
      setLength(target.length)
      return
    }
    if (target.length <= lengthRef.current) return

    const step = () => {
      timerRef.current = null
      const current = targetRef.current
      const backlog = current.length - lengthRef.current
      if (backlog <= 0) return
      const perSecond = Math.max(REVEAL_MIN_CHARS_PER_SECOND, (backlog * 1000) / REVEAL_CATCH_UP_MS)
      const advance = Math.max(1, Math.ceil((perSecond * REVEAL_TICK_MS) / 1000))
      const next = safeRevealEnd(current, Math.min(current.length, lengthRef.current + advance))
      lengthRef.current = next
      setLength(next)
      if (next < current.length) timerRef.current = window.setTimeout(step, REVEAL_TICK_MS)
    }
    timerRef.current = window.setTimeout(step, REVEAL_TICK_MS)
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [target, active])

  if (!active) return target
  return target.slice(0, Math.min(length, target.length))
}
