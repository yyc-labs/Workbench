import type { BrowserSnapshotNode, BrowserSnapshotPayload } from './snapshot-types'

/**
 * 在页面里执行的快照脚本（Playwright 会序列化这个函数源码到渲染进程）。
 * 只取可见的语义节点：交互控件带 ref，标题/正文以 text 记录，供非视觉模型阅读。
 */
export function collectBrowserSnapshot(maxNodes = 400): BrowserSnapshotPayload {
  const doc = (globalThis as unknown as { document: any }).document
  const loc = (globalThis as unknown as { location: any }).location
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const nodes: BrowserSnapshotNode[] = []
  let visited = 0
  let truncated = false
  const MAX_VISITED = 6_000
  const INTERACTIVE_ROLES = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'switch', 'slider', 'tab', 'menuitem'])
  const TEXT_TAGS = new Set(['p', 'li', 'td', 'th', 'pre', 'blockquote', 'dt', 'dd', 'figcaption', 'caption'])

  // 稳定 ref：DOM 里仍在的交互元素沿用上次编号；新元素取当前最大号 +1，避免整体重排。
  const usedRefs = new Set<string>()
  const emittedElements = new Set<Element>()
  const previouslyRefed = Array.from(doc.querySelectorAll('[data-agent-ref]')) as Element[]
  let refSeq = 0
  for (const el of previouslyRefed) {
    const value = el.getAttribute('data-agent-ref') || ''
    if (/^e\d+$/.test(value)) {
      const num = Number(value.slice(1))
      if (Number.isFinite(num) && num > refSeq) refSeq = num
    } else {
      el.removeAttribute('data-agent-ref')
    }
  }

  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()

  const isVisible = (el: Element): boolean => {
    const style = styleOf(el)
    if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
    const rect = (el as HTMLElement).getBoundingClientRect?.()
    if (!rect) return true
    return rect.width > 1 && rect.height > 1
  }

  const textOf = (el: Element): string => collapse(((el as HTMLElement).innerText || el.textContent || '') as string)

  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return el.getAttribute('href') ? 'link' : null
    if (tag === 'button') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button'
      if (type === 'search') return 'searchbox'
      if (type === 'hidden') return null
      return 'textbox'
    }
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'img') return 'img'
    if (tag === 'iframe') return 'iframe'
    return null
  }

  const nameOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label')
    if (aria) return collapse(aria)
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy) {
      const label = doc.getElementById(labelledBy.split(/\s+/)[0]) as HTMLElement | null
      if (label) return collapse(label.innerText || label.textContent || '')
    }
    const tag = el.tagName.toLowerCase()
    if (tag === 'img') return collapse(el.getAttribute('alt') || '')
    if (tag === 'iframe') return collapse(el.getAttribute('title') || el.getAttribute('src') || '')
    const placeholder = el.getAttribute('placeholder')
    if (placeholder) return collapse(placeholder)
    const value = (el as HTMLInputElement).value
    if ((tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'submit') || tag === 'button') {
      const label = textOf(el) || collapse(value || '')
      if (label) return label
    }
    return textOf(el)
  }

  const pushNode = (el: Element, role: string, name: string, depth: number, refable: boolean): void => {
    if (nodes.length >= maxNodes) {
      truncated = true
      return
    }
    const node: BrowserSnapshotNode = { role, depth }
    const cleanName = collapse(name)
    if (cleanName) node.name = cleanName.length > 160 ? `${cleanName.slice(0, 160)}…` : cleanName
    if (refable) {
      const previous = el.getAttribute('data-agent-ref') || ''
      let ref = ''
      if (/^e\d+$/.test(previous) && !usedRefs.has(previous)) {
        ref = previous
      } else {
        refSeq += 1
        ref = `e${refSeq}`
        while (usedRefs.has(ref)) {
          refSeq += 1
          ref = `e${refSeq}`
        }
        el.setAttribute('data-agent-ref', ref)
      }
      usedRefs.add(ref)
      emittedElements.add(el)
      node.ref = ref
    }
    const tag = el.tagName.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const type = (el.getAttribute('type') || '').toLowerCase()
      const value = (el as HTMLInputElement).value
      if (type !== 'password' && typeof value === 'string' && value) node.value = value
      if (type === 'password' && value) node.value = '••••••'
      if (type === 'checkbox' || type === 'radio') node.checked = (el as HTMLInputElement).checked
      const placeholder = el.getAttribute('placeholder')
      if (placeholder) node.placeholder = collapse(placeholder)
      if ((el as HTMLInputElement).disabled) node.disabled = true
    }
    if (tag === 'a') {
      const href = (el as HTMLAnchorElement).href
      if (href) node.href = href
    }
    nodes.push(node)
  }

  const walk = (el: Element, depth: number): void => {
    if (nodes.length >= maxNodes) {
      truncated = true
      return
    }
    visited += 1
    if (visited > MAX_VISITED) {
      truncated = true
      return
    }
    if (el.nodeType !== 1) return
    if (!isVisible(el)) return
    const tag = el.tagName.toLowerCase()
    const role = roleOf(el)
    if (role) {
      const refable = INTERACTIVE_ROLES.has(role)
      pushNode(el, role, nameOf(el), depth, refable)
      if (role === 'iframe') return
      if (role === 'textbox' || role === 'combobox' || role === 'checkbox' || role === 'radio' || role === 'button' || role === 'link') return
    } else if (TEXT_TAGS.has(tag)) {
      const text = textOf(el)
      if (text.length > 1) {
        if (nodes.length < maxNodes) nodes.push({ role: 'text', depth, name: text.length > 220 ? `${text.slice(0, 220)}…` : text })
        return
      }
    }
    for (const child of Array.from(el.children) as Element[]) {
      walk(child, Math.min(depth + 1, 30))
      if (nodes.length >= maxNodes) {
        truncated = true
        return
      }
    }
  }

  if (doc.body) walk(doc.body, 0)
  // 本轮没出现的旧元素（隐藏/移除）清掉编号；快照被截断时保留未走到的旧编号。
  if (!truncated) {
    for (const el of previouslyRefed) {
      if (!emittedElements.has(el) && el.getAttribute('data-agent-ref')) el.removeAttribute('data-agent-ref')
    }
  }
  return { url: String(loc?.href ?? ''), title: String(doc.title ?? ''), nodes, truncated }
}
