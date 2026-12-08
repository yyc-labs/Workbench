import type { SnapshotIndexPayload, SnapshotNode } from './snapshot-types'

/**
 * 在页面里执行的快照脚本（Playwright 会序列化这个函数源码到渲染进程）。
 *
 * 采集的是「可持续引用的节点索引」：交互元素带 ref，结构节点（标题/区域/对话框/表格/列表）
 * 保留骨架，正文以 text 记录。返回 scanned/indexed/captureTruncated 让调用方能诚实报告
 * 「索引是否完整」，而不是用一个固定上限假装扫全。
 */
export function collectBrowserSnapshotIndex(maxNodes = 4000): SnapshotIndexPayload {
  const doc = (globalThis as unknown as { document: any }).document
  const loc = (globalThis as unknown as { location: any }).location
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const all = doc.getElementsByTagName('*') as HTMLCollection
  const nodes: SnapshotNode[] = []
  let visited = 0
  let truncated = false
  const MAX_VISITED = 15_000
  const INTERACTIVE_ROLES = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'switch', 'slider', 'tab', 'menuitem'])
  const TEXT_TAGS = new Set(['p', 'li', 'td', 'th', 'pre', 'blockquote', 'dt', 'dd', 'figcaption', 'caption'])
  const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea'])
  const STRUCTURAL_TAGS = new Set(['nav', 'main', 'header', 'footer', 'dialog', 'table', 'ul', 'ol', 'form', 'article'])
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
  const clip = (value: string, max: number): { text: string; truncated: boolean } => (value.length > max ? { text: `${value.slice(0, max)}…`, truncated: true } : { text: value, truncated: false })

  const isVisibleByStyle = (el: Element): boolean => {
    const style = styleOf(el)
    if (!style) return true
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
  }

  /**
   * 是否有真实盒子。零尺寸**只影响该节点自身要不要索引**，不再阻断下钻：
   * `overflow:hidden` + fixed 容器的应用常把 `body` / 根容器撑成 0 高（如 chat.deepseek.com：body 386×0），
   * 但这层包裹下的子树是可见的；早期版本在根节点就 return，导致快照返回 0 个 ref。
   */
  const hasBox = (el: Element): boolean => {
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
    if (STRUCTURAL_TAGS.has(tag)) return tag === 'ul' || tag === 'ol' ? 'list' : tag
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

  const pushNode = (el: Element, role: string, depth: number, parentRef: string | undefined, refable: boolean): string | undefined => {
    if (nodes.length >= maxNodes) {
      truncated = true
      return undefined
    }
    const node: SnapshotNode = { role, depth, visible: true, enabled: true }
    if (parentRef) node.parentRef = parentRef
    const tag = el.tagName.toLowerCase()
    node.tag = tag
    const nameRaw = collapse(nameOf(el))
    if (nameRaw) {
      const clipped = clip(nameRaw, 160)
      node.name = clipped.text
      if (clipped.truncated) node.fieldTruncated = true
    }
    if (refable) {
      const previous = el.getAttribute('data-agent-ref') || ''
      let ref = ''
      if (/^e\d+$/.test(previous) && !usedRefs.has(previous)) ref = previous
      else {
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
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const type = (el.getAttribute('type') || '').toLowerCase()
      node.type = type
      const value = (el as HTMLInputElement).value
      if (typeof value === 'string' && value) {
        if (type === 'password') node.value = '••••••'
        else {
          const clipped = clip(value, 120)
          node.value = clipped.text
          if (clipped.truncated) node.fieldTruncated = true
        }
      }
      if (type === 'checkbox' || type === 'radio') node.checked = Boolean((el as HTMLInputElement).checked)
      if (el.getAttribute('aria-checked') === 'true') node.checked = true
      const placeholder = el.getAttribute('placeholder')
      if (placeholder) node.placeholder = collapse(placeholder)
      node.enabled = !(el as HTMLInputElement).disabled && el.getAttribute('aria-disabled') !== 'true'
    } else if (el.getAttribute('aria-disabled') === 'true') {
      node.enabled = false
    }
    if (tag === 'a') {
      const href = (el as HTMLAnchorElement).href
      if (href) {
        const clipped = clip(href, 200)
        node.href = clipped.text
        if (clipped.truncated) node.fieldTruncated = true
      }
    }
    nodes.push(node)
    return node.ref
  }

  /**
   * 子树里是否有交互元素：`<li><a href>` / `<p><button>` 这类容器不能只用 text 结束子树，
   * 否则列表/段落里的链接、按钮永远拿不到 ref（fixture 首页曾有 12 条链接全部不可 ref）。
   */
  const hasInteractiveDescendant = (el: Element, depth = 0): boolean => {
    if (depth > 8) return false
    for (const child of Array.from(el.children ?? []) as Element[]) {
      if (child.nodeType !== 1) continue
      const childTag = child.tagName.toLowerCase()
      if (INTERACTIVE_TAGS.has(childTag)) {
        if (childTag !== 'a' || child.getAttribute('href')) return true
      }
      if (INTERACTIVE_ROLES.has((child.getAttribute('role') || '').toLowerCase())) return true
      if (hasInteractiveDescendant(child, depth + 1)) return true
    }
    return false
  }
  const walk = (el: Element, depth: number, parentRef: string | undefined): void => {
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
    if (!isVisibleByStyle(el)) return
    const boxed = hasBox(el)
    const tag = el.tagName.toLowerCase()
    const role = roleOf(el)
    let childParentRef = parentRef
    if (role) {
      if (role === 'iframe') {
        if (boxed) pushNode(el, role, depth, parentRef, false)
        return
      }
      const refable = INTERACTIVE_ROLES.has(role)
      // 零尺寸的交互容器不索引，但不代表子节点不可见：非 refable 继续下钻。
      if (boxed) childParentRef = pushNode(el, role, depth, parentRef, refable) ?? parentRef
      if (refable) return
    } else if (TEXT_TAGS.has(tag) && !hasInteractiveDescendant(el)) {
      const text = textOf(el)
      if (boxed && text.length > 1) {
        if (nodes.length < maxNodes) {
          const clipped = clip(text, 240)
          const node: SnapshotNode = { role: 'text', depth, visible: true, enabled: true, tag }
          if (parentRef) node.parentRef = parentRef
          node.text = clipped.text
          if (clipped.truncated) node.fieldTruncated = true
          nodes.push(node)
        }
        return
      }
    }
    for (const child of Array.from(el.children) as Element[]) {
      walk(child, Math.min(depth + 1, 30), childParentRef)
      if (nodes.length >= maxNodes) {
        truncated = true
        return
      }
    }
  }

  if (doc.body) walk(doc.body, 0, undefined)
  if (!truncated) {
    for (const el of previouslyRefed) {
      if (!emittedElements.has(el) && el.getAttribute('data-agent-ref')) el.removeAttribute('data-agent-ref')
    }
  }
  return {
    url: String(loc?.href ?? ''),
    title: String(doc.title ?? ''),
    totalNodes: all.length,
    scannedNodes: visited,
    indexedNodes: nodes.length,
    captureTruncated: truncated,
    nodes,
  }
}

/** 操作前校验：ref 是否仍指向同一身份（role/名称/可见性）。 */
export function describeBrowserRef(ref: string): { exists: boolean; role: string; name: string; visible: boolean; enabled: boolean } {
  const doc = (globalThis as unknown as { document: any }).document
  const styleOf = (globalThis as unknown as { getComputedStyle: (el: unknown) => any }).getComputedStyle
  const el = doc.querySelector(`[data-agent-ref="${String(ref).replace(/"/g, '')}"]`) as Element | null
  if (!el) return { exists: false, role: '', name: '', visible: false, enabled: false }
  const tag = el.tagName.toLowerCase()
  const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const explicit = el.getAttribute('role')
  let role = explicit || ''
  if (!role) {
    if (tag === 'a') role = el.getAttribute('href') ? 'link' : ''
    else if (tag === 'button') role = 'button'
    else if (tag === 'select') role = 'combobox'
    else if (tag === 'textarea') role = 'textbox'
    else if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      role = type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : type === 'submit' || type === 'button' || type === 'reset' ? 'button' : type === 'search' ? 'searchbox' : 'textbox'
    }
  }
  const name = collapse(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('placeholder') || '')
  const style = styleOf(el)
  const rect = (el as HTMLElement).getBoundingClientRect?.()
  const visible = Boolean(style && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0') && (!rect || (rect.width > 1 && rect.height > 1))
  const enabled = !(el as HTMLInputElement).disabled && el.getAttribute('aria-disabled') !== 'true'
  return { exists: true, role, name, visible, enabled }
}
