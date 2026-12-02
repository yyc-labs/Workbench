import type { Element, ElementContent, Root, RootContent } from 'hast'

/** 尾部渐变覆盖的字符数：约一行，既有渐变感又不会影响正文可读性。 */
export const STREAM_TAIL_CHARS = 32
export const STREAM_TAIL_CLASS = 'agent-stream-tail-text'
/** 生成结束后尾部渐隐收回实色的时长（与 CSS transition 对齐，留一点余量再卸载 span）。 */
export const STREAM_TAIL_SETTLE_MS = 700

type ContentNode = RootContent | ElementContent

type TextSlot = {
  list: ContentNode[]
  index: number
}

function findLastTextSlot(nodes: ContentNode[]): TextSlot | null {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    if (node.type === 'text') {
      if (node.value.trim()) return { list: nodes, index }
      continue
    }
    if (node.type === 'element') {
      const slot = findLastTextSlot(node.children as ContentNode[])
      if (slot) return slot
    }
  }
  return null
}

/**
 * 流式尾部：把 Markdown 里最后一个文本节点切成「正文 + 尾巴」，
 * 尾巴包一层 span 交给 CSS 做渐变淡出与扫光；不额外占行，也不依赖容器背景色。
 */
export function rehypeStreamTail(): (tree: Root) => void {
  return (tree) => {
    const slot = findLastTextSlot(tree.children)
    if (!slot) return
    const node = slot.list[slot.index]
    if (node.type !== 'text') return
    const value = node.value
    const tailValue = value.slice(-STREAM_TAIL_CHARS)
    if (!tailValue.trim()) return
    const headValue = value.slice(0, value.length - tailValue.length)
    const tail: Element = {
      type: 'element',
      tagName: 'span',
      properties: { className: [STREAM_TAIL_CLASS] },
      children: [{ type: 'text', value: tailValue }],
    }
    const replacement: ContentNode[] = headValue ? [{ type: 'text', value: headValue }, tail] : [tail]
    slot.list.splice(slot.index, 1, ...replacement)
  }
}
