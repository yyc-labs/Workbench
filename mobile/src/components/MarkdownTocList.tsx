import { useEffect, useRef } from 'react'
import type { MarkdownHeadingItem } from 'workbench-file-preview'
import { TOC_MAX_ITEMS, tocIndentLevel } from '../lib/markdownToc'

export type MarkdownTocListProps = {
  headings: MarkdownHeadingItem[]
  minDepth: number
  activeIndex: number
  complete: boolean
  /** 每次打开自增：打开时把当前章节滚到可见位置。 */
  openSeq: number
  onSelect: (heading: MarkdownHeadingItem) => void
}

/** 真正能滚的那一层：抽屉里是列表自己，底部弹窗里是 `.sheet-body`。 */
function findScroller(list: HTMLElement): HTMLElement {
  if (list.scrollHeight > list.clientHeight + 1) return list
  for (let node = list.parentElement; node; node = node.parentElement) {
    const overflowY = window.getComputedStyle(node).overflowY
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) return node
  }
  return list
}

/** 目录列表：侧边抽屉与底部弹窗共用同一份。 */
export function MarkdownTocList({ headings, minDepth, activeIndex, complete, openSeq, onSelect }: MarkdownTocListProps) {
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const list = listRef.current
    const active = list?.querySelector<HTMLElement>('.toc-item.is-active')
    if (!list || !active) return
    // 自己算偏移：scrollIntoView 会连带把外层的固定浮层一起顶偏。
    const scroller = findScroller(list)
    const offset = active.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    scroller.scrollTop += offset - scroller.clientHeight / 2 + active.offsetHeight / 2
  }, [openSeq])

  if (headings.length === 0) return <div className="tiny-note toc-note">暂无标题</div>

  const visible = headings.slice(0, TOC_MAX_ITEMS)
  return (
    <div className="toc-list" ref={listRef}>
      {visible.map((heading, index) => (
        <button key={`${heading.lineNumber}:${heading.slug}`} type="button" className={index === activeIndex ? 'toc-item is-active' : 'toc-item'} style={{ paddingInlineStart: 14 + tocIndentLevel(heading.depth, minDepth) * 14 }} onClick={() => onSelect(heading)}>
          <span className="toc-item-text">{heading.text}</span>
        </button>
      ))}
      {headings.length > TOC_MAX_ITEMS ? <div className="tiny-note toc-note">仅显示前 {TOC_MAX_ITEMS} 个标题</div> : null}
      {complete ? null : <div className="tiny-note toc-note">仅显示已加载部分</div>}
    </div>
  )
}
