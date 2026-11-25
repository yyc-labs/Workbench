import remarkGfm from 'remark-gfm'
import { remarkBoxDrawingTables } from './code.markdownBoxTables'

type MarkdownAstNode = {
  type: string
  value?: string
  url?: string
  alt?: string
  title?: string | null
  children?: MarkdownAstNode[]
}

type MarkdownParentNode = MarkdownAstNode & { children: MarkdownAstNode[] }

const HTML_COMMENT_PATTERN = /<!--[\s\S]*?(?:-->|$)/g
const SVG_ELEMENT_PATTERN = /<svg\b[\s\S]*?<\/svg\s*>/gi
const SVG_OPEN_PATTERN = /<svg\b/i
const SVG_CLOSE_PATTERN = /<\/svg\s*>/i

function createSvgImageNode(markup: string): MarkdownAstNode {
  return {
    type: 'image',
    url: `data:image/svg+xml,${encodeURIComponent(markup)}`,
    alt: '',
    title: null,
  }
}

function createTextSegment(value: string, isFlowParent: boolean): MarkdownAstNode {
  const text: MarkdownAstNode = { type: 'text', value }
  return isFlowParent ? { type: 'paragraph', children: [text] } : text
}

function buildSvgReplacement(value: string, isFlowParent: boolean): MarkdownAstNode[] | null {
  const markup = value.replace(HTML_COMMENT_PATTERN, '')
  const matches = [...markup.matchAll(SVG_ELEMENT_PATTERN)]
  if (!matches.length) return null
  const replacement: MarkdownAstNode[] = []
  let cursor = 0
  for (const match of matches) {
    const before = markup.slice(cursor, match.index)
    if (before.trim()) replacement.push(createTextSegment(before, isFlowParent))
    replacement.push(createSvgImageNode(match[0]))
    cursor = (match.index ?? 0) + match[0].length
  }
  const tail = markup.slice(cursor)
  if (tail.trim()) replacement.push(createTextSegment(tail, isFlowParent))
  return replacement
}

function isMergeableNode(node: MarkdownAstNode): boolean {
  return node.type === 'html' || node.type === 'text'
}

function expandInlineSvg(parent: MarkdownParentNode): void {
  const isFlowParent = parent.type === 'root' || parent.type === 'section'
  for (let index = 0; index < parent.children.length; index += 1) {
    const child = parent.children[index]
    if (child.children) expandInlineSvg(child as MarkdownParentNode)
    if (child.type !== 'html' || typeof child.value !== 'string' || !SVG_OPEN_PATTERN.test(child.value)) continue
    // remark 会把内联 <svg> 拆成连续 html/text 叶子节点，先向后合并再整体匹配
    let end = index
    let combined = ''
    while (end < parent.children.length && isMergeableNode(parent.children[end])) {
      combined += parent.children[end].value ?? ''
      end += 1
    }
    if (!SVG_CLOSE_PATTERN.test(combined)) continue
    const replacement = buildSvgReplacement(combined, isFlowParent)
    if (!replacement) continue
    parent.children.splice(index, end - index, ...replacement)
    index += replacement.length - 1
  }
}

export function remarkInlineSvg() {
  return (tree: unknown) => {
    const root = tree as { children?: MarkdownAstNode[] }
    if (Array.isArray(root?.children)) expandInlineSvg(root as MarkdownParentNode)
  }
}

export const MARKDOWN_BASE_REMARK_PLUGINS = [remarkGfm, remarkBoxDrawingTables, remarkInlineSvg]
