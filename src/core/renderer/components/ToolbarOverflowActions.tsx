import { Ellipsis } from 'lucide-react'
import { Children, Fragment, isValidElement, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { resolveDropdownZIndex } from './ui/dropdown'
import { Tooltip } from './ui/tooltip'

const ACTION_GAP = 6
const MORE_BUTTON_FALLBACK_WIDTH = 26
const CARD_WIDTH = 240
const CARD_MARGIN = 8

/**
 * Viewers and editors pass their toolbar actions inside fragments; `Children.toArray`
 * keeps a fragment as one opaque child, which would make overflow all-or-nothing.
 * Flatten fragments so each action is measured and moved into the "more" card
 * independently.
 */
function flattenActionItems(node: ReactNode): ReactNode[] {
  const flattened: ReactNode[] = []
  const visit = (child: ReactNode) => {
    if (Array.isArray(child)) {
      for (const entry of child) visit(entry)
      return
    }
    if (isValidElement(child) && child.type === Fragment) {
      visit((child.props as { children?: ReactNode }).children)
      return
    }
    flattened.push(child)
  }
  visit(node)
  return Children.toArray(flattened)
}

type ToolbarOverflowActionsProps = {
  /** The toolbar element hosting these actions; used to measure how much room is left. */
  toolbarRef: RefObject<HTMLElement | null>
  actions: ReactNode
  /**
   * Exact width reserved for the toolbar's leading content plus its trailing gap.
   * Omit to measure the preceding siblings (they must not shrink, or the
   * measurement would feed back into the layout).
   */
  reserveStartWidth?: number
  /** Rendered after the overflow trigger, e.g. a fullscreen toggle. */
  trailing?: ReactNode
  className?: string
}

/**
 * Keeps toolbar actions on one row: everything that fits stays inline and the
 * rest moves into a "more actions" popover. Re-measures on toolbar resize so
 * dragging the editor width re-flows the row.
 */
export function ToolbarOverflowActions({ toolbarRef, actions, reserveStartWidth, trailing, className }: ToolbarOverflowActionsProps) {
  const { t } = useI18n()
  const clusterRef = useRef<HTMLDivElement>(null)
  const visibleItemsRef = useRef<HTMLDivElement>(null)
  const hiddenItemsRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const trailingRef = useRef<HTMLSpanElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const [fitCount, setFitCount] = useState(0)
  const [cardOpen, setCardOpen] = useState(false)
  const [cardLayout, setCardLayout] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null)
  const [, bumpLayout] = useState(0)

  const items = flattenActionItems(actions)
  const visibleCount = Math.min(fitCount, items.length)
  const hasMore = visibleCount < items.length
  const cardVisible = cardOpen && hasMore

  useEffect(() => {
    if (!hasMore) setCardOpen(false)
  }, [hasMore])

  // 一行放得下多少按钮就放多少，剩下的收进「更多」悬浮卡片。
  useLayoutEffect(() => {
    if (cardVisible) return
    const toolbar = toolbarRef.current
    if (!toolbar) return
    const widths: number[] = []
    for (let index = 0; index < items.length; index += 1) {
      const inVisibleRow = index < visibleCount
      const container = inVisibleRow ? visibleItemsRef.current : hiddenItemsRef.current
      const element = container?.children[inVisibleRow ? index : index - visibleCount] as HTMLElement | undefined
      const width = element?.getBoundingClientRect().width ?? 0
      if (width <= 0) return
      widths.push(width)
    }
    const style = window.getComputedStyle(toolbar)
    const innerWidth = toolbar.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
    const startWidth = reserveStartWidth ?? measureLeadingWidth(clusterRef.current, Number.parseFloat(style.columnGap) || 0)
    const moreWidth = moreButtonRef.current?.getBoundingClientRect().width || MORE_BUTTON_FALLBACK_WIDTH
    const trailingWidth = trailingRef.current?.getBoundingClientRect().width ?? 0
    const budget = innerWidth - startWidth
    const clusterWidth = (count: number, withMore: boolean) => {
      let total = 0
      for (let index = 0; index < count; index += 1) total += widths[index] + ACTION_GAP
      if (withMore) total += moreWidth + ACTION_GAP
      if (trailingWidth > 0) total += trailingWidth + ACTION_GAP
      return total
    }
    let next = items.length
    if (clusterWidth(items.length, false) > budget) {
      next = 0
      for (let count = items.length - 1; count >= 0; count -= 1) {
        if (clusterWidth(count, true) <= budget) {
          next = count
          break
        }
      }
    }
    if (next !== fitCount) setFitCount(next)
  })

  // 拖动改宽时宽度变化不会触发重渲染，用 ResizeObserver 推一次重新测量。
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return
    let lastWidth = toolbar.clientWidth
    const observer = new ResizeObserver(() => {
      if (toolbar.clientWidth === lastWidth) return
      lastWidth = toolbar.clientWidth
      bumpLayout((value) => value + 1)
    })
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [toolbarRef])

  useLayoutEffect(() => {
    if (!cardVisible) {
      setCardLayout(null)
      return
    }
    const trigger = moreButtonRef.current
    if (!trigger) return
    const update = () => {
      const rect = trigger.getBoundingClientRect()
      const width = Math.min(CARD_WIDTH, window.innerWidth - CARD_MARGIN * 2)
      const left = Math.min(Math.max(CARD_MARGIN, rect.right - width), window.innerWidth - width - CARD_MARGIN)
      const top = rect.bottom + 6
      const maxHeight = Math.max(120, window.innerHeight - top - CARD_MARGIN)
      setCardLayout((previous) => (previous && previous.top === top && previous.left === left && previous.width === width && previous.maxHeight === maxHeight ? previous : { top, left, width, maxHeight }))
    }
    update()
    const frame = window.requestAnimationFrame(update)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [cardVisible])

  useEffect(() => {
    if (!cardVisible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setCardOpen(false)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [cardVisible])

  // 点卡片外部（含头部其它操作）即收起；卡片里嵌套的浮层（下拉、URL 弹层等）不算外部。
  useEffect(() => {
    if (!cardVisible) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (cardRef.current?.contains(target) || moreButtonRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('[data-floating-layer]')) return
      setCardOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [cardVisible])

  return (
    <>
      <div ref={clusterRef} className={className}>
        <div ref={visibleItemsRef} className="flex items-center gap-1.5">
          {items.slice(0, visibleCount).map((item, index) => (
            <span key={index} className="flex shrink-0 items-center">
              {item}
            </span>
          ))}
        </div>
        {hasMore ? (
          <Tooltip content={t('codeWorkspace.previewMoreActions')} interactive={false}>
            <button ref={moreButtonRef} type="button" aria-expanded={cardVisible} aria-label={t('codeWorkspace.previewMoreActions')} className={`code-file-viewer-fullscreen-btn ${cardVisible ? 'is-active' : ''}`} onClick={() => setCardOpen((open) => !open)}>
              <Ellipsis className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        ) : null}
        {trailing ? (
          <span ref={trailingRef} className="flex shrink-0 items-center">
            {trailing}
          </span>
        ) : null}
      </div>
      {hasMore && !cardVisible ? (
        <div ref={hiddenItemsRef} className="code-file-viewer-actions-measure" aria-hidden="true">
          {items.slice(visibleCount).map((item, index) => (
            <span key={index} className="flex shrink-0 items-center">
              {item}
            </span>
          ))}
        </div>
      ) : null}
      {cardVisible
        ? createPortal(
            <div ref={cardRef} className="code-file-viewer-actions-card" style={{ top: cardLayout?.top ?? 0, left: cardLayout?.left ?? 0, width: cardLayout?.width ?? CARD_WIDTH, maxHeight: cardLayout?.maxHeight ?? 320, visibility: cardLayout ? 'visible' : 'hidden', zIndex: resolveDropdownZIndex() }}>
              {items.slice(visibleCount).map((item, index) => (
                <span key={index} className="flex shrink-0 items-center">
                  {item}
                </span>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

/** Width taken by the toolbar's non-action content (title/label) before the action cluster. */
function measureLeadingWidth(cluster: HTMLElement | null, gap: number): number {
  if (!cluster) return 0
  let width = 0
  let count = 0
  for (let sibling = cluster.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
    width += sibling.getBoundingClientRect().width
    count += 1
  }
  return count > 0 ? width + gap * count : 0
}
