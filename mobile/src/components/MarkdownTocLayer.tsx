import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { findMarkdownPreviewSourceElement, getMarkdownPreviewSourceLineAtScrollTop, MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS, type MarkdownHeadingItem, scrollMarkdownPreviewToSourceLine } from 'workbench-file-preview'
import { pushBackOverlay } from '../lib/backOverlays'
import { findActiveHeadingIndex, isVerticalTocGesture, resolveTocSide, resolveTocVelocity, shouldClaimTocGesture, shouldSettleClosed, shouldSettleOpen, TOC_VELOCITY_WINDOW_MS, type TocDragSample, type TocSide, tocDragProgress, tocDrawerWidth } from '../lib/markdownToc'
import type { MarkdownToc } from '../lib/useMarkdownToc'
import { CloseIcon } from './icons'
import { MarkdownTocList } from './MarkdownTocList'
import { Sheet } from './Sheet'

/** 吸附动画时长：要略长于 CSS 过渡，动画走完才把抽屉收掉。 */
const TOC_SETTLE_MS = 240

/** 跳到某节后，正文里那一节亮多久。 */
const TOC_REVEAL_MS = 1800

/** 松手后拦截层再留多久：系统的返回回调有时在手指离开之后才到。 */
const EDGE_BACK_GUARD_MS = 500

const SIDES: TocSide[] = ['left', 'right']

type TocGesture = {
  mode: 'open' | 'close'
  side: TocSide
  startX: number
  startY: number
  claimed: boolean
  progress: number
  samples: TocDragSample[]
}

/** 起点在可交互元素或横向滚动容器里：不抢，交给点击和表格/代码块的横向滚动。 */
function isBlockedTocTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true
  if (target.closest('a, button, input, textarea, select')) return true
  for (let node: Element | null = target; node; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 1) return true
  }
  return false
}

function flashHeading(body: HTMLElement, lineNumber: number): void {
  const target = findMarkdownPreviewSourceElement(body, lineNumber)?.element
  if (!target) return
  body.querySelectorAll(`.${MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS}`).forEach((element) => element.classList.remove(MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS))
  target.classList.add(MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS)
  window.setTimeout(() => target.classList.remove(MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS), TOC_REVEAL_MS)
}

/**
 * Markdown 目录浮层：左右各一张侧边抽屉 + 头部按钮打开的底部弹窗。
 *
 * 两侧抽屉是两份独立 DOM：各自的进度变量、各自的吸附过渡，
 * 左边正在收、右边同时被拉出来也不会互相抢状态。
 * 手势期间只写 CSS 变量，不触发 React 渲染；状态只在松手吸附时变更一次。
 */
