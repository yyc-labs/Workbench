import { type ReactNode, useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

/** 与思考块、工具组一致的展开时长；收起会自动拉长到 1.5 倍。 */
export const COLLAPSE_DURATION_MS = 300

type CollapseProps = {
  /** true = 展开。变化时才播放过渡；首帧不会「从 0 弹出」。 */
  open: boolean
  children: ReactNode
  /** 收起动画跑完才卸载子树，避免内容「啪」一下消失。 */
  durationMs?: number
  className?: string
}

/**
 * 高度折叠容器。
 *
 * 内容高度未知（流式文字、任意 markdown、虚拟列表）也能过渡：用
 * `grid-template-rows: 0fr ↔ 1fr` 让浏览器自己算中间高度。
 * 展开时先以 0fr 挂载、下一帧再切 1fr，过渡才有起点；收起时先播完动画再卸载，
 * 这样「点开 / 收起」都是渐变，而不是内容忽然出现或消失。
 *
 * 收尾节奏有意做成两段：展开是「先长开、内容后淡入」，收起是「内容先淡出、再收高度」，
 * 所以收起读起来像被摘要吸收，而不是一块内容被硬拽走。
 */
export function Collapse({ open, children, durationMs = COLLAPSE_DURATION_MS, className }: CollapseProps) {
  const [mounted, setMounted] = useState(open)
  const [expanded, setExpanded] = useState(open)

  useEffect(() => {
    if (open) {
      setMounted(true)
      // 两帧之后再展开：第一帧以 0fr 挂载，过渡才有起点。
      let second = 0
      const first = window.requestAnimationFrame(() => {
        second = window.requestAnimationFrame(() => setExpanded(true))
      })
      return () => {
        window.cancelAnimationFrame(first)
        if (second) window.cancelAnimationFrame(second)
      }
    }
    setExpanded(false)
    const timer = window.setTimeout(() => setMounted(false), Math.round(durationMs * 1.5) + 60)
    return () => window.clearTimeout(timer)
  }, [open, durationMs])

  if (!mounted) return null
  return (
    <div
      className={cn('grid', expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0', className)}
      style={{
        transitionProperty: 'grid-template-rows, opacity',
        transitionTimingFunction: 'ease-out',
        transitionDuration: expanded ? `${durationMs}ms, 260ms` : `${Math.round(durationMs * 1.5)}ms, 160ms`,
        transitionDelay: expanded ? '0ms, 120ms' : '40ms, 0ms',
      }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}
