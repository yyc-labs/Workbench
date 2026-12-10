import { type MutableRefObject, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { isAtScrollTop, isPullTriggered, PULL_SLOP, PULL_THRESHOLD, pullProgress, resolvePullDistance } from '../lib/pullToRefresh'
import { CheckIcon, RefreshIcon } from './icons'

type PullPhase = 'idle' | 'pull' | 'ready' | 'syncing' | 'done'

const PHASE_LABEL: Record<Exclude<PullPhase, 'idle'>, string> = {
  pull: '下拉同步',
  ready: '松手同步',
  syncing: '正在同步…',
  done: '已同步',
}

/** 「已同步」停留多久再收回。够看清结论，又不至于挡着内容。 */
const DONE_HOLD_MS = 520

export type PullToRefreshProps = {
  /** 滚动容器自身的类名（`screen-body` / `chat-scroll`），布局仍由原样式决定。 */
  className: string
  /**
   * 松手触发同步。返回 false 表示「并没有真同步」（例如还没连上电脑），
   * 这时不显示「已同步」——不骗比好看重要。
   */
  onRefresh: () => Promise<boolean | void> | boolean | void
  disabled?: boolean
  /** 外部还要用这个滚动容器时传进来（对话页要判断是否贴底、要滚到最新一条）。 */
  scrollRef?: MutableRefObject<HTMLDivElement | null>
  children?: ReactNode
}

/**
 * 下拉同步容器：把页面自己的滚动容器换成它，其余结构不用动。
 *
 * 实现要点：
 * - 位移只写两个 CSS 变量（`--ptr-pull` / `--ptr-progress`），手指每动一下都只改 DOM，
 *   手势期间零 React 渲染——对话页正文很长时也不会一顿一顿。
 * - 只有滚到顶、且是竖向手势时才接管；横向列表（分类筛选、最近项目）的滑动不受影响。
 * - `--ptr-base-pad` 在第一次下拉时从计算样式里读，各页面自己的 `padding-top` 不会被冲掉。
 * - 触发后停在阈值高度等结果，同步完把「已同步」亮一下再收回，不再让用户猜到底同步没同步。
 */
export function PullToRefresh({ className, onRefresh, disabled = false, scrollRef: outerRef, children }: PullToRefreshProps) {
  const elementRef = useRef<HTMLDivElement | null>(null)
  const [phase, setPhase] = useState<PullPhase>('idle')
  const phaseRef = useRef<PullPhase>('idle')
  const distanceRef = useRef(0)
  const draggingRef = useRef(false)
  const gestureRef = useRef<{ x: number; y: number } | null>(null)
  const basePadRef = useRef<number | null>(null)
  const doneTimerRef = useRef<number | null>(null)
  const onRefreshRef = useRef(onRefresh)

  useEffect(() => {
    onRefreshRef.current = onRefresh
  }, [onRefresh])

  useEffect(
    () => () => {
      if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current)
    },
    [],
  )

  const setPhaseBoth = useCallback((next: PullPhase) => {
    if (phaseRef.current === next) return
    phaseRef.current = next
    setPhase(next)
  }, [])

  const paint = useCallback((distance: number) => {
    const element = elementRef.current
    if (!element) return
    distanceRef.current = distance
    element.style.setProperty('--ptr-pull', `${distance}px`)
    element.style.setProperty('--ptr-progress', pullProgress(distance).toFixed(3))
  }, [])

  /** 收回指示条：`data-ptr` 交给 React 收掉，过渡动画由 `.ptr-scroll` 上的 transition 完成。 */
  const collapse = useCallback(() => {
    draggingRef.current = false
    paint(0)
    setPhaseBoth('idle')
  }, [paint, setPhaseBoth])

  const runRefresh = useCallback(async () => {
    draggingRef.current = false
    // 先停在阈值高度等结果，同步期间指示条不闪、不跳。
    paint(PULL_THRESHOLD)
    setPhaseBoth('syncing')
    let synced: boolean | void
    try {
      synced = await onRefreshRef.current()
    } catch {
      synced = false
    }
    if (synced === false) {
      collapse()
      return
    }
    setPhaseBoth('done')
    doneTimerRef.current = window.setTimeout(() => {
      doneTimerRef.current = null
      collapse()
    }, DONE_HOLD_MS)
  }, [collapse, paint, setPhaseBoth])

  useEffect(() => {
    const element = elementRef.current
    if (!element || disabled) return

    const handleStart = (event: TouchEvent) => {
      if (phaseRef.current !== 'idle' || event.touches.length !== 1) return
      // 只有滚到顶才能下拉：页面中间往下拖仍然是普通滚动。
      if (!isAtScrollTop(element.scrollTop)) return
      const touch = event.touches[0]
      // 基准内边距只量一次：收回动画还没走完时再拉，量到的会是被下压中的值，页面会跳一下。
      if (basePadRef.current === null) {
        const basePad = Number.parseFloat(window.getComputedStyle(element).paddingTop)
        basePadRef.current = Number.isFinite(basePad) ? basePad : 0
      }
      gestureRef.current = { x: touch.clientX, y: touch.clientY }
    }

    const handleMove = (event: TouchEvent) => {
      const gesture = gestureRef.current
      if (!gesture) return
      const touch = event.touches[0]
      if (!touch) return
      const dy = touch.clientY - gesture.y
      const dx = touch.clientX - gesture.x
      if (Math.abs(dy) < PULL_SLOP) return
      // 往上滑、或者更偏横向：这不是下拉，交还给滚动和里面的横向列表。
      if (dy < 0 || Math.abs(dy) <= Math.abs(dx)) {
        if (!draggingRef.current) gestureRef.current = null
        return
      }
      if (!draggingRef.current) {
        // 第一次真正下拉：记下基准内边距，之后只做加法，各页面自己的 padding 不会被冲掉。
        element.style.setProperty('--ptr-base-pad', `${basePadRef.current ?? 0}px`)
        draggingRef.current = true
        setPhaseBoth('pull')
      }
      // 接管这一下手势：不拦住原生滚动的话，下压动效会和滚动互相打架。
      if (event.cancelable) event.preventDefault()
      const distance = resolvePullDistance(dy)
      paint(distance)
      setPhaseBoth(isPullTriggered(distance) ? 'ready' : 'pull')
    }

    const handleEnd = () => {
      const gesture = gestureRef.current
      gestureRef.current = null
      if (!gesture) return
      if (!draggingRef.current) return
      if (isPullTriggered(distanceRef.current)) void runRefresh()
      else collapse()
    }

    element.addEventListener('touchstart', handleStart, { passive: true })
    // 必须非 passive：下拉时要 preventDefault。
    element.addEventListener('touchmove', handleMove, { passive: false })
    element.addEventListener('touchend', handleEnd)
    element.addEventListener('touchcancel', handleEnd)
    return () => {
      element.removeEventListener('touchstart', handleStart)
      element.removeEventListener('touchmove', handleMove)
      element.removeEventListener('touchend', handleEnd)
      element.removeEventListener('touchcancel', handleEnd)
    }
  }, [collapse, disabled, paint, runRefresh, setPhaseBoth])

  const assignRef = useCallback(
    (node: HTMLDivElement | null) => {
      elementRef.current = node
      if (outerRef) outerRef.current = node
    },
    [outerRef],
  )

  const active = phase !== 'idle'

  return (
    <div className={`ptr-scroll ${className}`} ref={assignRef} data-ptr={active ? phase : undefined}>
      <div className="ptr-indicator" role="status" aria-live="polite" aria-hidden={!active}>
        {/* 图标外再包一层：旋转交给这层，svg 自己的基础描边样式（`.i`）不会被 className 顶掉。 */}
        <span className={phase === 'done' ? 'ptr-icon ptr-icon-done' : 'ptr-icon'}>{phase === 'done' ? <CheckIcon size={13} /> : <RefreshIcon size={13} />}</span>
        {phase === 'syncing' ? <span className="spin spin-sm" /> : null}
        <span className="ptr-label">{active ? PHASE_LABEL[phase] : ''}</span>
      </div>
      {children}
    </div>
  )
}