export function MarkdownTocLayer({ toc }: { toc: MarkdownToc }) {
  const { context, headings, minDepth, complete, drawerSide, sheetOpen, edgeSwipeEnabled, openDrawer, closeDrawer, closeSheet, reportSystemClaimedGesture } = toc
  const layerRef = useRef<HTMLDivElement | null>(null)
  const drawerRefs = useRef<Record<TocSide, HTMLElement | null>>({ left: null, right: null })
  const settleTimersRef = useRef<Record<TocSide, number | null>>({ left: null, right: null })
  const drawerSideRef = useRef(drawerSide)
  /** 边缘起手期间压在返回栈顶的拦截层：系统把这次滑动当成返回时，别把预览关掉。 */
  const guardRef = useRef<(() => void) | null>(null)
  const guardTimerRef = useRef<number | null>(null)
  const claimedRef = useRef(false)
  const [openSeq, setOpenSeq] = useState(0)

  const releaseGuard = useCallback(() => {
    guardRef.current?.()
    guardRef.current = null
    if (guardTimerRef.current !== null) {
      window.clearTimeout(guardTimerRef.current)
      guardTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    drawerSideRef.current = drawerSide
  }, [drawerSide])

  useEffect(() => {
    if (drawerSide !== null || sheetOpen) setOpenSeq((value) => value + 1)
  }, [drawerSide, sheetOpen])

  useEffect(
    () => () => {
      for (const side of SIDES) {
        const timer = settleTimersRef.current[side]
        if (timer !== null) window.clearTimeout(timer)
      }
    },
    [],
  )

  // 预览关掉时别把拦截层留在返回栈里，否则下一次返回会被它吞掉。
  useEffect(() => releaseGuard, [releaseGuard])

  // 正文被浮层挡住时滚不动，所以只在打开那一刻定位当前章节。
  const activeIndex = useMemo(() => {
    if (drawerSide === null && !sheetOpen) return -1
    const body = context?.scrollRef.current
    if (!body) return -1
    const line = getMarkdownPreviewSourceLineAtScrollTop(body)
    return line === null ? -1 : findActiveHeadingIndex(headings, line)
  }, [context, drawerSide, headings, openSeq, sheetOpen])

  const animateTo = useCallback((side: TocSide, open: boolean) => {
    const layer = layerRef.current
    if (!layer) return
    const drawer = drawerRefs.current[side]
    drawer?.classList.add('is-settling')
    // 先让过渡从当前跟手位置接上，再改目标值。
    void layer.offsetHeight
    layer.style.setProperty(`--toc-p-${side}`, open ? '1' : '0')
    const timers = settleTimersRef.current
    if (timers[side] !== null) {
      window.clearTimeout(timers[side])
      timers[side] = null
    }
    if (open) {
      layer.dataset.tocActive = 'true'
      return
    }
    timers[side] = window.setTimeout(() => {
      drawer?.classList.remove('is-settling')
      timers[side] = null
      // 另一侧还开着就继续拦触摸；两边都收完了整层放行。
      if (drawerSideRef.current === null) layer.dataset.tocActive = 'false'
    }, TOC_SETTLE_MS)
  }, [])

  useEffect(() => {
    animateTo('left', drawerSide === 'left')
    animateTo('right', drawerSide === 'right')
  }, [animateTo, drawerSide])

  useEffect(() => {
    if (drawerSide === null) return
    return pushBackOverlay(closeDrawer)
  }, [closeDrawer, drawerSide])

  const jumpTo = useCallback(
    (heading: MarkdownHeadingItem) => {
      const body = context?.scrollRef.current
      closeDrawer()
      closeSheet()
      if (!body) return
      // 源码态没有渲染出来的标题可跳：先切回预览，等它挂载完再定位。
      if (context?.markdownMode === 'source') context.setMarkdownMode('preview')
      const scroll = () => {
        scrollMarkdownPreviewToSourceLine(body, heading.lineNumber)
      }
      const settle = () => {
        scroll()
        // 懒渲染的表格/图块挂载后会改变高度：补两帧再对一次位置。
        window.requestAnimationFrame(() => {
          scroll()
          window.requestAnimationFrame(() => {
            scroll()
            flashHeading(body, heading.lineNumber)
          })
        })
      }
      if (context?.markdownMode === 'source') window.requestAnimationFrame(settle)
      else settle()
    },
    [closeDrawer, closeSheet, context],
  )

  useEffect(() => {
    const layer = layerRef.current
    const host = layer?.closest<HTMLElement>('.file-preview-sheet')
    if (!layer || !host || !edgeSwipeEnabled) return

    let gesture: TocGesture | null = null

    const paint = (side: TocSide, progress: number) => layer.style.setProperty(`--toc-p-${side}`, progress.toFixed(3))

    /** 起手就压一层返回拦截：这次滑动若被系统当成返回，预览不会被关掉。 */
    const armGuard = () => {
      releaseGuard()
      claimedRef.current = false
      guardRef.current = pushBackOverlay(() => {
        // 还没接管就被返回抢走：这次滑动属于系统，之后不再抢边缘手势。
        if (!claimedRef.current) reportSystemClaimedGesture()
      })
    }

    const scheduleGuardRelease = () => {
      if (guardTimerRef.current !== null) window.clearTimeout(guardTimerRef.current)
      guardTimerRef.current = window.setTimeout(() => {
        guardRef.current?.()
        guardRef.current = null
        guardTimerRef.current = null
      }, EDGE_BACK_GUARD_MS)
    }

    const settle = (current: TocGesture, velocity: number) => {
      const keep = current.mode === 'open' ? shouldSettleOpen(current.progress, velocity) : !shouldSettleClosed(current.progress, velocity)
      animateTo(current.side, keep)
      if (keep) {
        if (drawerSideRef.current !== current.side) openDrawer(current.side)
      } else if (drawerSideRef.current !== null) {
        closeDrawer()
      }
    }

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return
      const touch = event.touches[0]
      const openSide = drawerSideRef.current
      // 手指落在已展开的那张卡里：往外拖是收起。
      if (openSide !== null && event.target instanceof Node && drawerRefs.current[openSide]?.contains(event.target)) {
        gesture = { mode: 'close', side: openSide, startX: touch.clientX, startY: touch.clientY, claimed: false, progress: 1, samples: [] }
        return
      }
      const side = resolveTocSide(touch.clientX, window.innerWidth)
      if (!side || isBlockedTocTarget(event.target)) return
      armGuard()
      gesture = { mode: 'open', side, startX: touch.clientX, startY: touch.clientY, claimed: false, progress: 0, samples: [] }
    }

    const onMove = (event: TouchEvent) => {
      const current = gesture
      if (!current) return
      // 多指：这次手势作废，交给双指调字号；已经接管过的按当前位置收手，别停在半路。
      if (event.touches.length !== 1) {
        gesture = null
        if (current.claimed) settle(current, 0)
        return
      }
      const touch = event.touches[0]
      const dx = touch.clientX - current.startX
      const dy = touch.clientY - current.startY
      const inward = current.side === 'left' ? dx : -dx
      const travel = current.mode === 'open' ? inward : -inward
      if (!current.claimed) {
        if (isVerticalTocGesture(travel, dy)) {
          gesture = null
          return
        }
        if (!shouldClaimTocGesture(travel, dy)) return
        current.claimed = true
        claimedRef.current = true
        layer.dataset.tocActive = 'true'
      }
      if (event.cancelable) event.preventDefault()
      current.samples.push({ time: event.timeStamp, inward: travel })
      while (current.samples.length > 2 && event.timeStamp - current.samples[0].time > TOC_VELOCITY_WINDOW_MS) current.samples.shift()
      const dragged = tocDragProgress(travel, tocDrawerWidth(window.innerWidth))
      current.progress = current.mode === 'open' ? dragged : 1 - dragged
      paint(current.side, current.progress)
    }

    const onEnd = (event: TouchEvent) => {
      const current = gesture
      gesture = null
      scheduleGuardRelease()
      if (!current) return
      if (!current.claimed) {
        // 起点在边缘区、还没接管就被系统取消：返回手势被抢走了，之后只留按钮入口。
        if (current.mode === 'open' && event.type === 'touchcancel') reportSystemClaimedGesture()
        return
      }
      if (event.type === 'touchcancel') {
        animateTo(current.side, false)
        if (drawerSideRef.current !== null) closeDrawer()
        return
      }
      settle(current, resolveTocVelocity(current.samples))
    }

    host.addEventListener('touchstart', onStart, { passive: true })
    // 必须非 passive：接管后要 preventDefault，否则抽屉和正文滚动会打架。
    host.addEventListener('touchmove', onMove, { passive: false })
    host.addEventListener('touchend', onEnd)
    host.addEventListener('touchcancel', onEnd)
    return () => {
      host.removeEventListener('touchstart', onStart)
      host.removeEventListener('touchmove', onMove)
      host.removeEventListener('touchend', onEnd)
      host.removeEventListener('touchcancel', onEnd)
    }
  }, [animateTo, closeDrawer, edgeSwipeEnabled, openDrawer, releaseGuard, reportSystemClaimedGesture])

  if (!context) return null

  return (
    <>
      {edgeSwipeEnabled ? (
        <div className="toc-layer" ref={layerRef} data-toc-active="false" aria-hidden={drawerSide === null}>
          <div className="toc-backdrop" onClick={closeDrawer} />
          {SIDES.map((side) => (
            <aside
              key={side}
              className={`toc-drawer toc-drawer--${side}`}
              aria-label="目录"
              ref={(node) => {
                drawerRefs.current[side] = node
              }}
            >
              <div className="toc-head">
                <h3>目录</h3>
                <button type="button" className="fpv-icon-btn" aria-label="关闭目录" onClick={closeDrawer}>
                  <CloseIcon size={17} />
                </button>
              </div>
              <MarkdownTocList headings={headings} minDepth={minDepth} activeIndex={activeIndex} complete={complete} openSeq={openSeq} onSelect={jumpTo} />
            </aside>
          ))}
        </div>
      ) : null}
      <Sheet open={sheetOpen} title="目录" onClose={closeSheet}>
        <MarkdownTocList headings={headings} minDepth={minDepth} activeIndex={activeIndex} complete={complete} openSeq={openSeq} onSelect={jumpTo} />
      </Sheet>
    </>
  )
}
