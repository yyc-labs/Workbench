/**
 * DOM 文本查找：在容器内遍历文本节点生成 Range，并用 CSS Custom Highlight API
 * 着色（高亮伪元素样式见 styles/highlight-api.css）。代码页预览查找与文件预览页
 * 查找共用同一套高亮命名，同一文档内只保留一份高亮注册。
 */
export type DomTextSearchMatch = {
  range: Range
}

export const DOM_TEXT_SEARCH_HIGHLIGHT_NAME = 'code-markdown-search-highlight'
export const DOM_TEXT_SEARCH_ACTIVE_HIGHLIGHT_NAME = 'code-markdown-search-highlight-active'

type SearchHighlightRegistry = {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => void
}

type SearchHighlightConstructor = new (...ranges: Range[]) => unknown

function getSearchHighlightApi(): { registry: SearchHighlightRegistry; Highlight: SearchHighlightConstructor } | null {
  const css = (globalThis as typeof globalThis & { CSS?: { highlights?: SearchHighlightRegistry } }).CSS
  const Highlight = (globalThis as typeof globalThis & { Highlight?: SearchHighlightConstructor }).Highlight
  if (!css?.highlights || !Highlight) return null
  return { registry: css.highlights, Highlight }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function clearDomTextSearchHighlights(): void {
  const api = getSearchHighlightApi()
  if (!api) return
  api.registry.delete(DOM_TEXT_SEARCH_HIGHLIGHT_NAME)
  api.registry.delete(DOM_TEXT_SEARCH_ACTIVE_HIGHLIGHT_NAME)
}

export function computeDomTextSearchMatches(container: HTMLElement, query: string): DomTextSearchMatch[] {
  const normalizedQuery = query.trim()
  if (!normalizedQuery) return []

  const escapedQuery = escapeRegExp(normalizedQuery)
  const matcher = new RegExp(escapedQuery, 'gi')
  const textNodes: Text[] = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || node.nodeValue.trim().length === 0) {
        return NodeFilter.FILTER_REJECT
      }
      const parentElement = node.parentElement
      if (!parentElement) {
        return NodeFilter.FILTER_REJECT
      }
      // Mermaid renders its labels as SVG text nodes. Search ranges must not
      // cross into that tree because SVG text is not regular page content.
      if (parentElement.closest('svg')) {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })

  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text) {
      textNodes.push(walker.currentNode)
    }
  }

  const matches: DomTextSearchMatch[] = []
  textNodes.forEach((textNode) => {
    const value = textNode.nodeValue ?? ''
    matcher.lastIndex = 0
    while (matcher.lastIndex <= value.length) {
      const next = matcher.exec(value)
      if (!next) break
      const rawMatched = next[0] ?? ''
      if (!rawMatched) {
        matcher.lastIndex = next.index + 1
        continue
      }

      const start = next.index
      const end = start + rawMatched.length
      if (end <= start || end > value.length) continue

      const range = document.createRange()
      range.setStart(textNode, start)
      range.setEnd(textNode, end)
      matches.push({ range })
    }
  })

  return matches
}

export function applyDomTextSearchHighlights(matches: DomTextSearchMatch[], activeIndex: number): void {
  const api = getSearchHighlightApi()
  if (!api) return

  const ranges = matches.map((match) => match.range)
  api.registry.set(DOM_TEXT_SEARCH_HIGHLIGHT_NAME, new api.Highlight(...ranges))

  const activeRange = matches[activeIndex]?.range
  if (activeRange) {
    api.registry.set(DOM_TEXT_SEARCH_ACTIVE_HIGHLIGHT_NAME, new api.Highlight(activeRange))
  } else {
    api.registry.delete(DOM_TEXT_SEARCH_ACTIVE_HIGHLIGHT_NAME)
  }
}
